import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  CheckSquare,
  Copy,
  ListBullets,
  ListChecks,
  ListNumbers,
  Plus,
  PushPin,
  Square,
  TextB,
  TextHOne,
  TextItalic,
  TextStrikethrough,
  TextUnderline,
  Trash,
} from "@phosphor-icons/react";

export interface NoteLine {
  id: string;
  text: string;
  isCheck: boolean;
  checked: boolean;
}

export interface NoteRecord {
  id: string;
  title: string;
  lines: NoteLine[];
  pinned: boolean;
  updatedAt: number;
}

export function formatRelativeAge(unixSecs: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function NotesWidget() {
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeNote, setActiveNote] = useState<NoteRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletedUndoId, setDeletedUndoId] = useState<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const loadNotes = (q = search) => {
    invoke<NoteRecord[]>("list_notes", { query: q })
      .then((rows) => {
        setNotes(rows);
        setLoading(false);
        setErrorMsg(null);
      })
      .catch((err) => {
        setLoading(false);
        setErrorMsg(String(err));
      });
  };

  useEffect(() => {
    loadNotes("");
  }, []);

  useEffect(() => {
    loadNotes(search);
  }, [search]);

  const scheduleSave = (updated: NoteRecord) => {
    setActiveNote(updated);
    setSaving(true);
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      invoke<NoteRecord>("upsert_note", {
        note: { ...updated, updatedAt: Math.floor(Date.now() / 1000) },
      })
        .then((saved) => {
          setSaving(false);
          setNotes((prev) => {
            const rest = prev.filter((n) => n.id !== saved.id);
            return [saved, ...rest].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
          });
        })
        .catch(() => setSaving(false));
    }, 220);
  };

  const createNewNote = () => {
    const fresh: NoteRecord = {
      id: `note-${Date.now()}`,
      title: "Untitled note",
      pinned: false,
      updatedAt: Math.floor(Date.now() / 1000),
      lines: [{ id: `l-${Date.now()}`, text: "", isCheck: false, checked: false }],
    };
    invoke<NoteRecord>("upsert_note", { note: fresh })
      .then((saved) => {
        setActiveNote(saved);
        loadNotes(search);
      })
      .catch(() => {});
  };

  const applyFormatPrefix = (prefix: string) => {
    if (!activeNote) return;
    const updatedLines = activeNote.lines.map((l, idx) =>
      idx === activeNote.lines.length - 1
        ? { ...l, text: l.text.startsWith(prefix) ? l.text : `${prefix}${l.text}` }
        : l
    );
    scheduleSave({ ...activeNote, lines: updatedLines });
  };

  const toggleChecklistMode = () => {
    if (!activeNote) return;
    const anyPlain = activeNote.lines.some((l) => !l.isCheck);
    const updatedLines = activeNote.lines.map((l) => ({ ...l, isCheck: anyPlain }));
    scheduleSave({ ...activeNote, lines: updatedLines });
  };

  const handleDelete = (id: string) => {
    invoke("delete_note", { id }).then(() => {
      setActiveNote(null);
      setDeletedUndoId(id);
      loadNotes(search);
      window.setTimeout(() => {
        setDeletedUndoId((curr) => (curr === id ? null : curr));
      }, 8000);
    });
  };

  const handleUndoDelete = () => {
    if (!deletedUndoId) return;
    const restoreId = deletedUndoId;
    setDeletedUndoId(null);
    invoke("restore_note", { id: restoreId }).then(() => loadNotes(search));
  };

  if (activeNote) {
    const plainBody = activeNote.lines.map((l) => l.text).join("\n");
    const isChecklistDoc = activeNote.lines.some((l) => l.isCheck);

    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div className="tool-actions">
            <span
              className={`note-saved ${saving ? "saving" : ""}`.trim()}
              title={saving ? "Saving" : "Saved"}
            />
            <button
              type="button"
              className="island-button"
              style={{ width: 24, height: 24 }}
              aria-label="Back to notes"
              onClick={() => {
                invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
                setActiveNote(null);
                loadNotes(search);
              }}
            >
              <ArrowLeft size={13} weight="bold" />
            </button>

            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Bold (Ctrl+B)"
              title="Bold"
              onClick={() => applyFormatPrefix("**")}
            >
              <TextB size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Italic (Ctrl+I)"
              title="Italic"
              onClick={() => applyFormatPrefix("*")}
            >
              <TextItalic size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Underline (Ctrl+U)"
              title="Underline"
              onClick={() => applyFormatPrefix("__")}
            >
              <TextUnderline size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Strikethrough"
              title="Strikethrough"
              onClick={() => applyFormatPrefix("~~")}
            >
              <TextStrikethrough size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Heading"
              title="Heading"
              onClick={() => applyFormatPrefix("# ")}
            >
              <TextHOne size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Bulleted list"
              title="Bulleted list"
              onClick={() => applyFormatPrefix("• ")}
            >
              <ListBullets size={12} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 22, height: 22 }}
              aria-label="Numbered list"
              title="Numbered list"
              onClick={() => applyFormatPrefix("1. ")}
            >
              <ListNumbers size={12} weight="bold" />
            </button>
            <button
              type="button"
              className={`island-button ${isChecklistDoc ? "" : "faint"}`.trim()}
              style={{ width: 22, height: 22 }}
              aria-label="Checklist"
              title="Checklist"
              onClick={toggleChecklistMode}
            >
              <ListChecks size={12} weight="bold" />
            </button>
          </div>

          <div className="tool-actions">
            <button
              type="button"
              className={`island-button ${activeNote.pinned ? "" : "faint"}`.trim()}
              style={{ width: 24, height: 24 }}
              aria-label={activeNote.pinned ? "Unpin note" : "Pin note"}
              onClick={() => scheduleSave({ ...activeNote, pinned: !activeNote.pinned })}
            >
              <PushPin size={13} weight={activeNote.pinned ? "fill" : "bold"} />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 24, height: 24 }}
              aria-label="Copy note (Ctrl+Shift+C)"
              onClick={() => {
                const text = `${activeNote.title}\n${activeNote.lines
                  .map((l) => (l.isCheck ? `[${l.checked ? "x" : " "}] ${l.text}` : l.text))
                  .join("\n")}`;
                invoke("copy_text_to_clipboard", { text }).catch(() => {});
              }}
            >
              <Copy size={13} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 24, height: 24 }}
              aria-label="Delete note"
              onClick={() => handleDelete(activeNote.id)}
            >
              <Trash size={13} weight="bold" />
            </button>
          </div>
        </div>

        <div className="note-page">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <label htmlFor="note-title-input" className="field-label">
              Title
            </label>
            <input
              id="note-title-input"
              type="text"
              className="note-page-title"
              style={{ flex: 1 }}
              value={activeNote.title}
              placeholder="Title"
              onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
              onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
              onChange={(e) => scheduleSave({ ...activeNote, title: e.target.value })}
            />
          </div>

          {isChecklistDoc ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {activeNote.lines.map((line, idx) => (
                <div key={line.id} className={`note-line ${line.checked ? "strike" : ""}`.trim()}>
                  <button
                    type="button"
                    className="island-button"
                    style={{ width: 18, height: 18 }}
                    aria-label={`${line.checked ? "Untick" : "Tick"} ${line.text || "item"}`}
                    onClick={() => {
                      const nextLines = activeNote.lines.map((l, i) =>
                        i === idx ? { ...l, checked: !l.checked } : l
                      );
                      scheduleSave({ ...activeNote, lines: nextLines });
                    }}
                  >
                    {line.checked ? (
                      <CheckSquare size={14} weight="fill" />
                    ) : (
                      <Square size={14} weight="bold" />
                    )}
                  </button>
                  <input
                    type="text"
                    value={line.text}
                    placeholder="List item..."
                    style={{
                      flex: 1,
                      border: 0,
                      background: "transparent",
                      color: line.checked ? "var(--island-muted)" : "var(--island-text)",
                      textDecoration: line.checked ? "line-through" : "none",
                      fontSize: 12,
                      outline: "none",
                    }}
                    onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
                    onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const nextLines = [...activeNote.lines];
                        nextLines.splice(idx + 1, 0, {
                          id: `l-${Date.now()}`,
                          text: "",
                          isCheck: true,
                          checked: false,
                        });
                        scheduleSave({ ...activeNote, lines: nextLines });
                      }
                    }}
                    onChange={(e) => {
                      const nextLines = activeNote.lines.map((l, i) =>
                        i === idx ? { ...l, text: e.target.value } : l
                      );
                      scheduleSave({ ...activeNote, lines: nextLines });
                    }}
                  />
                </div>
              ))}
            </div>
          ) : (
            <textarea
              className="note-page-body"
              value={plainBody}
              placeholder="Write a quick note..."
              onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
              onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
              onChange={(e) => {
                const rawLines = e.target.value.split("\n");
                const nextLines: NoteLine[] = rawLines.map((txt, idx) => ({
                  id: activeNote.lines[idx]?.id ?? `l-${Date.now()}-${idx}`,
                  text: txt,
                  isCheck: false,
                  checked: false,
                }));
                scheduleSave({ ...activeNote, lines: nextLines });
              }}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="tool-view" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header">
        <label htmlFor="notes-search-input" className="field-label">
          Notes
        </label>
        <input
          id="notes-search-input"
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
            className="island-button"
            style={{ width: 26, height: 26, background: "var(--island-card)" }}
            aria-label="New note"
            title="New note"
            onClick={createNewNote}
          >
            <Plus size={13} weight="bold" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="state-banner">Loading notes…</div>
      ) : errorMsg ? (
        <div className="state-banner">
          <span>Could not load notes.</span>
          <button
            type="button"
            className="noise-chip"
            onClick={() => {
              setLoading(true);
              loadNotes(search);
            }}
          >
            Retry
          </button>
        </div>
      ) : notes.length === 0 ? (
        <div className="state-banner">
          <span>{search ? "No matching notes" : "No notes yet"}</span>
          {!search && (
            <button type="button" className="noise-chip" onClick={createNewNote}>
              Create note
            </button>
          )}
        </div>
      ) : (
      <div className="tool-scroll clip-gallery">
        {notes.map((note) => {
          const checkItems = note.lines.filter((l) => l.isCheck);
          const doneCount = checkItems.filter((l) => l.checked).length;
          const progressPct =
            checkItems.length > 0 ? Math.round((doneCount / checkItems.length) * 100) : 0;

          return (
            <button
              key={note.id}
              type="button"
              className="note-card"
              onClick={() => setActiveNote(note)}
            >
              {note.pinned && (
                <span className="clip-corner" aria-label="Pinned">
                  <PushPin size={10} weight="fill" color="var(--island-muted)" />
                </span>
              )}
              <div style={{ width: "100%" }}>
                <div className="t-compact clip" style={{ paddingRight: note.pinned ? 12 : 0 }}>
                  {note.title || "Untitled"}
                </div>
                <div style={{ marginTop: 3, display: "flex", flexDirection: "column", gap: 1 }}>
                  {note.lines.slice(0, 2).map((line) => (
                    <div
                      key={line.id}
                      className="t-body clip"
                      style={{
                        fontSize: 11,
                        textDecoration: line.checked ? "line-through" : "none",
                      }}
                    >
                      {line.text || "…"}
                    </div>
                  ))}
                </div>
              </div>

              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 4,
                }}
              >
                {checkItems.length > 0 ? (
                  <span
                    className="note-progress"
                    title={`${doneCount} of ${checkItems.length} done`}
                  >
                    <span
                      className="note-progress-fill"
                      style={{ width: `${progressPct}%` }}
                    />
                  </span>
                ) : (
                  <span />
                )}
                <span className="t-time">{formatRelativeAge(note.updatedAt)}</span>
              </div>
            </button>
          );
        })}
      </div>
      )}

      {deletedUndoId && (
        <div className="note-undo">
          <span>Note deleted</span>
          <button
            type="button"
            className="island-button"
            style={{ padding: "2px 6px", fontSize: 11, fontWeight: 600, color: "var(--island-accent)" }}
            onClick={handleUndoDelete}
          >
            Undo
          </button>
        </div>
      )}
    </div>
  );
}
