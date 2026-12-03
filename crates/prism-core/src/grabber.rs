//! Site Grabber: a polite, bounded web crawler that finds downloadable files.
//!
//! The crawler explores HTML pages breadth-first from a start URL up to a depth
//! limit, following only links allowed by the scope rules, and collects links
//! (and optionally embedded media/images) whose extension matches the file filter.
//! Results stream to the caller so the UI can render the file tree live.

use reqwest::header::{CONTENT_LENGTH, CONTENT_TYPE};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::mpsc;
use url::Url;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Only pages on the start URL's host.
    #[default]
    SameHost,
    /// Same registrable domain (e.g. `cdn.example.com` for `www.example.com`).
    SameDomain,
    /// Only pages below the start URL's directory.
    SubPath,
    /// Anything (still depth-limited).
    Any,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct GrabberConfig {
    pub start_url: String,
    pub depth: u32,
    pub scope: Scope,
    /// File extensions to collect, e.g. `["pdf", "zip"]`. Empty = any non-HTML link.
    pub extensions: Vec<String>,
    /// Also collect `<img>`, `<video>`, `<audio>`, `<source>` URLs.
    pub include_embedded: bool,
    /// Files may live on other hosts (CDNs) even when pages may not.
    pub files_any_host: bool,
    pub max_pages: u32,
    pub concurrency: u32,
    /// URL substrings to skip (e.g. `logout`, `?sort=`).
    pub exclude: Vec<String>,
    /// Ask the server for sizes (HEAD) of found files.
    pub fetch_sizes: bool,
    pub login: Option<Login>,
    pub user_agent: String,
    pub cookies: String,
}

impl Default for GrabberConfig {
    fn default() -> Self {
        Self {
            start_url: String::new(),
            depth: 2,
            scope: Scope::SameHost,
            extensions: Vec::new(),
            include_embedded: false,
            files_any_host: true,
            max_pages: 2000,
            concurrency: 6,
            exclude: vec!["logout".into(), "signout".into()],
            fetch_sizes: true,
            login: None,
            user_agent: String::new(),
            cookies: String::new(),
        }
    }
}

/// Credentials for sites that need them: HTTP auth or a form post performed first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Login {
    pub username: String,
    pub password: String,
    /// When set, POST `form_fields` (with `{username}`/`{password}` placeholders) here first.
    pub form_url: Option<String>,
    pub form_fields: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    pub url: String,
    pub file_name: String,
    pub size: Option<u64>,
    pub mime: Option<String>,
    /// Page where the link was found.
    pub referer: String,
    pub depth: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum GrabberEvent {
    PageVisited {
        url: String,
        depth: u32,
        pages: u32,
        queued: u32,
    },
    FileFound {
        file: FoundFile,
    },
    PageError {
        url: String,
        error: String,
    },
    Finished {
        pages: u32,
        files: u32,
        cancelled: bool,
    },
}

const HTML_EXTENSIONS: &[&str] = &[
    "html", "htm", "php", "asp", "aspx", "jsp", "shtml", "cgi", "",
];

/// Handle to stop a running crawl.
#[derive(Clone, Default)]
pub struct CancelFlag(Arc<AtomicBool>);

impl CancelFlag {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

fn in_scope(scope: Scope, start: &Url, candidate: &Url) -> bool {
    let (Some(a), Some(b)) = (start.host_str(), candidate.host_str()) else {
        return false;
    };
    match scope {
        Scope::Any => true,
        Scope::SameHost => a.eq_ignore_ascii_case(b),
        Scope::SameDomain => prism_engine::site::same_site(start, candidate),
        Scope::SubPath => {
            let dir = &start.path()[..start.path().rfind('/').map(|i| i + 1).unwrap_or(0)];
            a.eq_ignore_ascii_case(b) && candidate.path().starts_with(dir)
        }
    }
}

/// Whether the configured cookies and HTTP basic-auth may be sent to `url`: the start site's own
/// domain only, like a `Domain=.example.com` cookie in a browser. An IP or a bare name has no
/// domain, so nothing else shares it; a shared host's tenants (`a.github.io`, `b.github.io`) are
/// not one site; and from an https start they never go to plain http (GHSA-p4jr-mgjh-7vfr).
pub(crate) fn credentials_allowed(start: &Url, url: &Url) -> bool {
    prism_engine::site::cookies_may_go(start, url)
}

fn extension(url: &Url) -> String {
    let last = url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .unwrap_or("");
    let decoded = percent_encoding::percent_decode_str(last).decode_utf8_lossy();
    decoded
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn file_name(url: &Url) -> String {
    let last = url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .unwrap_or("");
    let name = percent_encoding::percent_decode_str(last)
        .decode_utf8_lossy()
        .to_string();
    if name.is_empty() {
        url.host_str().unwrap_or("download").to_string()
    } else {
        name
    }
}

/// Links found in one HTML document: `(pages to follow, candidate files)`.
pub fn extract_links(base: &Url, html: &str, include_embedded: bool) -> (Vec<Url>, Vec<Url>) {
    extract_document(base, html, include_embedded, &mut HashMap::new(), false)
}

// A source type or Content-Type can identify a signed media endpoint without
// an extension. Only add a suffix to the suggested filename, never to the URL.
fn media_extension(mime: &str) -> Option<&'static str> {
    match mime.split(';').next()?.trim().to_ascii_lowercase().as_str() {
        "application/vnd.apple.mpegurl"
        | "application/x-mpegurl"
        | "application/mpegurl"
        | "audio/mpegurl"
        | "audio/x-mpegurl" => Some("m3u8"),
        "application/dash+xml" => Some("mpd"),
        "video/mp4" => Some("mp4"),
        "video/webm" => Some("webm"),
        "video/quicktime" => Some("mov"),
        "audio/mp4" => Some("m4a"),
        "audio/mpeg" => Some("mp3"),
        "audio/ogg" => Some("ogg"),
        _ => None,
    }
}

impl FoundFile {
    pub(crate) fn manifest_extension(&self) -> Option<&'static str> {
        if let Some(ext @ ("m3u8" | "mpd")) = self.mime.as_deref().and_then(media_extension) {
            return Some(ext);
        }
        let ext = self.file_name.rsplit_once('.')?.1;
        ["m3u8", "mpd"]
            .into_iter()
            .find(|s| s.eq_ignore_ascii_case(ext))
    }
}

