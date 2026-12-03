//! Opt-in multihoster requests. Credentials are per invocation and never saved
//! in a client, download, URL or error. The caller previews the returned links.
//! API contracts: https://api.real-debrid.com/ · https://docs.alldebrid.com/
//! https://www.premiumize.me/api (Transfers)
use reqwest::{Client, RequestBuilder, multipart, redirect};
use serde_json::Value;
use std::{collections::HashSet, time::Duration};
use url::Url;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_LINKS: usize = 10_000;
const AUTH: &str = "API-Schlüssel fehlt, ist ungültig oder abgelaufen.";
const ACCESS: &str = "Zugriff verweigert. Bitte Konto und Berechtigungen prüfen.";
const LIMIT: &str = "Download-Limit erreicht. Bitte das Kontingent beim Anbieter prüfen.";
const RATE: &str = "Zu viele Anfragen. Bitte später erneut versuchen.";
const UNSUPPORTED: &str = "Dieser Anbieter unterstützt den Link oder Hoster nicht.";
const OFFLINE: &str = "Die Datei ist beim Hoster nicht verfügbar.";
const BUSY: &str = "Der Dienst ist vorübergehend nicht verfügbar.";
const INVALID: &str = "Ungültige Antwort des Anbieters.";
const NO_LINKS: &str = "Der Anbieter hat keine nutzbaren HTTP- oder HTTPS-Links geliefert.";
const TIMEOUT: &str = "Die Anfrage hat zu lange gedauert. Bitte später erneut versuchen.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Provider {
    RealDebrid,
    AllDebrid,
    Premiumize,
}

impl Provider {
    fn parse(name: &str) -> Result<Self, String> {
        match name {
            "realdebrid" => Ok(Self::RealDebrid),
            "alldebrid" => Ok(Self::AllDebrid),
            "premiumize" => Ok(Self::Premiumize),
            _ => Err("Unbekannter Multihoster.".into()),
        }
    }

    fn request(self, client: &Client, url: &str) -> RequestBuilder {
        let (endpoint, field) = match self {
            Self::RealDebrid => (
                "https://api.real-debrid.com/rest/1.0/unrestrict/link",
                "link",
            ),
            Self::AllDebrid => ("https://api.alldebrid.com/v4/link/unlock", "link"),
            Self::Premiumize => ("https://www.premiumize.me/api/transfer/directdl", "src"),
        };
        client.post(endpoint).form(&[(field, url)])
    }
}

fn client(token: &str) -> Result<Client, String> {
    if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(AUTH.into());
    }
    Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::none())
        .user_agent(concat!("GRABONAUT/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "HTTPS-Client konnte nicht gestartet werden.".into())
}

// Hoster links must use a domain. Preserve signed paths and fragments exactly,
// including hoster-specific keys. Never forward embedded login credentials.
fn web_link(link: &str) -> bool {
    if link.len() > 32_768 || link.chars().any(char::is_control) {
        return false;
    }
    let Ok(url) = Url::parse(link) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.domain().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            host.contains('.') && !host.ends_with(".localhost") && !host.ends_with(".local")
        })
}

// Avoid forwarding free-form messages from remote servers or HTTP errors to
// the UI. They may contain submitted URLs, account information or keys.
fn api_error(status: u16, body: &Value) -> Option<&'static str> {
    match status {
        401 => return Some(AUTH),
        403 => return Some(ACCESS),
        429 => return Some(RATE),
        500..=599 => return Some(BUSY),
        _ => {}
    }
    let code = body["error"]["code"]
        .as_str()
        .or_else(|| body["code"].as_str());
    let number = body["error_code"].as_i64();
    Some(match (number, code.unwrap_or_default()) {
        (Some(8), _) | (_, "AUTH_BAD_APIKEY" | "AUTH_MISSING_APIKEY" | "authentication_failed") => {
            AUTH
        }
        (Some(9..=15 | 22), _) | (_, "AUTH_BLOCKED" | "AUTH_USER_BANNED" | "permission_denied") => {
            ACCESS
        }
        (Some(5 | 34), _) | (_, "rate_limit_reached") => RATE,
        (Some(16), _)
        | (_, "LINK_HOST_NOT_SUPPORTED" | "LINK_NOT_SUPPORTED" | "service_unsupported") => {
            UNSUPPORTED
        }
        (Some(18 | 21 | 23 | 36), _)
        | (
            _,
            "LINK_HOST_LIMIT_REACHED"
            | "LINK_TOO_MANY_DOWNLOADS"
            | "FREE_TRIAL_LIMIT_REACHED"
            | "service_limit_reached"
            | "account_limit_reached",
        ) => LIMIT,
        (Some(17 | 19 | 25), _)
        | (
            _,
            "LINK_HOST_UNAVAILABLE"
            | "LINK_HOST_FULL"
            | "LINK_TEMPORARY_UNAVAILABLE"
            | "service_down",
        ) => BUSY,
        (Some(24), _) | (_, "LINK_DOWN" | "not_found") => OFFLINE,
        (Some(20), _) | (_, "MUST_BE_PREMIUM") => "Dieser Link erfordert ein Premium-Konto.",
        (_, "LINK_PASS_PROTECTED") => "Der Hoster verlangt ein Dateipasswort.",
        _ if !(200..300).contains(&status)
            || body["status"] == "error"
            || !body["error"].is_null()
            || number.is_some() =>
        {
            "Der Anbieter konnte die Anfrage nicht verarbeiten."
        }
        _ => return None,
    })
}

