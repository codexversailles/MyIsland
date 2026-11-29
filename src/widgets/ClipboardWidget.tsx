import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Broom,
  Check,
  FileText,
  Files,
  Image,
  LinkSimple,
  Pause,
  Play,
  PushPin,
  Trash,
} from "@phosphor-icons/react";
import { formatRelativeAge } from "./NotesWidget";
import "../styles/clipboard-bento.css";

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
    <div className="tool-view bento-view" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header">
        <input
          id="clipboard-search-input"
          type="search"
          className="tool-search"
          placeholder="Search clips..."
          aria-label="Search clipboard"
          value={search}
          onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
          onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="tool-actions">
          <button
            type="button"
            className={`island-button ${paused ? "pill-active" : "faint"}`.trim()}
            style={{ width: 24, height: 24 }}
            aria-label={paused ? "Resume history" : "Pause history"}
            title={paused ? "Resume history" : "Pause history"}
            onClick={() => {
              invoke<boolean>("set_clipboard_paused", { paused: !paused })
                .then(setPaused)
                .catch(() => {});
            }}
          >
            {paused ? <Play size={12} weight="fill" /> : <Pause size={12} weight="fill" />}
          </button>

          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Clear history, keeping pins"
            title="Clear history, keeping pins"
            onClick={() => {
              invoke("clear_clipboard_history").then(() => loadClips(search));
            }}
          >
            <Broom size={13} weight="bold" />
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
          <div className="state-banner">
            <span>
              {paused ? "Clipboard capture paused" : "Copy text, links, images, or files to see them here"}
            </span>
          </div>
        ) : (
          <div className="bento-clips">
            {clips.map((clip) => {
              const isCopied = copiedId === clip.id;
              return (
                <div
                  key={clip.id}
                  role="button"
                  tabIndex={0}
                  className={`bento-cell ${clip.pinned ? "is-pinned" : ""}`.trim()}
                  onClick={() => handleRecopy(clip)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleRecopy(clip);
                    }
                  }}
                >
                  <div className="bento-cell-top">
                    <span className={`bento-tag is-${clip.kind}`}>
                      {clip.kind === "link" ? (
                        <LinkSimple size={10} weight="bold" />
                      ) : clip.kind === "files" ? (
                        <Files size={10} weight="bold" />
                      ) : clip.kind === "image" ? (
                        <Image size={10} weight="bold" />
                      ) : (
                        <FileText size={10} weight="bold" />
                      )}
                      <span>
                        {clip.kind === "link"
                          ? "Link"
                          : clip.kind === "files"
                          ? "Files"
                          : clip.kind === "image"
                          ? "Img"
                          : "Text"}
                      </span>
                    </span>

                    <div className="bento-cell-actions" onClick={(e) => e.stopPropagation()}>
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
                        <PushPin
                          size={10}
                          weight={clip.pinned ? "fill" : "bold"}
                          color={clip.pinned ? "var(--island-accent)" : undefined}
                        />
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
                  </div>

                  {clip.kind === "image" && clip.previewDataUrl ? (
                    <img src={clip.previewDataUrl} alt="Clipboard preview" className="bento-img" />
                  ) : (
                    <div className="bento-body">
                      {clip.kind === "files" ? clip.subtitle : clip.subtitle || clip.content}
                    </div>
                  )}

                  <div className="bento-foot">
                    <span className="t-time tabular">{formatRelativeAge(clip.createdAt)}</span>
                  </div>

                  {isCopied && (
                    <div className="bento-copied">
                      <Check size={12} weight="bold" />
                      <span>Copied</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
