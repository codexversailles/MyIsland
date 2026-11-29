use crate::audio::extract_exe_icon_data_url;
use crate::storage::{now_unix_secs, InboxRecord, SharedStorage};
use base64::Engine;
use rusqlite::{Connection, OpenFlags};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::core::w;
use windows::Foundation::Size;
use windows::Storage::Streams::DataReader;
use windows::UI::Notifications::Management::{
    UserNotificationListener, UserNotificationListenerAccessStatus,
};
use windows::UI::Notifications::{KnownNotificationBindings, NotificationKinds};
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

pub fn init_aumid() {
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(w!("com.navisle.island"));
    }
}

pub fn spawn_inbox_listener(app: AppHandle, storage: SharedStorage) {
    tauri::async_runtime::spawn(async move {
        let mut first_pass = true;

        loop {
            let new_items = tokio::task::spawn_blocking({
                let store = storage.clone();
                let initial = first_pass;
                move || poll_system_notifications(&store, initial)
            })
            .await
            .unwrap_or_default();

            if !new_items.is_empty() {
                let _ = app.emit("island://inbox-updated", &new_items);
                if !first_pass {
                    if let Some(latest) = new_items.first() {
                        let _ = app.emit("island://toast", latest);
                    }
                }
            }

            first_pass = false;
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
    });
}

fn poll_system_notifications(storage: &SharedStorage, initial_sync: bool) -> Vec<InboxRecord> {
    let mut newly_added = Vec::new();

    // 1. Try WinRT UserNotificationListener
    if let Some(winrt_items) = try_poll_winrt_notifications() {
        for mut item in winrt_items {
            if initial_sync {
                item.unread = false;
            }
            if storage.upsert_inbox_item(&item).unwrap_or(false) {
                newly_added.push(item);
            }
        }
        return newly_added;
    }

    // 2. Fallback for unpackaged desktop builds: read Windows Action Center SQLite DB (wpndatabase.db)
    if let Some(db_items) = try_poll_wpn_database() {
        for mut item in db_items {
            if initial_sync {
                item.unread = false;
            }
            if storage.upsert_inbox_item(&item).unwrap_or(false) {
                newly_added.push(item);
            }
        }
    }

    newly_added
}

fn try_poll_winrt_notifications() -> Option<Vec<InboxRecord>> {
    let listener = UserNotificationListener::Current().ok()?;
    let status = listener.RequestAccessAsync().ok()?.get().ok()?;
    if status != UserNotificationListenerAccessStatus::Allowed {
        return None;
    }

    let list = listener
        .GetNotificationsAsync(NotificationKinds::Toast)
        .ok()?
        .get()
        .ok()?;
    let count = list.Size().ok()?;
    let mut out = Vec::new();

    for i in 0..count {
        let Ok(un) = list.GetAt(i) else { continue };
        let notif_id = un.Id().unwrap_or(0);
        let app_info = un.AppInfo().ok();
        let app_id = app_info
            .as_ref()
            .and_then(|a| a.AppUserModelId().ok())
            .map(|s| s.to_string())
            .unwrap_or_else(|| "windows.system".into());
        let app_name = app_info
            .as_ref()
            .and_then(|a| a.DisplayInfo().ok())
            .and_then(|d| d.DisplayName().ok())
            .map(|s| s.to_string())
            .unwrap_or_else(|| prettify_aumid(&app_id));

        let Ok(notif) = un.Notification() else { continue };
        let Ok(visual) = notif.Visual() else { continue };
        let Ok(binding_name) = KnownNotificationBindings::ToastGeneric() else { continue };
        let Ok(binding) = visual.GetBinding(&binding_name) else { continue };
        let Ok(texts) = binding.GetTextElements() else { continue };

        let text_count = texts.Size().unwrap_or(0);
        if text_count == 0 {
            continue;
        }
        let title = texts
            .GetAt(0)
            .ok()
            .and_then(|t| t.Text().ok())
            .map(|s| s.to_string())
            .unwrap_or_default();
        let mut body_parts = Vec::new();
        for ti in 1..text_count {
            if let Ok(el) = texts.GetAt(ti) {
                if let Ok(txt) = el.Text() {
                    let s = txt.to_string();
                    if !s.trim().is_empty() {
                        body_parts.push(s);
                    }
                }
            }
        }
        if title.trim().is_empty() && body_parts.is_empty() {
            continue;
        }

        let created_at = un
            .CreationTime()
            .ok()
            .map(|dt| {
                let unix_diff_100ns: i64 = 116_444_736_000_000_000;
                ((dt.UniversalTime - unix_diff_100ns) / 10_000_000).max(0)
            })
            .unwrap_or_else(now_unix_secs);

        let app_icon = app_info
            .as_ref()
            .and_then(|a| a.DisplayInfo().ok())
            .and_then(|d| {
                d.GetLogo(Size {
                    Width: 32.0,
                    Height: 32.0,
                })
                .ok()
            })
            .and_then(|stream_ref| {
                let stream = stream_ref.OpenReadAsync().ok()?.get().ok()?;
                let size = stream.Size().ok()? as u32;
                if size == 0 || size > 512 * 1024 {
                    return None;
                }
                let input = stream.GetInputStreamAt(0).ok()?;
                let reader = DataReader::CreateDataReader(&input).ok()?;
                reader.LoadAsync(size).ok()?.get().ok()?;
                let mut bytes = vec![0u8; size as usize];
                reader.ReadBytes(&mut bytes).ok()?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                Some(format!("data:image/png;base64,{}", b64))
            })
            .or_else(|| resolve_known_app_icon(&app_id));

        out.push(InboxRecord {
            id: format!("winrt-{}", notif_id),
            notif_id,
            app_id,
            app_name,
            app_icon,
            title: if title.is_empty() {
                "Notification".into()
            } else {
                title
            },
            body: body_parts.join(" · "),
            unread: true,
            created_at,
        });
    }

    Some(out)
}

fn try_poll_wpn_database() -> Option<Vec<InboxRecord>> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    let db_path = PathBuf::from(local)
        .join("Microsoft")
        .join("Windows")
        .join("Notifications")
        .join("wpndatabase.db");
    if !db_path.exists() {
        return None;
    }

    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(120));

    let mut stmt = conn
        .prepare(
            "SELECT n.Id, nh.PrimaryId, CAST(n.Payload AS TEXT), n.ArrivalTime,
                    (SELECT ha.AssetValue FROM HandlerAssets ha
                     WHERE ha.HandlerId = nh.RecordId
                       AND ha.AssetKey IN ('Square44x44Logo', 'Square150x150Logo', 'Logo', 'IconUri', 'SmallLogo')
                     LIMIT 1)
             FROM Notification n
             JOIN NotificationHandler nh ON n.HandlerId = nh.RecordId
             WHERE n.Type = 'toast'
             ORDER BY n.ArrivalTime DESC
             LIMIT 35",
        )
        .ok()?;

    let rows = stmt
        .query_map([], |row| {
            let id: i64 = row.get(0)?;
            let aumid: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            let payload: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
            let arrival_filetime: i64 = row.get::<_, Option<i64>>(3)?.unwrap_or(0);
            let logo_asset: Option<String> = row.get(4)?;
            Ok((id, aumid, payload, arrival_filetime, logo_asset))
        })
        .ok()?;

    let mut out = Vec::new();
    for r in rows.flatten() {
        let (id, aumid, xml, arrival, logo_asset) = r;
        let texts = extract_xml_text_tags(&xml);
        if texts.is_empty() {
            continue;
        }
        let title = texts[0].clone();
        let body = if texts.len() > 1 {
            texts[1..].join(" · ")
        } else {
            String::new()
        };
        let unix_secs = if arrival > 116_444_736_000_000_000 {
            (arrival - 116_444_736_000_000_000) / 10_000_000
        } else {
            now_unix_secs()
        };

        let app_icon = logo_asset
            .as_deref()
            .and_then(load_image_file_as_data_url)
            .or_else(|| resolve_known_app_icon(&aumid));
        out.push(InboxRecord {
            id: format!("wpn-{}", id),
            notif_id: id as u32,
            app_name: prettify_aumid(&aumid),
            app_id: aumid,
            app_icon,
            title,
            body,
            unread: true,
            created_at: unix_secs,
        });
    }

    Some(out)
}