async fn send(request: RequestBuilder, token: &str) -> Result<Value, String> {
    let mut response = request.bearer_auth(token).send().await.map_err(|e| {
        if e.is_timeout() {
            TIMEOUT
        } else {
            "Verbindung zum Anbieter fehlgeschlagen."
        }
    })?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| INVALID)? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("Antwort des Anbieters zu groß.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if let Some(message) = api_error(status, &body) {
        return Err(message.into());
    }
    if !body.is_object() && !body.is_array() {
        return Err(INVALID.into());
    }
    Ok(body)
}

fn links<'a>(values: impl Iterator<Item = &'a Value>) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for value in values {
        let link = value.as_str().ok_or(NO_LINKS)?.trim();
        if !web_link(link) {
            return Err(NO_LINKS.into());
        }
        if seen.insert(link) {
            if result.len() == MAX_LINKS {
                return Err("Zu viele Links. Bitte eine kleinere Liste wählen.".into());
            }
            result.push(link.to_owned());
        }
    }
    if result.is_empty() {
        return Err(NO_LINKS.into());
    }
    Ok(result)
}

fn downloads(provider: Provider, body: &Value) -> Result<Vec<String>, String> {
    match provider {
        Provider::RealDebrid => {
            let items = body
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(body));
            links(items.iter().map(|item| &item["download"]))
        }
        Provider::AllDebrid if body["status"] == "success" => {
            let data = &body["data"];
            if data["link"].is_null() && data["streams"].is_array() {
                return Err("Für die Qualitätsauswahl bitte den Video-Download nutzen.".into());
            }
            links(std::iter::once(&data["link"]))
        }
        Provider::Premiumize if body["status"] == "success" => {
            let items = body["content"].as_array().ok_or(INVALID)?;
            links(items.iter().map(|item| &item["link"]))
        }
        _ => Err(INVALID.into()),
    }
}

async fn delayed(client: &Client, token: &str, id: u64) -> Result<Vec<String>, String> {
    // AllDebrid requires a gap of at least five seconds between polls.
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let request = client
            .post("https://api.alldebrid.com/v4/link/delayed")
            .form(&[("id", id)]);
        let body = send(request, token).await?;
        match body["data"]["status"].as_u64() {
            Some(1) => continue,
            Some(2) => return downloads(Provider::AllDebrid, &body),
            Some(3) => return Err("AllDebrid konnte den Link nicht erzeugen.".into()),
            _ => return Err(INVALID.into()),
        }
    }
}

#[tauri::command]
pub async fn resolve_hoster(
    provider: String,
    token: String,
    url: String,
) -> Result<Vec<String>, String> {
    let provider = Provider::parse(&provider)?;
    let url = url.trim();
    if !web_link(url) {
        return Err("Bitte einen HTTP(S)-Link mit Domain und ohne Anmeldedaten eingeben.".into());
    }
    let token = token.trim();
    let client = client(token)?;
    let body = send(provider.request(&client, url), token).await?;
    if provider == Provider::AllDebrid
        && body["status"] == "success"
        && let Some(id) = body["data"]["delayed"].as_u64().filter(|id| *id > 0)
    {
        return tokio::time::timeout(Duration::from_secs(90), delayed(&client, token, id))
            .await
            .map_err(|_| TIMEOUT)?;
    }
    downloads(provider, &body)
}

fn container_part(filename: &str, bytes: Vec<u8>) -> Result<multipart::Part, String> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("Der Container ist leer oder größer als 4 MiB.".into());
    }
    let extension = filename
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    let Some(ext @ ("dlc" | "ccf" | "rsdf")) = extension.as_deref() else {
        return Err("Bitte eine DLC-, CCF- oder RSDF-Datei auswählen.".into());
    };
    // Do not transmit the local filename or path.
    multipart::Part::bytes(bytes)
        .file_name(format!("links.{ext}"))
        .mime_str("application/octet-stream")
        .map_err(|_| INVALID.into())
}

fn container_links(body: &Value) -> Result<Vec<String>, String> {
    if body["status"] != "success" || body["type"] != "container" {
        return Err("Premiumize hat die Datei nicht als Linkcontainer erkannt.".into());
    }
    let items = body["content"].as_array().ok_or(INVALID)?;
    links(items.iter().map(|item| {
        if item.is_string() {
            item
        } else {
            &item["link"]
        }
    }))
}

