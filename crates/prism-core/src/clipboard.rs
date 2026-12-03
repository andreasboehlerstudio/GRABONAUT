//! Opt-in clipboard monitor. Read only fresh copies, never clipboard history.

use std::collections::{HashSet, hash_map::RandomState};
use std::hash::BuildHasher;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use url::Url;

const MAX_COPY: usize = 1024 * 1024;
const MAX_URL: usize = 8192;
const MAX_LINKS: usize = 200;

fn sensitive_name(name: &str) -> bool {
    let key: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    matches!(
        key.as_str(),
        "auth"
            | "authenticate"
            | "authentication"
            | "authorize"
            | "authorization"
            | "oauth"
            | "oauth2"
            | "login"
            | "signin"
            | "signup"
            | "logout"
            | "sso"
            | "verify"
            | "verification"
            | "recover"
            | "recovery"
            | "reset"
            | "password"
            | "passwd"
            | "pwd"
            | "magiclink"
            | "apikey"
            | "credential"
            | "credentials"
            | "session"
            | "sessionid"
            | "sid"
            | "otp"
            | "passcode"
            | "saml"
            | "samlresponse"
    ) || key.contains("callback")
        || key.contains("password")
        || key.ends_with("token")
        || key.starts_with("reset")
        || key.ends_with("secret")
        || key.ends_with("credential")
}

fn sensitive_link(url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return true;
    }
    if url
        .host_str()
        .is_some_and(|host| host.split('.').next().is_some_and(sensitive_name))
    {
        return true;
    }
    let path = percent_encoding::percent_decode_str(url.path()).decode_utf8_lossy();
    if path.split(['/', '.', ';', '=']).any(sensitive_name) {
        return true;
    }
    // Hash routes and OAuth implicit grants may carry the same sensitive fields as queries.
    [url.query(), url.fragment()]
        .into_iter()
        .flatten()
        .any(|raw| {
            let decoded = percent_encoding::percent_decode_str(raw).decode_utf8_lossy();
            decoded.split(['&', '?', ';', '/']).any(|part| {
                let (key, value) = part.split_once('=').unwrap_or((part, ""));
                sensitive_name(key)
                    || key.eq_ignore_ascii_case("code")
                    || (matches!(
                        key.to_ascii_lowercase().as_str(),
                        "action" | "mode" | "flow"
                    ) && sensitive_name(value))
            })
        })
}

fn qualifies(raw: &str, extensions: &[String]) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_URL
        || raw
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | '\\'))
    {
        return false;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if sensitive_link(&url) {
        return false;
    }
    if url.scheme() == "magnet" {
        return url.path().is_empty()
            && !url.has_host()
            && url.query_pairs().any(|(k, v)| {
                let v = v.to_ascii_lowercase();
                k.eq_ignore_ascii_case("xt")
                    && ["urn:btih:", "urn:btmh:"].iter().any(|prefix| {
                        v.strip_prefix(*prefix).is_some_and(|hash| {
                            !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_alphanumeric())
                        })
                    })
            });
    }
    let Some((_, tail)) = raw.split_once("://") else {
        return false;
    };
    let authority = tail.split(['/', '?', '#']).next().unwrap_or_default();
    if !url.has_host() || authority.is_empty() || authority.contains('@') {
        return false;
    }
    match url.scheme() {
        // A standalone URL may be a hoster's share page, a watch page or a manifest
        // with no useful filename. Classification happens only when the user imports it.
        "http" | "https" => true,
        "ftp" | "ftps" => url
            .path()
            .rsplit_once('.')
            .is_some_and(|(_, ext)| extensions.iter().any(|e| e.eq_ignore_ascii_case(ext))),
        _ => false,
    }
}

/// Each non-empty candidate must occupy its own line. Never mine messages or HTML
/// for embedded links. Preserve the original spelling and signed URL parameters.
pub fn extract_urls(text: &str, extensions: &[String]) -> Vec<String> {
    if text.len() > MAX_COPY {
        return Vec::new();
    }
    let mut seen = HashSet::new();
    text.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| qualifies(line, extensions) && seen.insert(*line))
        .take(MAX_LINKS)
        .map(str::to_owned)
        .collect()
}

/// Background clipboard poller. Dropping the handle stops it.
pub struct ClipboardMonitor {
    stop: Arc<AtomicBool>,
}