fn media_file_name(url: &Url, mime: Option<&str>) -> String {
    let name = file_name(url);
    if let Some(ext) = mime.and_then(media_extension)
        && HTML_EXTENSIONS.contains(&extension(url).as_str())
    {
        return format!("{name}.{ext}");
    }
    name
}

fn extract_document(
    base: &Url,
    html: &str,
    include_embedded: bool,
    media_types: &mut HashMap<Url, String>,
    media_only: bool,
) -> (Vec<Url>, Vec<Url>) {
    let doc = Html::parse_document(html);
    // A <base href> changes how relative links resolve.
    let base = Selector::parse("base[href]")
        .ok()
        .and_then(|s| {
            doc.select(&s)
                .next()
                .and_then(|e| e.value().attr("href"))
                .and_then(|h| base.join(h).ok())
        })
        .unwrap_or_else(|| base.clone());
    let mut links = Vec::new();
    let mut embedded = Vec::new();
    let anchors =
        Selector::parse("a[href], area[href], frame[src], iframe[src]").expect("valid selector");
    for el in doc
        .select(&anchors)
        .take(if media_only { 0 } else { usize::MAX })
    {
        let attr = el
            .value()
            .attr("href")
            .or_else(|| el.value().attr("src"))
            .unwrap_or("");
        if let Ok(mut u) = base.join(attr.trim())
            && matches!(u.scheme(), "http" | "https" | "ftp")
        {
            u.set_fragment(None);
            links.push(u);
        }
    }
    if include_embedded {
        let media = Selector::parse(if media_only {
            r#"video[src], video[data-src], video[data-hls], video[data-dash],
               video source[src], video source[data-src], audio[src], audio[data-src],
               audio source[src], audio source[data-src], meta[property="og:video"],
               meta[property="og:video:url"], meta[property="og:video:secure_url"],
               meta[name="twitter:player:stream"], link[rel="preload"][as="video"],
               link[rel="preload"][as="audio"]"#
        } else {
            r#"img[src], img[data-src], video[src], video[data-src], audio[src], audio[data-src],
               source[src], source[data-src], embed[src], video[data-hls], video[data-dash],
               meta[property="og:video"], meta[property="og:video:url"],
               meta[property="og:video:secure_url"], meta[name="twitter:player:stream"],
               link[rel="preload"][as="video"], link[rel="preload"][as="audio"]"#
        })
        .expect("valid selector");
        for el in doc
            .select(&media)
            .take(if media_only { 512 } else { usize::MAX })
        {
            let v = el.value();
            for key in [
                "src",
                "data-src",
                "data-hls",
                "data-dash",
                "content",
                "href",
            ] {
                let Some(raw) = v.attr(key).map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                if let Ok(mut u) = base.join(raw)
                    && matches!(u.scheme(), "http" | "https")
                {
                    u.set_fragment(None);
                    let mime = match key {
                        "data-hls" => Some("application/vnd.apple.mpegurl"),
                        "data-dash" => Some("application/dash+xml"),
                        _ => v.attr("type"),
                    };
                    if let Some(mime) = mime.filter(|m| media_extension(m).is_some()) {
                        media_types.insert(u.clone(), mime.to_owned());
                    }
                    embedded.push(u);
                }
            }
        }
        if media_only {
            return (links, embedded);
        }
        let srcset = Selector::parse("img[srcset], source[srcset]").expect("valid selector");
        for el in doc.select(&srcset) {
            for part in el.value().attr("srcset").unwrap_or("").split(',') {
                if let Some(Ok(u)) = part.split_whitespace().next().map(|p| base.join(p))
                    && matches!(u.scheme(), "http" | "https")
                {
                    embedded.push(u);
                }
            }
        }
    }
    (links, embedded)
}

/// Manual fallback for the Video window. No browser, account or grabber project is involved.
pub async fn scan_page_media(raw: &str) -> anyhow::Result<Vec<crate::events::SniffedStream>> {
    tokio::time::timeout(Duration::from_secs(20), public_media::scan(raw))
        .await
        .map_err(|_| anyhow::anyhow!("The page scan timed out."))?
}

mod public_media {
    use super::*;
    use crate::events::SniffedStream;
    use anyhow::{Result, bail, ensure};
    use std::net::{IpAddr, SocketAddr};