/// Called only after the user has explicitly selected the Premiumize import.
/// Return original links for review without initiating another provider request.
#[tauri::command]
pub async fn open_premiumize_container(
    token: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Vec<String>, String> {
    let part = container_part(&filename, bytes)?;
    let token = token.trim();
    let request = client(token)?
        .post("https://www.premiumize.me/api/transfer/create")
        .multipart(multipart::Form::new().part("src", part));
    container_links(&send(request, token).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn checks_urls_before_sending_and_before_returning() {
        for bad in [
            "javascript:a",
            "magnet:?x",
            "file:///c:/foo",
            "https://localhost/test",
            "https://example.local/",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://user:p@host.test/",
            "https://example.test/\nextra",
        ] {
            assert!(!web_link(bad));
            assert!(downloads(Provider::RealDebrid, &json!({"download":bad})).is_err());
        }
        assert!(web_link("https://host.test/path?token=a%2Bb#x"));
    }

    #[test]
    fn rejects_unknown_providers_and_malformed_keys() {
        assert!(Provider::parse("https://other.test/").is_err());
        assert!(client("").is_err());
        assert!(client("key\nnext").is_err());
        assert!(client(&"x".repeat(4097)).is_err());
    }

    #[test]
    fn request_keeps_keys_out_of_url_and_encodes_the_entire_source_link() {
        let client = client("dummy").unwrap();
        for (provider, host, field) in [
            (Provider::RealDebrid, "api.real-debrid.com", "link"),
            (Provider::AllDebrid, "api.alldebrid.com", "link"),
            (Provider::Premiumize, "www.premiumize.me", "src"),
        ] {
            let source = "https://host.test/file?a=a%2Bb&b=2#x";
            let req = provider
                .request(&client, source)
                .bearer_auth("dummy")
                .build()
                .unwrap();
            assert_eq!(req.url().scheme(), "https");
            assert_eq!(req.url().host_str(), Some(host));
            assert!(req.url().query().is_none());
            assert_eq!(req.headers()["authorization"], "Bearer dummy");
            let bytes = req.body().unwrap().as_bytes().unwrap();
            assert_eq!(
                url::form_urlencoded::parse(bytes)
                    .into_owned()
                    .collect::<Vec<_>>(),
                vec![(field.to_owned(), source.to_owned())]
            );
        }
    }

    #[test]
    fn extracts_single_and_multiple_results_preserving_order_and_signed_urls() {
        let a = "https://cdn.test/a?check=23%2F9";
        let b = "http://cdn.test/b";
        assert_eq!(
            downloads(Provider::RealDebrid, &json!({"download":a})).unwrap(),
            [a]
        );
        assert_eq!(
            downloads(
                Provider::RealDebrid,
                &json!([{"download":a},{"download":b}])
            )
            .unwrap(),
            [a, b]
        );
        assert_eq!(
            downloads(
                Provider::AllDebrid,
                &json!({"status":"success","data":{"link":a}})
            )
            .unwrap(),
            [a]
        );
        let payload = json!({"status":"success","content":[{"link":a},{"link":b},{"link":a}]});
        assert_eq!(downloads(Provider::Premiumize, &payload).unwrap(), [a, b]);
        assert!(
            downloads(
                Provider::Premiumize,
                &json!({"status":"success","content":[]})
            )
            .is_err()
        );
        assert!(
            downloads(
                Provider::AllDebrid,
                &json!({"status":"error","data":{"link":a}})
            )
            .is_err()
        );
    }

    #[test]
    fn errors_are_actionable_without_echoing_provider_text() {
        assert_eq!(api_error(401, &Value::Null), Some(AUTH));
        assert_eq!(api_error(429, &Value::Null), Some(RATE));
        assert_eq!(api_error(503, &Value::Null), Some(BUSY));
        assert_eq!(api_error(400, &json!({"error_code":16})), Some(UNSUPPORTED));
        assert_eq!(
            api_error(200, &json!({"error":{"code":"LINK_DOWN"}})),
            Some(OFFLINE)
        );
        assert_eq!(
            api_error(
                200,
                &json!({"status":"error","code":"account_limit_reached"})
            ),
            Some(LIMIT)
        );
        assert!(
            !api_error(400, &json!({"message":"confidential"}))
                .unwrap()
                .contains("confidential")
        );
        assert_eq!(
            api_error(200, &json!([{"download":"https://cdn.test/file"}])),
            None
        );
    }

    #[test]
    fn validates_container_and_requires_confirmed_container_response() {
        for filename in ["a.DLC", "b.ccf", "c.RsDf"] {
            assert!(container_part(filename, vec![1]).is_ok());
        }
        assert!(container_part("dlc", vec![1]).is_err());
        assert!(container_part("a.dlc.exe", vec![1]).is_err());
        assert!(container_part("a.dlc", vec![]).is_err());
        assert!(container_part("a.dlc", vec![0; MAX_BYTES + 1]).is_err());
        let link = "https://host.test/f";
        assert!(
            container_links(&json!({"status":"success","id":"transfer","content":[link]})).is_err()
        );
        let response =
            json!({"status":"success","type":"container","content":[link,{"link":link}]});
        assert_eq!(container_links(&response).unwrap(), [link]);
    }
}
