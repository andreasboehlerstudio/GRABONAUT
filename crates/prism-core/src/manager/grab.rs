//! Site Grabber projects: run crawls, persist results, queue selected files.

use super::Core;
use super::capture::{NewItem, StartMode};
use crate::events::CoreEvent;
use crate::grabber::{self, CancelFlag, FoundFile, GrabberConfig, GrabberEvent};
use crate::model::{DownloadItem, GrabberProject, ItemKind, now_ms};
use anyhow::{Result, anyhow};
use std::path::PathBuf;
use tokio::sync::mpsc;

// Send the original URL to the stream engine and name its output, never the
// playlist. The byte length of a manifest isn't the size of the finished video.
fn download_target(file: &FoundFile) -> (ItemKind, String, Option<u64>) {
    let kind = match file.manifest_extension() {
        Some("m3u8") => ItemKind::Hls,
        Some("mpd") => ItemKind::Dash,
        _ => ItemKind::from_url(&file.url),
    };
    if matches!(kind, ItemKind::Hls | ItemKind::Dash) {
        let stem = file
            .file_name
            .rsplit_once('.')
            .filter(|(name, ext)| {
                !name.is_empty()
                    && ["m3u8", "mpd", "mp4"]
                        .iter()
                        .any(|s| s.eq_ignore_ascii_case(ext))
            })
            .map_or(file.file_name.as_str(), |(name, _)| name);
        (kind, format!("{stem}.mp4"), None)
    } else {
        (kind, file.file_name.clone(), file.size)
    }
}

impl Core {
    pub fn grabber_projects(&self) -> Vec<GrabberProject> {
        self.0.db.grabber_projects().unwrap_or_default()
    }