    const MAX_HTML: usize = 2 * 1024 * 1024;
    const MAX_ROBOTS: usize = 512 * 1024;
    const MAX_RESULTS: usize = 48;

    fn public_ip(ip: IpAddr) -> bool {
        match ip.to_canonical() {
            IpAddr::V4(v) => {
                let [a, b, c, _] = v.octets();
                !v.is_private()
                    && !v.is_loopback()
                    && !v.is_link_local()
                    && !v.is_documentation()
                    && a != 0
                    && a < 224
                    && !(a == 100 && (64..128).contains(&b))
                    && !(a == 198 && (b == 18 || b == 19))
                    && !(a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
            }
            IpAddr::V6(v) => {
                let [a, b, ..] = v.segments();
                (0x2000..0x4000).contains(&a)
                    && a != 0x2002
                    && a != 0x3fff
                    && !(a == 0x2001 && (b == 0xdb8 || b < 0x200))
            }
        }
    }

    fn public_url(url: &Url) -> bool {
        if url.as_str().len() > 8192
            || !matches!(url.scheme(), "http" | "https")
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return false;
        }
        match url.host() {
            Some(url::Host::Domain(name)) => {
                let name = name.trim_end_matches('.');
                name.contains('.')
                    && ![".localhost", ".local", ".internal", ".home.arpa", ".lan"]
                        .iter()
                        .any(|suffix| name.ends_with(suffix))
            }
            Some(url::Host::Ipv4(v)) => public_ip(v.into()),
            Some(url::Host::Ipv6(v)) => public_ip(v.into()),
            None => false,
        }
    }

    async fn resolve(url: &Url) -> Result<Vec<SocketAddr>> {
        ensure!(
            public_url(url),
            "Only public HTTP and HTTPS URLs are supported."
        );
        let port = url.port_or_known_default().unwrap_or(443);
        let addresses: Vec<_> = match url.host() {
            Some(url::Host::Domain(host)) => tokio::net::lookup_host((host, port)).await?.collect(),
            Some(url::Host::Ipv4(ip)) => vec![SocketAddr::new(ip.into(), port)],
            Some(url::Host::Ipv6(ip)) => vec![SocketAddr::new(ip.into(), port)],
            None => bail!("Missing hostname."),
        };
        ensure!(
            !addresses.is_empty() && addresses.iter().all(|a| public_ip(a.ip())),
            "The hostname must resolve to a public address."
        );
        Ok(addresses)
    }

    async fn body(mut response: reqwest::Response, limit: usize) -> Result<String> {
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                chunk.len() <= limit - bytes.len(),
                "The page exceeds the scan size limit."
            );
            bytes.extend_from_slice(&chunk);
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    // Group consecutive User-agent lines. A specific group takes precedence over
    // wildcard groups. Within matching groups the longest rule wins, then Allow.
    fn allowed(robots: &str, path: &str) -> bool {
        let mut group = 0;
        let mut in_rules = false;
        let mut best = [(0, true); 3];
        let mut specific = false;
        for line in robots.trim_start_matches('\u{feff}').lines() {
            let line = line.split('#').next().unwrap_or_default().trim();
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim();
            match key.trim().to_ascii_lowercase().as_str() {
                "user-agent" => {
                    if in_rules {
                        group = 0;
                        in_rules = false;
                    }
                    if value.eq_ignore_ascii_case("grabonaut") {
                        group = 2;
                        specific = true;
                    } else if value == "*" {
                        group = group.max(1);
                    }
                }
                key @ ("allow" | "disallow") => {
                    in_rules = true;
                    if group == 0 || value.is_empty() {
                        continue;
                    }
                    // A linear wildcard match, without evaluating page-provided regexes.
                    let exact = value.ends_with('$');
                    let rule = value.strip_suffix('$').unwrap_or(value);
                    let mut parts = rule.split('*').peekable();
                    let Some(mut rest) = path.strip_prefix(parts.next().unwrap_or("")) else {
                        continue;
                    };
                    let mut matches = true;
                    while let Some(part) = parts.next() {
                        if exact && parts.peek().is_none() {
                            matches = rest.ends_with(part);
                            rest = "";
                            break;
                        }
                        if let Some((_, after)) = rest.split_once(part) {
                            rest = after;
                        } else {
                            matches = false;
                            break;
                        }
                    }
                    if matches && (!exact || rest.is_empty()) {
                        best[group] = best[group].max((rule.len(), key == "allow"));
                    }
                }
                _ => {}
            }
        }
        best[if specific { 2 } else { 1 }].1
    }

    fn candidates(page: &Url, html: &str) -> Vec<SniffedStream> {
        let mut types = HashMap::new();
        let (_, embedded) = extract_document(page, html, true, &mut types, true);
        let mut seen = HashSet::new();
        embedded
            .into_iter()
            .filter_map(|url| {
                if !public_url(&url) || !seen.insert(url.clone()) {
                    return None;
                }
                let mime = types.remove(&url);
                let ext = extension(&url);
                let format = mime
                    .as_deref()
                    .and_then(media_extension)
                    .map_or(ext.as_str(), |s| s);
                let kind = match format {
                    "m3u8" => "hls",
                    "mpd" => "dash",
                    "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv" | "avi" | "mp3" | "m4a"
                    | "ogg" | "flac" | "opus" | "wav" => "direct",
                    _ => return None,
                };
                Some(SniffedStream {
                    label: Some(media_file_name(&url, mime.as_deref())),
                    url: url.to_string(),
                    kind: kind.into(),
                    mime,
                    size: None,
                })
            })
            .take(MAX_RESULTS)
            .collect()
    }

