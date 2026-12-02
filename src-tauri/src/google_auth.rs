use crate::storage::{now_unix_secs, SharedStorage};
use base64::Engine;
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use windows::core::{w, PCWSTR};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const REDIRECT_URI_HINT: &str = "http://127.0.0.1 (auto port)";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GoogleClientConfig {
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: i64,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleAuthStatus {
    pub connected: bool,
    pub email: Option<String>,
    pub has_client_config: bool,
    pub client_id_preview: Option<String>,
    pub redirect_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GmailMessage {
    pub id: String,
    pub thread_id: String,
    pub from: String,
    pub subject: String,
    pub snippet: String,
    pub date_unix: i64,
    pub unread: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub id: String,
    pub summary: String,
    pub start_iso: String,
    pub end_iso: String,
    pub day_key: String, // YYYY-MM-DD local date
    pub all_day: bool,
    pub location: Option<String>,
    pub html_link: Option<String>,
    pub meet_link: Option<String>,
}

pub fn get_google_auth_status(storage: &SharedStorage) -> GoogleAuthStatus {
    let cfg: Option<GoogleClientConfig> = storage.get_setting("google_client_config").ok().flatten();
    let tokens: Option<GoogleTokens> = storage.get_setting("google_tokens").ok().flatten();

    let has_cfg = cfg
        .as_ref()
        .map(|c| !c.client_id.trim().is_empty())
        .unwrap_or(false);
    let preview = cfg.and_then(|c| {
        let trimmed = c.client_id.trim();
        if trimmed.is_empty() {
            None
        } else if trimmed.len() > 20 {
            Some(format!("{}…", &trimmed[..20]))
        } else {
            Some(trimmed.to_string())
        }
    });

    GoogleAuthStatus {
        connected: tokens.is_some(),
        email: tokens.map(|t| t.email),
        has_client_config: has_cfg,
        client_id_preview: preview,
        redirect_uri: REDIRECT_URI_HINT.to_string(),
    }
}

pub fn save_google_client_config(
    storage: &SharedStorage,
    client_id: String,
    client_secret: String,
) -> Result<GoogleAuthStatus, String> {
    let cfg = GoogleClientConfig {
        client_id: client_id.trim().to_string(),
        client_secret: client_secret.trim().to_string(),
    };
    if cfg.client_id.is_empty() {
        return Err("Google OAuth Client ID is required".into());
    }
    storage.set_setting("google_client_config", &cfg)?;
    Ok(get_google_auth_status(storage))
}

pub fn disconnect_google(app: &AppHandle, storage: &SharedStorage) -> Result<GoogleAuthStatus, String> {
    let conn = storage.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM kv_settings WHERE key = 'google_tokens'", [])
        .map_err(|e| e.to_string())?;
    drop(conn);
    let status = get_google_auth_status(storage);
    let _ = app.emit("island://google-auth", &status);
    Ok(status)
}

pub fn open_url_in_browser(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http/https URLs can be opened".into());
    }
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            None,
            None,
            SW_SHOWNORMAL,
        );
    }
    Ok(())
}

