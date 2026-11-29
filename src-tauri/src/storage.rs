use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteLine {
    pub id: String,
    pub text: String,
    pub is_check: bool,
    pub checked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRecord {
    pub id: String,
    pub title: String,
    pub lines: Vec<NoteLine>,
    pub pinned: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipRecord {
    pub id: String,
    pub kind: String, // "text" | "link" | "image" | "files"
    pub content: String,
    pub subtitle: String,
    pub preview_data_url: Option<String>,
    pub aspect_ratio: f64,
    pub pinned: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRecord {
    pub id: String,
    pub notif_id: u32,
    pub app_id: String,
    pub app_name: String,
    pub app_icon: Option<String>,
    pub title: String,
    pub body: String,
    pub unread: bool,
    pub created_at: i64,
}

pub struct AppStorage {
    pub conn: Mutex<Connection>,
    pub clips_dir: PathBuf,
}

pub type SharedStorage = Arc<AppStorage>;

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl AppStorage {
    pub fn init() -> Result<SharedStorage, String> {
        let base_dir = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("NavisleIsland");
        let clips_dir = base_dir.join("clips");
        std::fs::create_dir_all(&clips_dir).map_err(|e| e.to_string())?;

        let db_path = base_dir.join("island.db");
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                lines_json TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS clips (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                content TEXT NOT NULL,
                subtitle TEXT NOT NULL DEFAULT '',
                preview_data_url TEXT,
                aspect_ratio REAL NOT NULL DEFAULT 1.5,
                hash TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS inbox_items (
                id TEXT PRIMARY KEY,
                notif_id INTEGER NOT NULL DEFAULT 0,
                app_id TEXT NOT NULL,
                app_name TEXT NOT NULL,
                app_icon TEXT,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                unread INTEGER NOT NULL DEFAULT 1,
                dismissed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS kv_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        let storage = Arc::new(Self {
            conn: Mutex::new(conn),
            clips_dir,
        });
        Ok(storage)
    }

    pub fn list_notes(&self, query: &str) -> Result<Vec<NoteRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, lines_json, pinned, updated_at
                 FROM notes
                 WHERE deleted_at IS NULL
                 ORDER BY pinned DESC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let q = query.trim().to_lowercase();
        let rows = stmt
            .query_map([], |row| {
                let lines_str: String = row.get(2)?;
                let lines: Vec<NoteLine> = serde_json::from_str(&lines_str).unwrap_or_default();
                Ok(NoteRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    lines,
                    pinned: row.get::<_, i64>(3)? != 0,
                    updated_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows.flatten() {
            if q.is_empty()
                || r.title.to_lowercase().contains(&q)
                || r.lines.iter().any(|l| l.text.to_lowercase().contains(&q))
            {
                out.push(r);
            }
        }
        Ok(out)
    }

    pub fn upsert_note(&self, mut note: NoteRecord) -> Result<NoteRecord, String> {
        if note.updated_at == 0 {
            note.updated_at = now_unix_secs();
        }
        let lines_json = serde_json::to_string(&note.lines).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO notes (id, title, lines_json, pinned, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               lines_json = excluded.lines_json,
               pinned = excluded.pinned,
               updated_at = excluded.updated_at,
               deleted_at = NULL",
            params![
                note.id,
                note.title,
                lines_json,
                if note.pinned { 1 } else { 0 },
                note.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(note)
    }

    pub fn soft_delete_note(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE notes SET deleted_at = ?2 WHERE id = ?1",
            params![id, now_unix_secs()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn restore_note(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE notes SET deleted_at = NULL WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_clips(&self, query: &str) -> Result<Vec<ClipRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, content, subtitle, preview_data_url, aspect_ratio, pinned, created_at
                 FROM clips
                 ORDER BY pinned DESC, created_at DESC
                 LIMIT 90",
            )
            .map_err(|e| e.to_string())?;

        let q = query.trim().to_lowercase();
        let rows = stmt
            .query_map([], |row| {
                Ok(ClipRecord {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    content: row.get(2)?,
                    subtitle: row.get(3)?,
                    preview_data_url: row.get(4)?,
                    aspect_ratio: row.get(5)?,
                    pinned: row.get::<_, i64>(6)? != 0,
                    created_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows.flatten() {
            if q.is_empty()
                || r.content.to_lowercase().contains(&q)
                || r.subtitle.to_lowercase().contains(&q)
            {
                out.push(r);
            }
        }
        Ok(out)
    }

    pub fn insert_or_bump_clip(&self, clip: &ClipRecord, hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM clips WHERE hash = ?1 LIMIT 1",
                params![hash],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(eid) = existing_id {
            conn.execute(
                "UPDATE clips SET created_at = ?2 WHERE id = ?1",
                params![eid, clip.created_at],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO clips (id, kind, content, subtitle, preview_data_url, aspect_ratio, hash, pinned, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    clip.id,
                    clip.kind,
                    clip.content,
                    clip.subtitle,
                    clip.preview_data_url,
                    clip.aspect_ratio,
                    hash,
                    if clip.pinned { 1 } else { 0 },
                    clip.created_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_clip_pinned(&self, id: &str, pinned: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE clips SET pinned = ?2 WHERE id = ?1",
            params![id, if pinned { 1 } else { 0 }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_clip(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM clips WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_unpinned_clips(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM clips WHERE pinned = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_inbox(&self) -> Result<Vec<InboxRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, notif_id, app_id, app_name, app_icon, title, body, unread, created_at
                 FROM inbox_items
                 WHERE dismissed = 0
                 ORDER BY created_at DESC
                 LIMIT 80",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(InboxRecord {
                    id: row.get(0)?,
                    notif_id: row.get(1)?,
                    app_id: row.get(2)?,
                    app_name: row.get(3)?,
                    app_icon: row.get(4)?,
                    title: row.get(5)?,
                    body: row.get(6)?,
                    unread: row.get::<_, i64>(7)? != 0,
                    created_at: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        Ok(rows.flatten().collect())
    }

    pub fn upsert_inbox_item(&self, item: &InboxRecord) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM inbox_items WHERE id = ?1",
                params![item.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if exists.is_some() {
            // Backfill app_icon if an earlier sync stored NULL
            if let Some(ref icon) = item.app_icon {
                let _ = conn.execute(
                    "UPDATE inbox_items SET app_icon = ?2 WHERE id = ?1 AND (app_icon IS NULL OR app_icon = '')",
                    params![item.id, icon],
                );
            }
            return Ok(false);
        }

        conn.execute(
            "INSERT INTO inbox_items (id, notif_id, app_id, app_name, app_icon, title, body, unread, dismissed, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
            params![
                item.id,
                item.notif_id,
                item.app_id,
                item.app_name,
                item.app_icon,
                item.title,
                item.body,
                if item.unread { 1 } else { 0 },
                item.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn mark_all_inbox_read(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE inbox_items SET unread = 0 WHERE unread = 1", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn dismiss_inbox_item(&self, id: &str) -> Result<Option<u32>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let notif_id: Option<u32> = conn
            .query_row(
                "SELECT notif_id FROM inbox_items WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE inbox_items SET dismissed = 1, unread = 0 WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(notif_id)
    }

    pub fn clear_inbox(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE inbox_items SET dismissed = 1, unread = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_setting<T: for<'de> Deserialize<'de>>(&self, key: &str) -> Result<Option<T>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM kv_settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match raw {
            Some(s) => serde_json::from_str(&s).map(Some).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    pub fn set_setting<T: Serialize>(&self, key: &str, value: &T) -> Result<(), String> {
        let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO kv_settings (key, value_json) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