    /// Create (or re-run) a project and start crawling. Events stream as `CoreEvent::Grabber`.
    pub fn start_grabber(
        &self,
        project_id: Option<String>,
        name: String,
        config: GrabberConfig,
    ) -> Result<GrabberProject> {
        let _rt = crate::rt::enter();
        let now = now_ms();
        let project = GrabberProject {
            id: project_id.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()),
            name: if name.trim().is_empty() {
                url::Url::parse(&config.start_url)
                    .ok()
                    .and_then(|u| u.host_str().map(String::from))
                    .unwrap_or_else(|| "Grabber project".into())
            } else {
                name
            },
            config: serde_json::to_value(&config)?,
            results: serde_json::json!({"files": [], "pages": 0, "running": true}),
            created_at: now,
            updated_at: now,
        };
        self.0.db.upsert_grabber_project(&project)?;
        let cancel = CancelFlag::default();
        if let Some(old) = self
            .0
            .state
            .lock()
            .grabbers
            .insert(project.id.clone(), cancel.clone())
        {
            old.cancel();
        }
        let (tx, mut rx) = mpsc::unbounded_channel();
        let cfg = config.clone();
        tokio::spawn(grabber::crawl(cfg, cancel, tx));
        let core = self.clone();
        let pid = project.id.clone();
        let mut stored = project.clone();
        tokio::spawn(async move {
            let mut files: Vec<FoundFile> = Vec::new();
            let mut pages = 0u32;
            let mut cancelled = false;
            while let Some(event) = rx.recv().await {
                match &event {
                    GrabberEvent::FileFound { file } => files.push(file.clone()),
                    GrabberEvent::PageVisited { pages: p, .. } => pages = *p,
                    // Report completion only after the results are available to
                    // download_grabbed. Otherwise the UI can submit an empty list.
                    GrabberEvent::Finished {
                        pages: p,
                        cancelled: stopped,
                        ..
                    } => {
                        pages = *p;
                        cancelled = *stopped;
                        break;
                    }
                    GrabberEvent::PageError { .. } => {}
                }
                core.emit(CoreEvent::Grabber {
                    project_id: pid.clone(),
                    event,
                });
            }
            if config.fetch_sizes && !cancelled && !files.is_empty() {
                let start = url::Url::parse(config.start_url.trim()).ok();
                files = grabber::fetch_sizes(
                    files,
                    &config.user_agent,
                    &config.cookies,
                    start.as_ref(),
                )
                .await;
            }
            stored.results = serde_json::json!({"files": files, "pages": pages, "running": false});
            stored.updated_at = now_ms();
            if let Err(e) = core.0.db.upsert_grabber_project(&stored) {
                tracing::error!("save grabber project: {e}");
            }
            core.0.state.lock().grabbers.remove(&pid);
            core.emit(CoreEvent::Grabber {
                project_id: pid.clone(),
                event: GrabberEvent::Finished {
                    pages,
                    files: files.len() as u32,
                    cancelled,
                },
            });
        });
        Ok(project)
    }

    pub fn stop_grabber(&self, project_id: &str) {
        if let Some(flag) = self.0.state.lock().grabbers.get(project_id) {
            flag.cancel();
        }
    }

    pub fn delete_grabber_project(&self, project_id: &str) -> Result<()> {
        self.stop_grabber(project_id);
        self.0.db.delete_grabber_project(project_id)?;
        Ok(())
    }

    /// Queue the selected files of a project.
    pub fn download_grabbed(
        &self,
        project_id: &str,
        urls: &[String],
        save_dir: Option<PathBuf>,
        keep_structure: bool,
        mode: StartMode,
    ) -> Result<Vec<DownloadItem>> {
        let project = self
            .grabber_projects()
            .into_iter()
            .find(|p| p.id == project_id)
            .ok_or_else(|| anyhow!("unknown grabber project"))?;
        let files: Vec<FoundFile> =
            serde_json::from_value(project.results["files"].clone()).unwrap_or_default();
        let config: GrabberConfig =
            serde_json::from_value(project.config.clone()).unwrap_or_default();
        let wanted: std::collections::HashSet<&String> = urls.iter().collect();
        let start = url::Url::parse(config.start_url.trim()).ok();
        let entries = files
            .into_iter()
            .filter(|f| wanted.contains(&f.url))
            .map(|f| {
                // Keep the site's cookie and HTTP auth on the site's own hosts.
                let with_credentials = match (&start, url::Url::parse(&f.url).ok()) {
                    (Some(s), Some(u)) => grabber::credentials_allowed(s, &u),
                    _ => false,
                };
                let auth = with_credentials
                    .then(|| config.login.as_ref().filter(|l| l.form_url.is_none()))
                    .flatten();
                // Mirror the site's folder structure below the chosen directory.
                let dir = save_dir.as_ref().map(|base| {
                    if !keep_structure {
                        return base.clone();
                    }
                    let mut d = base.clone();
                    if let Ok(u) = url::Url::parse(&f.url) {
                        // A host is a folder name like the path's parts: `[::1]` has a `:`.
                        if let Some(host) = u.host_str() {
                            d.push(super::sanitize_name(host));
                        }
                        let segments: Vec<&str> =
                            u.path_segments().map(|s| s.collect()).unwrap_or_default();
                        for seg in segments.iter().take(segments.len().saturating_sub(1)) {
                            d.push(super::sanitize_name(
                                &percent_encoding::percent_decode_str(seg).decode_utf8_lossy(),
                            ));
                        }
                    }
                    d
                });
                let (kind, file_name, size) = download_target(&f);
                NewItem {
                    url: f.url,
                    kind: Some(kind),
                    file_name: Some(file_name),
                    save_dir: dir,
                    referer: Some(f.referer),
                    size,
                    cookies: (!config.cookies.is_empty() && with_credentials)
                        .then(|| config.cookies.clone()),
                    username: auth.map(|l| l.username.clone()),
                    password: auth.map(|l| l.password.clone()),
                    grabber_project: Some(project_id.to_string()),
                    conflict: Some(crate::settings::ConflictAction::Rename),
                    ..Default::default()
                }
            })
            .collect();
        self.add_items(entries, mode)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_manifests_by_extension_and_mime_and_keeps_direct_files() {
        for (name, mime, kind, output, size) in [
            ("live.M3U8", None, ItemKind::Hls, "live.mp4", None),
            ("video.mpd", None, ItemKind::Dash, "video.mp4", None),
            (
                "track",
                Some("application/dash+xml; charset=utf-8"),
                ItemKind::Dash,
                "track.mp4",
                None,
            ),
            (
                "media",
                Some("application/x-mpegURL"),
                ItemKind::Hls,
                "media.mp4",
                None,
            ),
            (
                "clip.webm",
                Some("video/webm"),
                ItemKind::Http,
                "clip.webm",
                Some(27),
            ),
        ] {
            let file = FoundFile {
                file_name: name.into(),
                url: format!("https://cdn.test/{name}?signature=123"),
                mime: mime.map(String::from),
                size: Some(27),
                referer: String::new(),
                depth: 0,
            };
            assert_eq!(download_target(&file), (kind, output.into(), size));
        }
    }
}