fn load_image_file_as_data_url(raw_path: &str) -> Option<String> {
    let cleaned = raw_path
        .trim()
        .trim_start_matches("file:///")
        .replace('/', "\\");
    let p = PathBuf::from(&cleaned);
    let actual = if p.exists() {
        p
    } else {
        // Windows Store logos often use scale-100 / scale-200 / targetsize-48 variants
        let parent = p.parent()?;
        let stem = p.file_stem()?.to_str()?;
        let ext = p.extension()?.to_str()?;
        std::fs::read_dir(parent).ok()?.flatten().find_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(stem) && name.ends_with(ext) {
                Some(entry.path())
            } else {
                None
            }
        })?
    };

    let bytes = std::fs::read(&actual).ok()?;
    if bytes.is_empty() || bytes.len() > 512 * 1024 {
        return None;
    }
    let mime = match actual.extension().and_then(|s| s.to_str()).unwrap_or("png").to_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        _ => "image/png",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{};base64,{}", mime, b64))
}

fn resolve_known_app_icon(aumid: &str) -> Option<String> {
    let lower = aumid.to_lowercase();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());

    let candidates: Vec<String> = if lower.contains("chrome") {
        vec![
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", pf),
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", pf86),
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", local),
        ]
    } else if lower.contains("msedge") || lower.contains("edge") {
        vec![format!("{}\\Microsoft\\Edge\\Application\\msedge.exe", pf86)]
    } else if lower.contains("brave") {
        vec![format!("{}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe", pf)]
    } else if lower.contains("discord") {
        vec![format!("{}\\Discord\\Update.exe", local)]
    } else if lower.contains("spotify") {
        vec![format!("{}\\Spotify\\Spotify.exe", std::env::var("APPDATA").unwrap_or_default())]
    } else if lower.contains("code") {
        vec![format!("{}\\Programs\\Microsoft VS Code\\Code.exe", local)]
    } else if lower.contains("opera") {
        vec![
            format!("{}\\Programs\\Opera GX\\opera.exe", local),
            format!("{}\\Programs\\Opera\\opera.exe", local),
        ]
    } else if lower.contains("cursor") {
        vec![format!("{}\\Programs\\cursor\\Cursor.exe", local)]
    } else if lower.contains("steam") {
        vec![format!("{}\\Steam\\steam.exe", pf86)]
    } else if lower.contains("antigravity") {
        vec![format!("{}\\Programs\\antigravity\\Antigravity.exe", local)]
    } else {
        return None;
    };

    for path in candidates {
        if std::path::Path::new(&path).exists() {
            if let Some(url) = extract_exe_icon_data_url(&path) {
                return Some(url);
            }
        }
    }
    None
}