impl ClipboardMonitor {
    /// Spawn the poller. `extensions` is re-read on every change so settings apply live.
    pub fn spawn<E, F>(extensions: E, on_urls: F) -> Self
    where
        E: Fn() -> Option<Vec<String>> + Send + 'static,
        F: Fn(Vec<String>) + Send + 'static,
    {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        std::thread::Builder::new()
            .name("grabonaut-clipboard".into())
            .spawn(move || {
                let mut clipboard = None;
                let mut stamp = None;
                let fingerprints = RandomState::new();
                let mut previous = None;
                while !flag.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(250));
                    // Before even constructing the platform handle or checking metadata.
                    let Some(exts) = extensions() else {
                        clipboard = None;
                        previous = None;
                        stamp = None;
                        continue;
                    };
                    let first = clipboard.is_none();
                    if first {
                        let Ok(handle) = arboard::Clipboard::new() else {
                            continue;
                        };
                        clipboard = Some(handle);
                    }
                    let now = change_stamp();
                    // A fresh enablement is a new baseline, never a request to read an
                    // earlier copy. With an OS counter even the baseline needs no text.
                    if now.is_some() && (first || now == stamp) {
                        stamp = now;
                        continue;
                    }
                    if is_concealed() {
                        stamp = now;
                        continue;
                    }
                    let Some(handle) = clipboard.as_mut() else {
                        continue;
                    };
                    let Ok(text) = handle.get_text() else {
                        continue;
                    };
                    // Drop a racing replacement, in particular a concealed one.
                    if change_stamp() != now || is_concealed() {
                        continue;
                    }
                    stamp = now;
                    if now.is_none() {
                        // Platforms without a sequence number keep one keyed fingerprint,
                        // never the last copied text, to avoid repeatedly importing it.
                        let digest = fingerprints.hash_one(&text);
                        let same = previous.replace(digest) == Some(digest);
                        if first || same {
                            continue;
                        }
                    }
                    let urls = extract_urls(&text, &exts);
                    if !urls.is_empty() && extensions().is_some() {
                        on_urls(urls);
                    }
                }
            })
            .expect("spawn clipboard thread");
        Self { stop }
    }
}

/// A counter the OS bumps on every clipboard change (`None`: not available, read every time).
#[cfg(windows)]
fn change_stamp() -> Option<i64> {
    // SAFETY: no arguments; returns 0 when the caller has no window station access.
    let n = unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
    (n != 0).then_some(n as i64)
}

