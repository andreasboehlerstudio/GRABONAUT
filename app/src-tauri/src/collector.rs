//! Session-only review queue. The native application outlives the main webview.
use std::collections::{HashSet, VecDeque};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

const CAPACITY: usize = 500;

#[derive(Default)]
pub struct Collector(Mutex<VecDeque<String>>);

impl Collector {
    fn append(&self, urls: &[String]) -> usize {
        let mut links = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut added = 0;
        for url in urls {
            if links.contains(url) {
                continue;
            }
            if links.len() == CAPACITY {
                links.pop_front();
            }
            links.push_back(url.clone());
            added += 1;
        }
        added
    }

    fn snapshot(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    fn remove(&self, urls: Vec<String>) -> (Vec<String>, bool) {
        let selected: HashSet<_> = urls.into_iter().collect();
        let mut links = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let original = links.len();
        links.retain(|link| !selected.contains(link));
        (links.iter().cloned().collect(), links.len() != original)
    }
}

pub fn collect(app: &AppHandle, urls: &[String]) -> usize {
    let added = app.state::<Collector>().append(urls);
    if added > 0 {
        // No URLs in events. A recreated main window requests the latest snapshot.
        let _ = app.emit_to("main", "collector-changed", ());
    }
    added
}

fn main_only(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Der Linksammler ist nur im Hauptfenster verfügbar.".into())
    }
}

#[tauri::command]
pub fn collected_links(
    window: WebviewWindow,
    queue: State<'_, Collector>,
) -> Result<Vec<String>, String> {
    main_only(window.label())?;
    Ok(queue.snapshot())
}

#[tauri::command]
pub fn remove_collected_links(
    window: WebviewWindow,
    queue: State<'_, Collector>,
    urls: Vec<String>,
) -> Result<Vec<String>, String> {
    main_only(window.label())?;
    let (remaining, changed) = queue.remove(urls);
    if changed {
        let _ = window.emit_to("main", "collector-changed", ());
    }
    Ok(remaining)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicates_are_ignored_and_removal_matches_exactly() {
        let queue = Collector::default();
        let a = String::from("https://files.example/item?a=1");
        let b = String::from("https://files.example/item?a=2");
        assert_eq!(queue.append(&[a.clone(), b.clone(), a.clone()]), 2);
        assert_eq!(queue.append(std::slice::from_ref(&a)), 0);
        assert_eq!(queue.snapshot(), [a.clone(), b.clone()]);
        assert_eq!(queue.remove(vec![a.clone()]), (vec![b.clone()], true));
        assert_eq!(queue.remove(vec![a]), (vec![b], false));
        assert!(!queue.remove(vec![]).1);
    }

    #[test]
    fn bounded_and_clearing_a_snapshot_keeps_new_copies() {
        let queue = Collector::default();
        let all: Vec<_> = (0..=CAPACITY)
            .map(|n| format!("https://files.example/{n}"))
            .collect();
        queue.append(&all);
        let snapshot = queue.snapshot();
        assert_eq!(snapshot, all[1..]);
        let next = String::from("https://files.example/next");
        assert_eq!(queue.append(std::slice::from_ref(&next)), 1);
        assert_eq!(queue.remove(snapshot), (vec![next], true));
        assert_eq!(queue.remove(queue.snapshot()), (Vec::new(), true));
        assert!(queue.snapshot().is_empty());
    }

    #[test]
    fn child_webviews_do_not_get_clipboard_data() {
        assert!(main_only("main").is_ok());
        assert!(main_only("video").is_err());
        assert!(main_only("main-2").is_err());
    }
}
