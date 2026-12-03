//! Explicit handoff to JDownloader's local Click'n'Load interface. JDownloader
//! handles permission prompts, DLC processing and any subsequent hoster activity.
//! See JDownloader's org/jdownloader/api/cnl2/ExternInterfaceImpl.java.
use std::time::Duration;

const JD_PORT: u16 = 9666;
const UNAVAILABLE: &str = "JDownloader ist nicht erreichbar. Starte JDownloader und aktiviere Click’n’Load auf Port 9666.";
const REJECTED: &str = "JDownloader hat die Übergabe nicht bestätigt. Prüfe den Dialog und den Linksammler in JDownloader.";

enum Payload {
    Dlc(String),
    Links(String),
}

fn dlc(bytes: Vec<u8>) -> Result<Payload, String> {
    const INVALID: &str = "Die Datei sieht nicht wie ein gültiger DLC-Container aus.";
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("DLC-Dateien dürfen höchstens 8 MiB groß sein.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| INVALID)?;
    let text = text.trim_start_matches('\u{feff}').trim();
    // As in JD's DLC reader, reject small files and non-Base64 contents.
    // Keep the original encoded payload, including any embedded line breaks.
    if text.len() < 100
        || !text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=\r\n".contains(&b))
    {
        return Err(INVALID.into());
    }
    Ok(Payload::Dlc(text.into()))
}

fn links(urls: Vec<String>) -> Result<Payload, String> {
    if urls.is_empty() || urls.len() > 1000 {
        return Err("Wähle zwischen 1 und 1.000 Links für JDownloader aus.".into());
    }
    for raw in &urls {
        if raw.len() > 16 * 1024
            || raw.chars().any(|c| c.is_whitespace() || c.is_control())
            || !url::Url::parse(raw).is_ok_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && url.has_host()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
        {
            return Err(
                "Für die Übergabe sind nur HTTP(S)-Links ohne Anmeldedaten zulässig.".into(),
            );
        }
    }
    Ok(Payload::Links(urls.join("\r\n")))
}

#[tauri::command]
pub async fn send_to_jdownloader(bytes: Vec<u8>) -> Result<(), String> {
    post(JD_PORT, dlc(bytes)?).await
}

#[tauri::command]
pub async fn send_links_to_jdownloader(urls: Vec<String>) -> Result<(), String> {
    post(JD_PORT, links(urls)?).await
}

async fn post(port: u16, payload: Payload) -> Result<(), String> {
    let (endpoint, key, value) = match payload {
        Payload::Dlc(text) => ("addcrypted", "crypted", text),
        Payload::Links(text) => ("add", "urls", text),
    };
    let client = reqwest::Client::builder()
        .user_agent("GRABONAUT")
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        // Allow time for the user to approve the request in JDownloader.
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let mut response = client
        .post(format!("http://127.0.0.1:{port}/flash/{endpoint}"))
        .form(&[(key, value)])
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                REJECTED
            } else {
                UNAVAILABLE
            }
        })?;
    if !response.status().is_success() {
        return Err(REJECTED.into());
    }
    // JD also returns HTTP 200 on denial. Never echo a response body that may
    // contain the user's URLs, paths or other application-specific data.
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| REJECTED)? {
        if body.len() + chunk.len() > 1024 {
            return Err(REJECTED.into());
        }
        body.extend_from_slice(&chunk);
    }
    if body.trim_ascii() != b"success" {
        return Err(REJECTED.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    // A one-request loopback stand-in. The tests never contact the user's JD.
    async fn exchange(payload: Payload, reply: &str) -> (String, Result<(), String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = async {
            let (socket, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(socket);
            let mut first = String::new();
            stream.read_line(&mut first).await.unwrap();
            let mut len = 0;
            loop {
                let mut line = String::new();
                assert!(stream.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(s) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = s.trim().parse().unwrap();
                }
            }
            let mut buf = vec![0; len];
            stream.read_exact(&mut buf).await.unwrap();
            stream.write_all(reply.as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
            first + &String::from_utf8(buf).unwrap()
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(server, post(port, payload))
        })
        .await
        .unwrap()
    }

    const OK: &str = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nsuccess\r\n";

    #[tokio::test]
    async fn sends_dlc_as_form_text_without_double_encoding() {
        let content = format!("{}+/==", "A".repeat(112));
        let (request, result) = exchange(dlc(content.into_bytes()).unwrap(), OK).await;
        result.unwrap();
        assert_eq!(
            request,
            format!(
                "POST /flash/addcrypted HTTP/1.1\r\ncrypted={}%2B%2F%3D%3D",
                "A".repeat(112)
            )
        );
    }

    #[tokio::test]
    async fn hoster_links_use_a_single_multiline_urls_field() {
        let payload = links(vec![
            "https://a.test/1?k=1&n=2".into(),
            "https://b.test/2".into(),
        ])
        .unwrap();
        let (request, result) = exchange(payload, OK).await;
        result.unwrap();
        assert_eq!(
            request,
            "POST /flash/add HTTP/1.1\r\nurls=https%3A%2F%2Fa.test%2F1%3Fk%3D1%26n%3D2%0D%0Ahttps%3A%2F%2Fb.test%2F2"
        );
    }

    #[tokio::test]
    async fn rejects_http_success_with_failed_body_and_does_not_follow_redirects() {
        for reply in [
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nfailed denied\r\n",
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: /other\r\nConnection: close\r\n\r\nsuccess",
        ] {
            let (_, result) = exchange(links(vec!["https://a.test".into()]).unwrap(), reply).await;
            assert_eq!(result.unwrap_err(), REJECTED);
        }
    }

    #[test]
    fn rejects_malformed_files_and_non_web_links() {
        assert!(dlc(vec![b'!'; 200]).is_err());
        assert!(dlc(vec![b'A'; 99]).is_err());
        assert!(links(vec![]).is_err());
        for input in [
            "file:///example",
            "https://a.test/\nhttps://b.test/",
            "https://u:p@a.test/",
        ] {
            assert!(links(vec![input.into()]).is_err());
        }
    }
}