    pub(super) async fn scan(raw: &str) -> Result<Vec<SniffedStream>> {
        let mut page = Url::parse(raw.trim())?;
        page.set_fragment(None);
        let addresses = resolve(&page).await?;
        // Bind requests to the checked addresses. Never follow a redirect to an
        // unchecked host or send the request through a system proxy.
        let client = reqwest::Client::builder()
            .no_proxy()
            .user_agent("GRABONAUT/1.0")
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(page.host_str().unwrap_or_default(), &addresses)
            .timeout(Duration::from_secs(8))
            .build()?;
        let robots = client
            .get(page.join("/robots.txt")?)
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Could not check robots.txt."))?;
        match robots.status().as_u16() {
            404 | 410 => {}
            200 => {
                let rules = body(robots, MAX_ROBOTS).await?;
                let path = &page[url::Position::BeforePath..];
                let decoded = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
                ensure!(
                    !rules.trim_start().starts_with('<')
                        && allowed(&rules, path)
                        && (decoded == path || allowed(&rules, &decoded)),
                    "This site does not permit scanning this page."
                );
            }
            _ => bail!("The site's robots.txt policy could not be verified."),
        }
        let response = client
            .get(page.clone())
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Could not fetch the public page."))?;
        ensure!(
            response.status() == reqwest::StatusCode::OK,
            "Open the final public page URL without redirects."
        );
        let mime = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        ensure!(
            matches!(mime.as_str(), "text/html" | "application/xhtml+xml"),
            "This URL is not an HTML page."
        );
        let html = body(response, MAX_HTML).await?;
        let mut hosts = HashMap::from([(page.host_str().unwrap_or_default().to_owned(), true)]);
        let mut results = Vec::new();
        for stream in candidates(&page, &html) {
            let url = Url::parse(&stream.url)?;
            let host = url.host_str().unwrap_or_default();
            if !hosts.contains_key(host) && hosts.len() < 12 {
                let valid = tokio::time::timeout(Duration::from_secs(2), resolve(&url))
                    .await
                    .is_ok_and(|v| v.is_ok());
                hosts.insert(host.to_owned(), valid);
            }
            if hosts.get(host) == Some(&true) {
                results.push(stream);
            }
        }
        Ok(results)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn public_media_extracts_only_static_html_sources() {
            let page = Url::parse("https://media.example.org/post").unwrap();
            let html = r#"<base href="https://cdn.example.org/files/">
                <video src="clip.mp4#t=4"><source src="clip.mp4"></video>
                <video><source src="play?id=7&amp;lang=de" type="application/dash+xml"></video>
                <video data-hls="master.m3u8?seq=2"></video>
                <a href="other.mp4">link</a><script>let src = "script.mp4";</script>
                <img src="pic.mp4"><iframe src="embed.mp4"></iframe>
                <video src="http://127.0.0.1/loop.mp4"></video>
                <video src="file:///test.mp4"></video><video src="data:text/plain,test.mp4"></video>
                <video src="not-media.exe"></video>"#;
            let files = candidates(&page, html);
            assert_eq!(files.len(), 3);
            assert_eq!(files[0].kind, "direct");
            assert_eq!(files[0].url, "https://cdn.example.org/files/clip.mp4");
            assert_eq!(files[1].kind, "dash");
            assert!(files[1].url.ends_with("play?id=7&lang=de"));
            assert_eq!(files[2].kind, "hls");
            assert_eq!(files[2].size, None);
            let many = (0..100)
                .map(|i| format!("<video src='{i}.mp4'></video>"))
                .collect::<String>();
            assert_eq!(candidates(&page, &many).len(), MAX_RESULTS);
        }

        #[test]
        fn public_media_respects_robot_groups_and_wildcards() {
            let rules =
                "User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.bin$\n";
            assert!(!allowed(rules, "/private/file"));
            assert!(allowed(rules, "/private/open/file"));
            assert!(!allowed(rules, "/nested/file.bin"));
            assert!(allowed(rules, "/nested/file.bin/page"));
            let specific = "User-agent: *\nAllow: /\nUser-agent: Grabonaut\nDisallow: /";
            assert!(!allowed(specific, "/public"));
            assert!(allowed("User-agent: other\nDisallow: /", "/public"));
        }

        #[test]
        fn public_media_limits_origin_and_protocol() {
            for raw in [
                "http://localhost/",
                "https://x.local/",
                "http://192.168.0.1/",
                "http://[::1]/",
                "http://[::ffff:127.0.0.1]/",
                "ftp://example.org/file.mp4",
                "https://example.org:8443/watch",
                "https://user@example.org/",
            ] {
                assert!(!public_url(&Url::parse(raw).unwrap()), "{raw}");
            }
            assert!(public_url(
                &Url::parse("https://www.example.org/video").unwrap()
            ));
        }
    }
}