fn extract_xml_text_tags(xml: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut rest = xml;
    while let Some(open_idx) = rest.find("<text") {
        let after_open = &rest[open_idx..];
        let Some(gt_idx) = after_open.find('>') else { break };
        let content_start = &after_open[gt_idx + 1..];
        let Some(close_idx) = content_start.find("</text>") else { break };
        let inner = decode_xml_entities(content_start[..close_idx].trim());
        if !inner.is_empty() {
            results.push(inner);
        }
        rest = &content_start[close_idx + 7..];
    }
    results
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn prettify_aumid(aumid: &str) -> String {
    let lower = aumid.to_lowercase();
    if lower.contains("chrome") {
        "Google Chrome".into()
    } else if lower.contains("msedge") || lower.contains("edge") {
        "Microsoft Edge".into()
    } else if lower.contains("outlook") {
        "Outlook".into()
    } else if lower.contains("teams") {
        "Microsoft Teams".into()
    } else if lower.contains("yourphone") || lower.contains("phonelink") {
        "Phone Link".into()
    } else if lower.contains("discord") {
        "Discord".into()
    } else if lower.contains("slack") {
        "Slack".into()
    } else {
        aumid
            .split(['.', '!', '\\'])
            .filter(|seg| !seg.is_empty() && seg.len() > 2)
            .last()
            .unwrap_or("System")
            .to_string()
    }
}

pub fn remove_winrt_notification(notif_id: u32) {
    if notif_id == 0 {
        return;
    }
    if let Ok(listener) = UserNotificationListener::Current() {
        let _ = listener.RemoveNotification(notif_id);
    }
}

pub fn clear_winrt_notifications() {
    if let Ok(listener) = UserNotificationListener::Current() {
        let _ = listener.ClearNotifications();
    }
}
