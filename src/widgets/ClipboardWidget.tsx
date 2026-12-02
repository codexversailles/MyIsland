import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

const GLIDE = "cubic-bezier(0.2, 0, 0.1, 1)";
const SOFT = "cubic-bezier(0.16, 1, 0.3, 1)";

function parseLink(raw: string): { host: string; path: string } {
  try {
    const u = new URL(raw.trim());
    const path = `${u.pathname}${u.search}`.replace(/\/$/, "");
    return { host: u.hostname.replace(/^www\./, ""), path: path || "/" };
  } catch {
    return { host: raw.trim(), path: "" };
  }
}

function fileCount(clip: ClipRecord): number {
  const n = clip.content.split(/\r?\n/).filter((l) => l.trim()).length;
  return Math.max(1, n);
}

// Tile size is derived from the clip's content/kind only, never its position, so deleting
// a clip never resizes the remaining tiles. They only glide to their new cells.
function tileSpan(clip: ClipRecord): string {
  if (clip.kind === "image" && clip.previewDataUrl) {
    return clip.aspectRatio > 1.25 ? "is-wide" : "is-tall";
  }
  if (clip.kind === "files") return "is-unit";
  if (clip.kind === "link") return "is-wide";
  const text = (clip.subtitle || clip.content).trim();
  return text.length > 36 ? "is-wide" : "is-unit";
}

export function ClipboardWidget() {
  const [clips, setClips] = useState<ClipRecord[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef(new Map<string, HTMLDivElement>());
  const prevRects = useRef(new Map<string, { x: number; y: number }>());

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

  // FLIP: tiles glide from their previous cell to the new one; new tiles mist in.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) {
      prevRects.current.clear();
      return;
    }
    const origin = grid.getBoundingClientRect();
    const hadPrevious = prevRects.current.size > 0;
    const next = new Map<string, { x: number; y: number }>();

    nodeRefs.current.forEach((el, id) => {
      const r = el.getBoundingClientRect();
      const pos = { x: r.left - origin.left, y: r.top - origin.top };
      next.set(id, pos);
      const prev = prevRects.current.get(id);
      if (prev) {
        const dx = prev.x - pos.x;
        const dy = prev.y - pos.y;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          el.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
            { duration: 360, easing: GLIDE }
          );
        }
      } else if (hadPrevious) {
        el.animate(
          [
            { opacity: 0, transform: "scale(0.92)", filter: "blur(6px)" },
            { opacity: 1, transform: "scale(1)", filter: "blur(0px)" },
          ],
          { duration: 300, easing: SOFT }
        );
      }
    });
    prevRects.current = next;
  }, [clips]);

  const handlePaste = (clip: ClipRecord) => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    invoke("paste_clip_item", {
      id: clip.id,
      kind: clip.kind,
      content: clip.content,
    })
      .then(() => {
        setCopiedId(clip.id);
        window.setTimeout(() => {
          setCopiedId((curr) => (curr === clip.id ? null : curr));
        }, 950);
      })
      .catch(() => {});
  };

  const handleDelete = (clip: ClipRecord) => {
    const el = nodeRefs.current.get(clip.id);
    const remove = () =>
      invoke("delete_clip_item", { id: clip.id })
        .then(() => loadClips(search))
        .catch(() => {});
    if (!el) {
      remove();
      return;
    }
    el.style.pointerEvents = "none";
    el.animate(
      [
        { opacity: 1, transform: "scale(1)", filter: "blur(0px)" },
        { opacity: 0, transform: "scale(0.9)", filter: "blur(5px)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
    ).finished.then(remove, remove);
  };

  const renderActions = (clip: ClipRecord) => (
    <div className="abg-actions" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`abg-action ${clip.pinned ? "is-on" : ""}`.trim()}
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
        className="abg-action"
        aria-label="Delete copy"
        onClick={() => handleDelete(clip)}
      >
        <Trash size={10} weight="bold" />
      </button>
    </div>
  );

  const renderTile = (clip: ClipRecord) => {
    const age = formatRelativeAge(clip.createdAt);

    if (clip.kind === "image" && clip.previewDataUrl) {
      return (
        <>
          <img src={clip.previewDataUrl} alt="Clipboard image" className="abg-photo" />
          <div className="abg-photo-shade" />
          <div className="abg-top">
            <span className="abg-pill is-purple">
              <Image size={9} weight="bold" />
              Image
            </span>
            {renderActions(clip)}
          </div>
          <div className="abg-foot">
            <span className="abg-label clip">{clip.subtitle || "Snapshot"}</span>
            <span className="abg-age tabular">{age}</span>
          </div>
        </>
      );
    }

    if (clip.kind === "files") {
      const count = fileCount(clip);
      return (
        <>
          <div className="abg-top">
            <Files size={11} weight="bold" className="abg-glyph is-amber" />
            {renderActions(clip)}
          </div>
          <div className="abg-num tabular">{count}</div>
          <div className="abg-label">{count === 1 ? "file" : "files"}</div>
        </>
      );
    }

    if (clip.kind === "link") {
      const { host, path } = parseLink(clip.content);
      return (
        <>
          <div className="abg-top">
            <span className="abg-pill is-blue">
              <LinkSimple size={9} weight="bold" />
              Link
            </span>
            {renderActions(clip)}
          </div>
          <div className="abg-host clip">{host}</div>
          <div className="abg-foot">
            <span className="abg-label clip">{clip.subtitle || path}</span>
            <span className="abg-age tabular">{age}</span>
          </div>
        </>
      );
    }

    const text = (clip.subtitle || clip.content).trim();
    const isShort = text.length <= 16 && !text.includes("\n");
    return (
      <>
        <div className="abg-top">
          <span className="abg-pill">
            <FileText size={9} weight="bold" />
            Text
          </span>
          {renderActions(clip)}
        </div>
        {isShort ? (
          <div className="abg-short">{text}</div>
        ) : (
          <div className="abg-body">{text}</div>
        )}
        <div className="abg-foot">
          <span />
          <span className="abg-age tabular">{age}</span>
        </div>
      </>
    );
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
          <div className="abg-grid" ref={gridRef}>
            {clips.map((clip) => {
              const span = tileSpan(clip);
              const tint =
                clip.kind === "link"
                  ? "tint-blue"
                  : clip.kind === "files"
                  ? "tint-amber"
                  : clip.kind === "image"
                  ? "tint-purple"
                  : "tint-neutral";
              return (
                <div
                  key={clip.id}
                  ref={(el) => {
                    if (el) nodeRefs.current.set(clip.id, el);
                    else nodeRefs.current.delete(clip.id);
                  }}
                  role="button"
                  tabIndex={0}
                  className={`abg-card ${span} ${tint} ${clip.pinned ? "is-pinned" : ""}`.trim()}
                  title={clip.kind === "files" ? clip.content : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handlePaste(clip)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handlePaste(clip);
                    }
                  }}
                >
                  {renderTile(clip)}
                  {copiedId === clip.id && (
                    <div className="abg-copied">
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