fn make_pkce_pair() -> (String, String, String) {
    let seed = format!(
        "{}-{}-{}",
        now_unix_secs(),
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let mut h1 = Sha256::new();
    h1.update(seed.as_bytes());
    h1.update(b":verifier");
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(h1.finalize());

    let mut h2 = Sha256::new();
    h2.update(verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(h2.finalize());

    let mut h3 = Sha256::new();
    h3.update(seed.as_bytes());
    h3.update(b":state");
    let state = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&h3.finalize()[..16]);

    (verifier, challenge, state)
}

fn url_encode(input: &str) -> String {
    let mut out = String::new();
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn parse_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let k = parts.next()?;
        let v = parts.next().unwrap_or("");
        if k == key {
            return Some(url_decode(v));
        }
    }
    None
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub async fn start_google_oauth_flow(
    app: AppHandle,
    storage: SharedStorage,
) -> Result<GoogleAuthStatus, String> {
    let cfg: GoogleClientConfig = storage
        .get_setting("google_client_config")?
        .filter(|c: &GoogleClientConfig| !c.client_id.trim().is_empty())
        .ok_or_else(|| "Enter your Google OAuth Client ID first.".to_string())?;

    let (verifier, challenge, expected_state) = make_pkce_pair();

    let scopes = [
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/calendar.readonly",
        "https://www.googleapis.com/auth/userinfo.email",
    ]
    .join(" ");

    // Bind port 0 so Windows assigns a guaranteed free, non-excluded localhost port
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("Could not bind localhost OAuth port: {}", e))?;
    let bound_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let dynamic_redirect_uri = format!("http://127.0.0.1:{}/oauth/callback", bound_port);

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256&state={}",
        url_encode(&cfg.client_id),
        url_encode(&dynamic_redirect_uri),
        url_encode(&scopes),
        url_encode(&challenge),
        url_encode(&expected_state),
    );

    open_url_in_browser(&auth_url)?;

    let (mut stream, _) = tokio::time::timeout(
        std::time::Duration::from_secs(180),
        listener.accept(),
    )
    .await
    .map_err(|_| "Google sign-in timed out. Please try again.".to_string())?
    .map_err(|e| e.to_string())?;

    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("");
    let query = path_and_query.split('?').nth(1).unwrap_or("");

    let returned_state = parse_query_param(query, "state").unwrap_or_default();
    let auth_code = parse_query_param(query, "code");
    let auth_err = parse_query_param(query, "error");

    let html_ok = "<html><body style='background:#0a0a0a;color:#f5f5f5;font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0'><div style='text-align:center'><h2>Connected to MyIsland</h2><p style='color:#b3b3b3'>Gmail, Google Calendar, and Antigravity are now unlocked. You can close this tab.</p></div></body></html>";
    let html_err = "<html><body style='background:#0a0a0a;color:#f5f5f5;font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0'><div style='text-align:center'><h2>Sign-in cancelled</h2><p style='color:#b3b3b3'>You can close this tab and try again from MyIsland.</p></div></body></html>";

    let body = if auth_code.is_some() && returned_state == expected_state {
        html_ok
    } else {
        html_err
    };
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes()).await;

    if let Some(err) = auth_err {
        return Err(format!("Google sign-in denied: {}", err));
    }
    if returned_state != expected_state {
        return Err("OAuth state mismatch. Please retry.".into());
    }
    let code = auth_code.ok_or_else(|| "Missing authorization code from Google".to_string())?;

    // Exchange authorization code for tokens
    let client = reqwest::Client::new();
    let mut form: Vec<(&str, String)> = vec![
        ("code", code),
        ("client_id", cfg.client_id.clone()),
        ("redirect_uri", dynamic_redirect_uri),
        ("grant_type", "authorization_code".to_string()),
        ("code_verifier", verifier),
    ];
    if !cfg.client_secret.is_empty() {
        form.push(("client_secret", cfg.client_secret.clone()));
    }

    let token_resp = client
        .post("https://oauth2.googleapis.com/token")
        .form(&form)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !token_resp.status().is_success() {
        let txt = token_resp.text().await.unwrap_or_default();
        return Err(format!("Token exchange failed: {}", txt));
    }

    let token_json: Value = token_resp.json().await.map_err(|e| e.to_string())?;
    let access_token = token_json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "No access_token returned".to_string())?
        .to_string();
    let refresh_token = token_json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let expires_in = token_json
        .get("expires_in")
        .and_then(|v| v.as_i64())
        .unwrap_or(3500);

    // Fetch authenticated Gmail email address
    let userinfo: Value = client
        .get("https://www.googleapis.com/oauth2/v2/userinfo")
        .bearer_auth(&access_token)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let email = userinfo
        .get("email")
        .and_then(|v| v.as_str())
        .unwrap_or("Connected Google Account")
        .to_string();

    let saved_tokens = GoogleTokens {
        access_token,
        refresh_token,
        expires_at: now_unix_secs() + expires_in - 60,
        email,
    };
    storage.set_setting("google_tokens", &saved_tokens)?;

    let status = get_google_auth_status(&storage);
    let _ = app.emit("island://google-auth", &status);
    Ok(status)
}

fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .connect_timeout(Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn refresh_access_token(storage: &SharedStorage) -> Result<String, String> {
    let mut tokens: GoogleTokens = storage
        .get_setting("google_tokens")?
        .ok_or_else(|| "Not connected to Gmail".to_string())?;

    let refresh = tokens
        .refresh_token
        .clone()
        .ok_or_else(|| "Session expired. Please reconnect Gmail.".to_string())?;
    let cfg: GoogleClientConfig = storage
        .get_setting("google_client_config")?
        .ok_or_else(|| "Missing Google OAuth Client ID".to_string())?;

    let client = build_http_client();
    let mut form = vec![
        ("client_id", cfg.client_id),
        ("refresh_token", refresh),
        ("grant_type", "refresh_token".to_string()),
    ];
    if !cfg.client_secret.is_empty() {
        form.push(("client_secret", cfg.client_secret));
    }

    let resp = client
        .post("https://oauth2.googleapis.com/token")
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("Network error refreshing Google session: {}", e))?;

    if !resp.status().is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        if err_body.contains("invalid_grant") {
            return Err("Google session expired (invalid_grant). Please reconnect Gmail.".into());
        }
        return Err(format!("Could not refresh Google session: {}", err_body));
    }

    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let new_token = val
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing refreshed access_token".to_string())?
        .to_string();
    let expires_in = val.get("expires_in").and_then(|v| v.as_i64()).unwrap_or(3500);

    tokens.access_token = new_token.clone();
    tokens.expires_at = now_unix_secs() + expires_in - 60;
    let _ = storage.set_setting("google_tokens", &tokens);
    Ok(new_token)
}

async fn get_valid_access_token(storage: &SharedStorage) -> Result<String, String> {
    let tokens: GoogleTokens = storage
        .get_setting("google_tokens")?
        .ok_or_else(|| "Not connected to Gmail".to_string())?;

    if now_unix_secs() < tokens.expires_at {
        return Ok(tokens.access_token);
    }

    refresh_access_token(storage).await
}

pub async fn fetch_gmail_messages(storage: &SharedStorage) -> Result<Vec<GmailMessage>, String> {
    let mut token = get_valid_access_token(storage).await?;
    let client = build_http_client();
    let list_url =
        "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=12&labelIds=INBOX";

    let mut list_resp = client
        .get(list_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Gmail network error: {}", e))?;

    // Auto-refresh once if Google rejected the cached access token with 401
    if list_resp.status().as_u16() == 401 {
        token = refresh_access_token(storage).await?;
        list_resp = client
            .get(list_url)
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| format!("Gmail network error: {}", e))?;
    }

    if !list_resp.status().is_success() {
        let body = list_resp.text().await.unwrap_or_default();
        return Err(format!("Gmail API error: {}", body));
    }

    let list_json: Value = list_resp.json().await.map_err(|e| e.to_string())?;
    let ids: Vec<String> = list_json
        .get("messages")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    if ids.is_empty() {
        return Ok(Vec::new());
    }

    let fetched = join_all(ids.iter().map(|id| {
        let client = client.clone();
        let token = token.clone();
        let id = id.clone();
        async move {
            let url = format!(
                "https://gmail.googleapis.com/gmail/v1/users/me/messages/{}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date",
                id
            );
            let resp = client.get(&url).bearer_auth(&token).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let msg = resp.json::<Value>().await.ok()?;

            let thread_id = msg
                .get("threadId")
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let snippet = msg
                .get("snippet")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .replace("&#39;", "'")
                .replace("&quot;", "\"")
                .replace("&amp;", "&");
            let date_unix = msg
                .get("internalDate")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<i64>().ok())
                .map(|ms| ms / 1000)
                .unwrap_or_else(now_unix_secs);
            let unread = msg
                .get("labelIds")
                .and_then(|v| v.as_array())
                .map(|labels| labels.iter().any(|l| l.as_str() == Some("UNREAD")))
                .unwrap_or(false);

            let mut from = String::from("Unknown");
            let mut subject = String::from("(No subject)");
            if let Some(headers) = msg.pointer("/payload/headers").and_then(|v| v.as_array()) {
                for h in headers {
                    let name = h.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let value = h.get("value").and_then(|v| v.as_str()).unwrap_or("");
                    if name.eq_ignore_ascii_case("From") {
                        from = clean_sender_name(value);
                    } else if name.eq_ignore_ascii_case("Subject") && !value.trim().is_empty() {
                        subject = value.trim().to_string();
                    }
                }
            }

            Some(GmailMessage {
                id,
                thread_id,
                from,
                subject,
                snippet,
                date_unix,
                unread,
            })
        }
    }))
    .await;

    let out: Vec<GmailMessage> = fetched.into_iter().flatten().collect();
    if out.is_empty() {
        return Err("Gmail messages could not be loaded. Try refreshing or reconnecting.".into());
    }

    Ok(out)
}