#[cfg(target_os = "macos")]
#[allow(unused_unsafe)]
fn change_stamp() -> Option<i64> {
    let pb = unsafe { objc2_app_kit::NSPasteboard::generalPasteboard() };
    Some(unsafe { pb.changeCount() } as i64)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn change_stamp() -> Option<i64> {
    None
}

/// Content marked secret by password managers (nspasteboard.org / Windows exclusion format).
#[cfg(windows)]
fn is_concealed() -> bool {
    use windows_sys::Win32::System::DataExchange::{
        IsClipboardFormatAvailable, RegisterClipboardFormatW,
    };
    let name: Vec<u16> = "ExcludeClipboardContentFromMonitorProcessing\0"
        .encode_utf16()
        .collect();
    // SAFETY: NUL-terminated UTF-16 string; both calls only query clipboard metadata.
    unsafe {
        let fmt = RegisterClipboardFormatW(name.as_ptr());
        fmt != 0 && IsClipboardFormatAvailable(fmt) != 0
    }
}

#[cfg(target_os = "macos")]
#[allow(unused_unsafe)]
fn is_concealed() -> bool {
    let pb = unsafe { objc2_app_kit::NSPasteboard::generalPasteboard() };
    let Some(types) = (unsafe { pb.types() }) else {
        return false;
    };
    types.iter().any(|t| {
        let t = t.to_string();
        t == "org.nspasteboard.ConcealedType" || t == "org.nspasteboard.TransientType"
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn is_concealed() -> bool {
    false
}

impl Drop for ClipboardMonitor {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// This test replaces clipboard contents. Never run it on a developer desktop.
    #[cfg(windows)]
    #[test]
    #[ignore = "requires a disposable GitHub-hosted Windows runner"]
    fn windows_clipboard_round_trip() {
        use std::sync::mpsc;
        assert_eq!(std::env::var("GITHUB_ACTIONS").as_deref(), Ok("true"));
        assert_eq!(
            std::env::var("RUNNER_ENVIRONMENT").as_deref(),
            Ok("github-hosted")
        );

        let mut writer = arboard::Clipboard::new().expect("test clipboard");
        writer.set_text("https://files.example/stale.zip").unwrap();
        let enabled = Arc::new(AtomicBool::new(false));
        let toggle = enabled.clone();
        let (tx, rx) = mpsc::channel();
        let (poll, ticks) = mpsc::channel();
        let _monitor = ClipboardMonitor::spawn(
            move || {
                let on = toggle.load(Ordering::SeqCst);
                let _ = poll.send(on);
                on.then(Vec::new)
            },
            move |links| {
                let _ = tx.send(links);
            },
        );
        let wait = Duration::from_secs(5);
        let quiet = || {
            assert!(matches!(
                rx.recv_timeout(Duration::from_millis(850)),
                Err(mpsc::RecvTimeoutError::Timeout)
            ))
        };
        assert!(!ticks.recv_timeout(wait).unwrap());
        enabled.store(true, Ordering::SeqCst);
        while !ticks.recv_timeout(wait).unwrap() {}
        quiet(); // the copy from before opt-in must not be imported

        let a = "https://files.example/part1.zip";
        let b = "https://files.example/part2.zip";
        writer.set_text(format!("{a}\r\n{b}\r\n{a}")).unwrap();
        assert_eq!(rx.recv_timeout(wait).unwrap(), [a, b]);
        quiet(); // no repeated events for the same clipboard revision
        let hls = "https://media.example/video.m3u8";
        writer.set_text(hls).unwrap();
        assert_eq!(rx.recv_timeout(wait).unwrap(), [hls]);
        writer.set_text("ordinary text").unwrap();
        quiet();
        enabled.store(false, Ordering::SeqCst);
        while ticks.recv_timeout(wait).unwrap() {}
        writer
            .set_text("https://files.example/disabled.zip")
            .unwrap();
        quiet();
    }

    #[test]
    fn accepts_explicit_lists_in_order_and_preserves_urls() {
        let expected = [
            "https://files.example/aBcd",
            "https://www.youtube.com/watch?v=9a82&t=1",
            "https://player.example/live.m3u8?quality=high",
            "http://media.example/track.mpd",
            "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Demo",
            "ftp://files.example/set.ZIP",
        ];
        let text = format!("\u{feff}  {} \r\n{}\n", expected.join("\r\n"), expected[0]);
        assert_eq!(extract_urls(&text, &["zip".into()]), expected);
        assert_eq!(extract_urls(expected[0], &[]), [expected[0]]);
    }

    #[test]
    fn skips_prose_credentials_and_login_flows() {
        for text in [
            "Get https://files.example/a.zip here",
            "<a href=\"https://files.example/movie.mp4\">",
            "https://files.example/a.zip some notes",
            "https://username:password@files.example/a.zip",
            "https://username@files.example",
            "https://example.com/auth/continue",
            "https://example.com/oauth2/callback?state=a",
            "https://example.com/Reset-Password/a",
            "https://example.com/%63allback",
            "https://example.com/#/reset-password/abc",
            "https://example.com/#access_token=private",
            "https://example.com/path?api_key=hidden",
            "https://example.com/index.php?action=resetPassword",
            "https://example.com/?CoDe=x",
            "magnet:?dn=invalid",
            "file:///private.zip",
        ] {
            assert!(extract_urls(text, &["zip".into()]).is_empty(), "{text}");
        }
    }

    #[test]
    fn rejects_oversize_input_and_caps_list_length() {
        let long = format!("https://files.example/{}", "a".repeat(MAX_URL));
        assert!(extract_urls(&long, &[]).is_empty());
        let huge = format!("https://files.example/1\n{}", "x".repeat(MAX_COPY));
        assert!(extract_urls(&huge, &[]).is_empty());
        let list: String = (0..=MAX_LINKS)
            .map(|i| format!("https://files.example/{i}\n"))
            .collect();
        assert_eq!(extract_urls(&list, &[]).len(), MAX_LINKS);
    }
}