/// Run a crawl to completion (or cancellation), streaming events to `tx`.
pub async fn crawl(
    config: GrabberConfig,
    cancel: CancelFlag,
    tx: mpsc::UnboundedSender<GrabberEvent>,
) {
    let send = |e: GrabberEvent| {
        let _ = tx.send(e);
    };
    let Ok(start) = Url::parse(config.start_url.trim()) else {
        send(GrabberEvent::PageError {
            url: config.start_url.clone(),
            error: "Invalid start URL".into(),
        });
        send(GrabberEvent::Finished {
            pages: 0,
            files: 0,
            cancelled: false,
        });
        return;
    };
    let ua = if config.user_agent.is_empty() {
        crate::DEFAULT_USER_AGENT
    } else {
        &config.user_agent
    };
    let client = match reqwest::Client::builder()
        .user_agent(ua)
        .cookie_store(true)
        .timeout(Duration::from_secs(30))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            send(GrabberEvent::PageError {
                url: start.to_string(),
                error: e.to_string(),
            });
            send(GrabberEvent::Finished {
                pages: 0,
                files: 0,
                cancelled: false,
            });
            return;
        }
    };
    let auth = config
        .login
        .as_ref()
        .filter(|l| !l.username.is_empty() && l.form_url.is_none());
    if let Some(login) = &config.login
        && let Some(form_url) = &login.form_url
    {
        let fields: Vec<(String, String)> = login
            .form_fields
            .iter()
            .map(|(k, v)| {
                (
                    k.clone(),
                    v.replace("{username}", &login.username)
                        .replace("{password}", &login.password),
                )
            })
            .collect();
        if let Err(e) = client.post(form_url).form(&fields).send().await {
            send(GrabberEvent::PageError {
                url: form_url.clone(),
                error: format!("Login failed: {e}"),
            });
        }
    }
    let wanted: HashSet<String> = config
        .extensions
        .iter()
        .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
        .collect();
    let is_wanted_file = |u: &Url| {
        let ext = extension(u);
        if wanted.is_empty() {
            !HTML_EXTENSIONS.contains(&ext.as_str())
        } else {
            wanted.contains(&ext)
        }
    };
    let excluded = |u: &Url| {
        config
            .exclude
            .iter()
            .any(|x| !x.is_empty() && u.as_str().contains(x.as_str()))
    };

    let mut seen_pages: HashSet<String> = HashSet::new();
    let mut seen_files: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(Url, u32)> = VecDeque::from([(start.clone(), 0)]);
    seen_pages.insert(start.to_string());
    let mut pages = 0u32;
    let mut files = 0u32;
    let concurrency = config.concurrency.clamp(1, 16) as usize;

    while !queue.is_empty() && !cancel.is_cancelled() && pages < config.max_pages {
        // Fetch a batch of pages concurrently, then process their links in order.
        let batch: Vec<(Url, u32)> = (0..concurrency).filter_map(|_| queue.pop_front()).collect();
        let fetches = batch.into_iter().map(|(url, depth)| {
            let with_credentials = credentials_allowed(&start, &url);
            let mut req = client.get(url.clone());
            if with_credentials {
                if !config.cookies.is_empty() {
                    req = req.header(reqwest::header::COOKIE, &config.cookies);
                }
                if let Some(l) = auth {
                    req = req.basic_auth(&l.username, Some(&l.password));
                }
            }
            async move {
                let result = async {
                    let resp = req.send().await?.error_for_status()?;
                    let ctype = resp
                        .headers()
                        .get(CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if !ctype.is_empty() && !ctype.contains("html") {
                        return Ok::<_, reqwest::Error>((resp.url().clone(), None, ctype));
                    }
                    let final_url = resp.url().clone();
                    let text = resp.text().await?;
                    Ok((final_url, Some(text), ctype))
                }
                .await;
                (url, depth, result)
            }
        });
        for (url, depth, result) in futures_util::future::join_all(fetches).await {
            pages += 1;
            // The client follows redirects on its own, and a link that passed the rules can
            // redirect anywhere: where it ended up must pass them too (GHSA-p4jr-mgjh-7vfr). The
            // start page is the user's own pick, so its redirect (to https, to www.) is followed
            // as before. (Without a redirect the link's own check holds.)
            let page_escaped =
                |u: &Url| depth > 0 && (excluded(u) || !in_scope(config.scope, &start, u));
            // A file's address is held to the file rules. Not to its extension: a download
            // script's target (a CDN's signed link) often has none.
            let file_escaped = |u: &Url| {
                depth > 0
                    && (excluded(u)
                        || (!config.files_any_host && !in_scope(config.scope, &start, u)))
            };
            match result {
                Ok((final_url, Some(_), _)) if page_escaped(&final_url) => {
                    send(GrabberEvent::PageVisited {
                        url: url.to_string(),
                        depth,
                        pages,
                        queued: queue.len() as u32,
                    });
                }
                Ok((final_url, Some(html), _)) => {
                    let mut media_types = HashMap::new();
                    let (links, embedded) = extract_document(
                        &final_url,
                        &html,
                        config.include_embedded,
                        &mut media_types,
                        false,
                    );
                    let mut candidates: Vec<Url> = embedded;
                    for link in links {
                        if excluded(&link) {
                            continue;
                        }
                        if is_wanted_file(&link) {
                            candidates.push(link);
                        } else if depth < config.depth
                            && HTML_EXTENSIONS.contains(&extension(&link).as_str())
                            && in_scope(config.scope, &start, &link)
                            && seen_pages.insert(link.to_string())
                        {
                            queue.push_back((link, depth + 1));
                        }
                    }
                    for file in candidates {
                        let mime = media_types.get(&file);
                        let wanted_media = mime
                            .and_then(|m| media_extension(m))
                            .is_some_and(|ext| wanted.is_empty() || wanted.contains(ext));
                        if excluded(&file)
                            || (!wanted_media && !is_wanted_file(&file))
                            || (!config.files_any_host && !in_scope(config.scope, &start, &file))
                        {
                            continue;
                        }
                        if seen_files.insert(file.to_string()) {
                            files += 1;
                            let found = FoundFile {
                                file_name: media_file_name(&file, mime.map(String::as_str)),
                                url: file.to_string(),
                                size: None,
                                mime: mime.cloned(),
                                referer: final_url.to_string(),
                                depth,
                            };
                            send(GrabberEvent::FileFound { file: found });
                        }
                    }
                    send(GrabberEvent::PageVisited {
                        url: url.to_string(),
                        depth,
                        pages,
                        queued: queue.len() as u32,
                    });
                }
                Ok((final_url, None, ctype)) => {
                    // A "page" link turned out to be a file (e.g. download.php?id=1).
                    if !file_escaped(&final_url) && seen_files.insert(final_url.to_string()) {
                        files += 1;
                        send(GrabberEvent::FileFound {
                            file: FoundFile {
                                file_name: media_file_name(&final_url, Some(&ctype)),
                                url: final_url.to_string(),
                                size: None,
                                mime: Some(ctype),
                                referer: start.to_string(),
                                depth,
                            },
                        });
                    }
                }
                Err(e) => send(GrabberEvent::PageError {
                    url: url.to_string(),
                    error: e.to_string(),
                }),
            }
        }
    }
    let cancelled = cancel.is_cancelled();
    send(GrabberEvent::Finished {
        pages,
        files,
        cancelled,
    });
}