fn clean_sender_name(raw: &str) -> String {
    if let Some(idx) = raw.find('<') {
        let name = raw[..idx].trim().trim_matches('"').trim();
        if !name.is_empty() {
            return name.to_string();
        }
        return raw[idx + 1..].trim_end_matches('>').to_string();
    }
    raw.trim().to_string()
}

pub async fn fetch_week_calendar_events(
    storage: &SharedStorage,
) -> Result<Vec<CalendarEvent>, String> {
    let token = get_valid_access_token(storage).await?;
    let client = reqwest::Client::new();

    let now_local = chrono::Local::now();
    let start_of_today = now_local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|dt| dt.and_local_timezone(chrono::Local).single())
        .unwrap_or(now_local);
    let end_of_week = start_of_today + chrono::Duration::days(7);

    let url = format!(
        "https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin={}&timeMax={}&singleEvents=true&orderBy=startTime&maxResults=50",
        url_encode(&start_of_today.to_rfc3339()),
        url_encode(&end_of_week.to_rfc3339()),
    );

    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Calendar API error: {}", body));
    }

    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let items = val
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut events = Vec::new();
    for item in items {
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let summary = item
            .get("summary")
            .and_then(|v| v.as_str())
            .unwrap_or("(No title)")
            .to_string();

        let start_dt = item.pointer("/start/dateTime").and_then(|v| v.as_str());
        let start_date = item.pointer("/start/date").and_then(|v| v.as_str());
        let end_dt = item.pointer("/end/dateTime").and_then(|v| v.as_str());
        let end_date = item.pointer("/end/date").and_then(|v| v.as_str());

        let (start_iso, end_iso, all_day, day_key) = if let Some(sdt) = start_dt {
            let local_day = chrono::DateTime::parse_from_rfc3339(sdt)
                .map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
                .unwrap_or_else(|_| sdt.chars().take(10).collect());
            (
                sdt.to_string(),
                end_dt.unwrap_or(sdt).to_string(),
                false,
                local_day,
            )
        } else if let Some(sd) = start_date {
            (
                sd.to_string(),
                end_date.unwrap_or(sd).to_string(),
                true,
                sd.to_string(),
            )
        } else {
            continue;
        };

        let location = item
            .get("location")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let html_link = item
            .get("htmlLink")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let meet_link = item
            .get("hangoutLink")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        events.push(CalendarEvent {
            id,
            summary,
            start_iso,
            end_iso,
            day_key,
            all_day,
            location,
            html_link,
            meet_link,
        });
    }

    Ok(events)
}
