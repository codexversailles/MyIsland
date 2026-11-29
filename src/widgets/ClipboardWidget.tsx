import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Broom,
  FileText,
  Files,
  LinkSimple,
  Pause,
  Play,
  PushPin,
  Trash,
} from "@phosphor-icons/react";
import { formatRelativeAge } from "./NotesWidget";

export interface ClipRecord {
  id: string;
  kind: "text" | "link" | "image" | "files";
  content: string;
  subtitle: string;
  previewDataUrl: string | null;
  aspectRatio: number;
  pinned: boolean;
  createdAt: number;
}

export function ClipboardWidget() {
  const [clips, setClips] = useState<ClipRecord[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadClips = (q = search) => {
    invoke<ClipRecord[]>("list_clips", { query: q })
      .then((rows) => {
        setClips(rows);
        setLoading(false);
        setErrorMsg(null);
      })
      .catch((err) => {
        setLoading(false);
        setErrorMsg(String(err));
      });
  };

  useEffect(() => {
    loadClips("");
    invoke<boolean>("get_clipboard_paused")
      .then(setPaused)
      .catch(() => {});

    const unlistenPromise = listen("island://clipboard", () => {
      loadClips(search);
    });
    return () => {
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    loadClips(search);
  }, [search]);

  const handleRecopy = (clip: ClipRecord) => {
    invoke("copy_text_to_clipboard", { text: clip.content })
      .then(() => {
        setCopiedId(clip.id);
        window.setTimeout(() => {
          setCopiedId((curr) => (curr === clip.id ? null : curr));
        }, 1100);
      })
      .catch(() => {});
  };

  return (
    <div className="tool-view" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header">
        <label htmlFor="clipboard-search-input" className="field-label">
          Clips
        </label>
        <input
          id="clipboard-search-input"
          type="search"
          className="tool-search"
          placeholder="Search"
          value={search}
          onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
          onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="tool-actions">
          <button
            type="button"
            className={`island-button ${paused ? "pill-active" : "faint"}`.trim()}
            style={{ width: 26, height: 26 }}
            aria-label={paused ? "Resume history" : "Pause history"}
            title={paused ? "Resume history" : "Pause history"}
            onClick={() => {
              invoke<boolean>("set_clipboard_paused", { paused: !paused })
                .then(setPaused)
                .catch(() => {});
            }}
          >
            {paused ? <Play size={13} weight="fill" /> : <Pause size={13} weight="fill" />}
          </button>

          <button
            type="button"
            className="island-button faint"
            style={{ width: 26, height: 26 }}
            aria-label="Clear history, keeping pins"
            title="Clear history, keeping pins"
            onClick={() => {
              invoke("clear_clipboard_history").then(() => loadClips(search));
            }}
          >
            <Broom size={14} weight="bold" />
          </button>
        </div>
      </div>

      <div className="tool-scroll">
        {loading ? (
          <div className="state-banner">Loading clipboard…</div>
        ) : errorMsg ? (
          <div className="state-banner">
            <span>Could not read clipboard history.</span>
            <button
              type="button"
              className="noise-chip"
              onClick={() => {
                setLoading(true);
                loadClips(search);
              }}
            >
              Retry
            </button>
          </div>
        ) : clips.length === 0 ? (
          <div
            style={{
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--island-muted)",
              fontSize: 12,
            }}
          >
            {paused ? "Clipboard capture paused" : "Copy text, links, images, or files to see them here"}
          </div>
        ) : (
          <div className="clip-gallery">
            {clips.map((clip) => (
              <div
                key={clip.id}
                role="button"
                tabIndex={0}
                className="clip-tile"
                onClick={() => handleRecopy(clip)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleRecopy(clip);
                  }
                }}
              >
                <div className="clip-corner" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`island-button ${clip.pinned ? "" : "faint"}`.trim()}
                    style={{ width: 18, height: 18 }}
                    aria-label={clip.pinned ? "Unpin copy" : "Pin copy"}
                    onClick={() => {
                      invoke("toggle_clip_pin", { id: clip.id, pinned: !clip.pinned }).then(() =>
                        loadClips(search)
                      );
                    }}
                  >
                    <PushPin size={10} weight={clip.pinned ? "fill" : "bold"} />
                  </button>
                  <button
                    type="button"
                    className="island-button faint"
                    style={{ width: 18, height: 18 }}
                    aria-label="Delete copy"
                    onClick={() => {
                      invoke("delete_clip_item", { id: clip.id }).then(() => loadClips(search));
                    }}
                  >
                    <Trash size={10} weight="bold" />
                  </button>
                </div>

                {clip.kind === "image" && clip.previewDataUrl ? (
                  <img src={clip.previewDataUrl} alt="Clipboard preview" className="clip-picture" />
                ) : (
                  <div style={{ width: "100%", paddingRight: 30 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                        color: "var(--island-muted)",
                        marginBottom: 3,
                      }}
                    >
                      {clip.kind === "link" ? (
                        <LinkSimple size={11} weight="bold" />
                      ) : clip.kind === "files" ? (
                        <Files size={11} weight="bold" />
                      ) : (
                        <FileText size={11} weight="bold" />
                      )}
                      <span style={{ fontSize: 10, fontWeight: 600 }}>
                        {clip.kind === "link"
                          ? "Link"
                          : clip.kind === "files"
                          ? "Files"
                          : "Text"}
                      </span>
                    </div>

                    <div
                      className="t-body"
                      style={{
                        color: "var(--island-text)",
                        fontSize: 11,
                        display: "-webkit-box",
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        wordBreak: "break-word",
                      }}
                    >
                      {clip.kind === "files" ? clip.subtitle : clip.subtitle || clip.content}
                    </div>
                  </div>
                )}

                <span className="t-time">{formatRelativeAge(clip.createdAt)}</span>

                {copiedId === clip.id && <div className="clip-copied">Copied</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