/// Fill in sizes/MIME types of found files with HEAD requests (bounded concurrency).
///
/// `start` scopes the cookie: files on other hosts (`files_any_host`) get a plain HEAD.
pub async fn fetch_sizes(
    files: Vec<FoundFile>,
    user_agent: &str,
    cookies: &str,
    start: Option<&Url>,
) -> Vec<FoundFile> {
    let ua = if user_agent.is_empty() {
        crate::DEFAULT_USER_AGENT
    } else {
        user_agent
    };
    let Ok(client) = reqwest::Client::builder()
        .user_agent(ua)
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return files;
    };
    use futures_util::StreamExt;
    futures_util::stream::iter(files.into_iter().map(|mut f| {
        let client = client.clone();
        let cookies = cookies.to_string();
        let start = start.cloned();
        async move {
            // A manifest's Content-Length measures the playlist, not the media.
            if f.manifest_extension().is_some() {
                return f;
            }
            let mut req = client
                .head(&f.url)
                .header(reqwest::header::REFERER, &f.referer);
            let file_url = Url::parse(&f.url).ok();
            let with_credentials = match (&start, &file_url) {
                (Some(s), Some(u)) => credentials_allowed(s, u),
                _ => false,
            };
            if with_credentials && !cookies.is_empty() {
                req = req.header(reqwest::header::COOKIE, cookies);
            }
            if let Ok(resp) = req.send().await {
                f.size = resp
                    .headers()
                    .get(CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse().ok());
                f.mime = resp
                    .headers()
                    .get(CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .map(String::from)
                    .or(f.mime);
                if f.manifest_extension().is_some() {
                    f.size = None;
                }
            }
            f
        }
    }))
    .buffer_unordered(8)
    .collect()
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_extraction_resolves_relative_and_base() {
        let base = Url::parse("https://ex.com/dir/page.html").unwrap();
        let html = r#"<html><head><base href="https://ex.com/files/"></head><body>
            <a href="a.zip">a</a> <a href="/top.pdf#frag">b</a> <a href="mailto:x@y">m</a>
            <img src="pic.png" srcset="pic-2x.png 2x, pic-3x.png 3x"></body></html>"#;
        let (links, embedded) = extract_links(&base, html, true);
        let links: Vec<String> = links.iter().map(|u| u.to_string()).collect();
        assert_eq!(
            links,
            vec!["https://ex.com/files/a.zip", "https://ex.com/top.pdf"]
        );
        assert_eq!(embedded.len(), 3);
    }

    #[test]
    fn scope_rules() {
        let start = Url::parse("https://www.ex.co.uk/docs/index.html").unwrap();
        let same_domain = Url::parse("https://cdn.ex.co.uk/x").unwrap();
        let sub = Url::parse("https://www.ex.co.uk/docs/a/b.html").unwrap();
        let outside = Url::parse("https://www.ex.co.uk/blog/").unwrap();
        assert!(in_scope(Scope::SameDomain, &start, &same_domain));
        assert!(!in_scope(Scope::SameHost, &start, &same_domain));
        assert!(in_scope(Scope::SubPath, &start, &sub));
        assert!(!in_scope(Scope::SubPath, &start, &outside));
    }

    #[tokio::test]
    async fn collects_typed_media_lazy_sources_and_open_graph_video() {
        let (port, _) = cookie_recorder(|_| {
            r#"<meta property="og:video" content="/intro.mp4">
               <video data-hls="/master?sig=a%2Bb"><source type="application/dash+xml" src="/play?id=7"></video>
               <video data-src="movie.webm"></video><source src="/skip.mpd">
               <source type="video/mp4" src="/content">
               <link rel="preload" as="video" href="/clip.m3u8">
               <source type="application/dash+xml" src="data:application/dash+xml,not-a-url">"#.into()
        }).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let cfg = GrabberConfig {
            start_url: format!("http://127.0.0.1:{port}/"),
            extensions: vec!["mp4".into(), "webm".into(), "mpd".into(), "m3u8".into()],
            include_embedded: true,
            exclude: vec!["skip".into()],
            depth: 0,
            ..Default::default()
        };
        crawl(cfg, CancelFlag::default(), tx).await;
        let mut files = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let GrabberEvent::FileFound { file } = ev {
                files.push(file);
            }
        }
        assert_eq!(
            files
                .iter()
                .map(|f| f.file_name.as_str())
                .collect::<Vec<_>>(),
            [
                "intro.mp4",
                "master.m3u8",
                "play.mpd",
                "movie.webm",
                "content.mp4",
                "clip.m3u8"
            ]
        );
        assert!(files[1].url.ends_with("/master?sig=a%2Bb"));
        assert!(files[2].url.ends_with("/play?id=7"));
    }

    #[tokio::test]
    async fn crawls_local_site() {
        use axum::{Router, response::Html as H, routing::get};
        let app = Router::new()
            .route("/", get(|| async { H(r#"<a href="/p2.html">next</a><a href="/f1.zip">f1</a>"#) }))
            .route("/p2.html", get(|| async { H(r#"<a href="/p3.html">deeper</a><a href="/f2.zip">f2</a><a href="/doc.pdf">d</a>"#) }))
            .route("/p3.html", get(|| async { H(r#"<a href="/f3.zip">f3</a>"#) }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let (tx, mut rx) = mpsc::unbounded_channel();
        let cfg = GrabberConfig {
            start_url: format!("http://{addr}/"),
            depth: 1,
            extensions: vec!["zip".into()],
            ..Default::default()
        };
        crawl(cfg, CancelFlag::default(), tx).await;
        let mut found = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let GrabberEvent::FileFound { file } = ev {
                found.push(file.file_name);
            }
        }
        // Depth 1: start page (0) and p2 (1) are crawled, p3 is not.
        assert_eq!(found, vec!["f1.zip", "f2.zip"]);
    }

    #[test]
    fn credentials_stay_with_the_start_site() {
        let start = Url::parse("https://www.example.com/docs/").unwrap();
        let same = Url::parse("https://www.example.com/secret.zip").unwrap();
        let sub = Url::parse("https://files.example.com/secret.zip").unwrap();
        let other = Url::parse("https://cdn.unrelated.net/secret.zip").unwrap();
        let lookalike = Url::parse("https://example.com.evil.net/x").unwrap();
        assert!(credentials_allowed(&start, &same));
        assert!(credentials_allowed(&start, &sub));
        assert!(!credentials_allowed(&start, &other));
        assert!(!credentials_allowed(&start, &lookalike));
    }

    #[test]
    fn credentials_reject_multi_tenant_suffixes_and_scheme_downgrades() {
        let u = |s: &str| Url::parse(s).unwrap();
        let start = u("https://www.example.com/docs/");
        assert!(!credentials_allowed(
            &u("https://victim.github.io/a"),
            &u("https://attacker.github.io/b")
        ));
        assert!(!credentials_allowed(
            &u("https://a.edu.au/x"),
            &u("https://b.edu.au/x")
        ));
        assert!(!credentials_allowed(
            &u("https://bbc.co.uk/x"),
            &u("https://evil.co.uk/x")
        ));
        assert!(!credentials_allowed(
            &start,
            &u("http://files.example.com/secret.zip")
        ));
        assert!(!credentials_allowed(
            &start,
            &u("http://www.example.com/secret.zip")
        ));
        // The site's own hosts still get them: the parent domain, a sibling, a country's
        // second level, another port, and an http start's https pages.
        for (a, b) in [
            ("https://sub.example.com/", "https://example.com/a.zip"),
            ("https://example.com/", "https://files.example.com/a.zip"),
            (
                "https://www.example.co.uk/",
                "https://files.example.co.uk/a.zip",
            ),
            (
                "https://victim.github.io/",
                "https://victim.github.io/a.zip",
            ),
            (
                "https://www.example.com/",
                "https://www.example.com:8443/a.zip",
            ),
            ("http://www.example.com/", "https://files.example.com/a.zip"),
        ] {
            assert!(credentials_allowed(&u(a), &u(b)), "{a} {b}");
        }
    }

    #[tokio::test]
    async fn redirects_are_held_to_the_scope() {
        use axum::{Router, response::Html, response::Redirect, routing::get};
        // Another host: the same server reached as `localhost`, which is not `127.0.0.1`.
        let other = Router::new()
            .route(
                "/evil.exe",
                get(|| async { ([("content-type", "application/octet-stream")], "exe") }),
            )
            .route(
                "/page.html",
                get(|| async { Html(r#"<a href="/b.zip">b</a>"#) }),
            );
        let l_out = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let out = l_out.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l_out, other).await.unwrap() });

        let evil = format!("http://localhost:{out}/evil.exe");
        let away = format!("http://localhost:{out}/page.html");
        let site = Router::new()
            // The start address redirects (to https, to www.): followed as before.
            .route("/start", get(|| async { Redirect::temporary("/") }))
            .route(
                "/",
                get(|| async {
                    Html(r#"<a href="/go">go</a><a href="/away">away</a><a href="/dl">dl</a>"#)
                }),
            )
            .route(
                "/go",
                get(move || async move { Redirect::temporary(&evil) }),
            )
            .route(
                "/away",
                get(move || async move { Redirect::temporary(&away) }),
            )
            // A download script sending to a file without an extension on the same host.
            .route(
                "/dl",
                get(|| async { Redirect::temporary("/files/abc123") }),
            )
            .route(
                "/files/abc123",
                get(|| async { ([("content-type", "application/octet-stream")], "file") }),
            );
        let l_in = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l_in.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l_in, site).await.unwrap() });

        let found = |files_any_host: bool| async move {
            let (tx, mut rx) = mpsc::unbounded_channel();
            let cfg = GrabberConfig {
                start_url: format!("http://{addr}/start"),
                depth: 1,
                scope: Scope::SameHost,
                files_any_host,
                fetch_sizes: false,
                ..Default::default()
            };
            crawl(cfg, CancelFlag::default(), tx).await;
            let mut found = Vec::new();
            while let Ok(ev) = rx.try_recv() {
                if let GrabberEvent::FileFound { file } = ev {
                    found.push(file.url);
                }
            }
            found.sort();
            found
        };
        let own_file = format!("http://{addr}/files/abc123");
        // Files only on the site's host: the redirect to another host's file is not one.
        assert_eq!(found(false).await, vec![own_file.clone()]);
        // Files on any host: that file is fine, but the page that redirected off the site is
        // not crawled, so its b.zip is not found.
        assert_eq!(
            found(true).await,
            vec![own_file, format!("http://localhost:{out}/evil.exe")]
        );
    }

    #[test]
    fn credentials_never_cross_a_bare_host_or_an_ip() {
        let ip = Url::parse("http://127.0.0.1:8080/a").unwrap();
        let other_ip = Url::parse("http://10.0.0.5:8080/a").unwrap();
        let name = Url::parse("http://localhost:8080/a").unwrap();
        assert!(credentials_allowed(&ip, &ip));
        assert!(!credentials_allowed(&ip, &other_ip));
        assert!(!credentials_allowed(&ip, &name));
        assert!(!credentials_allowed(&name, &ip));
    }

    /// `Cookie` header seen per path.
    type Seen = Arc<std::sync::Mutex<std::collections::HashMap<String, Option<String>>>>;

    /// Records the `Cookie` header of every request; serves `home` on `/`.
    async fn cookie_recorder(home: impl FnOnce(u16) -> String) -> (u16, Seen) {
        use axum::extract::State;
        use axum::http::{HeaderMap, Uri};
        use axum::response::Html;
        async fn handle(
            State((seen, home)): State<(Seen, String)>,
            uri: Uri,
            headers: HeaderMap,
        ) -> Html<String> {
            seen.lock().unwrap().insert(
                uri.path().to_string(),
                headers
                    .get(reqwest::header::COOKIE)
                    .and_then(|v| v.to_str().ok())
                    .map(String::from),
            );
            Html(if uri.path() == "/" {
                home
            } else {
                "<html>leaf</html>".to_string()
            })
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen: Seen = Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
        let app = axum::Router::new()
            .fallback(handle)
            .with_state((seen.clone(), home(port)));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (port, seen)
    }

    #[tokio::test]
    async fn crawl_sends_cookies_only_to_the_start_host() {
        let (port, seen) = cookie_recorder(|port| {
            format!(
                r#"<a href="/same.html">same</a><a href="http://localhost:{port}/other.html">other</a>"#
            )
        })
        .await;
        let (tx, rx) = mpsc::unbounded_channel();
        let cfg = GrabberConfig {
            start_url: format!("http://127.0.0.1:{port}/"),
            depth: 1,
            scope: Scope::Any,
            cookies: "session=SECRET".into(),
            fetch_sizes: false,
            ..Default::default()
        };
        crawl(cfg, CancelFlag::default(), tx).await;
        drop(rx);
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen.get("/").and_then(|c| c.as_deref()),
            Some("session=SECRET")
        );
        assert_eq!(
            seen.get("/same.html").and_then(|c| c.as_deref()),
            Some("session=SECRET")
        );
        assert!(
            seen.contains_key("/other.html"),
            "the third-party host must have been crawled"
        );
        assert_eq!(seen.get("/other.html").and_then(|c| c.as_deref()), None);
    }

    #[tokio::test]
    async fn fetch_sizes_sends_the_cookie_only_to_the_start_host() {
        let (port, seen) = cookie_recorder(|_| String::new()).await;
        let start = Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap();
        let file = |host: &str, name: &str| FoundFile {
            url: format!("http://{host}:{port}/{name}"),
            file_name: name.into(),
            size: None,
            mime: None,
            referer: format!("http://127.0.0.1:{port}/"),
            depth: 0,
        };
        let out = fetch_sizes(
            vec![file("127.0.0.1", "own.zip"), file("localhost", "third.zip")],
            "",
            "session=SECRET",
            Some(&start),
        )
        .await;
        assert_eq!(out.len(), 2);
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen.get("/own.zip").and_then(|c| c.as_deref()),
            Some("session=SECRET")
        );
        assert!(
            seen.contains_key("/third.zip"),
            "the third-party host must have been reached"
        );
        assert_eq!(seen.get("/third.zip").and_then(|c| c.as_deref()), None);
    }
}
