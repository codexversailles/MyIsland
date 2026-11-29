import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  Brain,
  Check,
  Copy,
  Hammer,
  Lock,
  MagnifyingGlass,
  PaperPlaneRight,
  PlugsConnected,
  RocketLaunch,
  Sparkle,
  Stop,
  X,
} from "@phosphor-icons/react";
import { AudioMeter } from "../components/AudioMeter";
import { GoogleAuthStatus } from "./GmailWidget";

export interface AgentOption {
  label: string;
  description: string;
}

export interface AntigravitySnapshot {
  connected: boolean;
  status: "idle" | "working" | "asking";
  conversationId: string;
  workspaceName: string;
  workspacePath: string;
  focusText: string;
  stepProgress: string | null;
  question: string | null;
  options: AgentOption[];
  hasPendingHookGate: boolean;
  elapsedSec: number;
  lastReply: string | null;
  promptError: string | null;
  canStop: boolean;
  canRevert: boolean;
  activityLines?: string[];
}

export const EMPTY_ANTIGRAVITY_SNAPSHOT: AntigravitySnapshot = {
  connected: false,
  status: "idle",
  conversationId: "",
  workspaceName: "",
  workspacePath: "",
  focusText: "Ready to prompt Gemini",
  stepProgress: null,
  question: null,
  options: [],
  hasPendingHookGate: false,
  elapsedSec: 0,
  lastReply: null,
  promptError: null,
  canStop: false,
  canRevert: false,
  activityLines: [],
};

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const AGY_WORKING_PHASES = [
  { label: "Thinking", anim: "agy-anim-breathe", kind: "brain" as const },
  { label: "Building your vision", anim: "agy-anim-tilt", kind: "hammer" as const },
  { label: "Reviewing", anim: "agy-anim-scan", kind: "review" as const },
  { label: "Refining details", anim: "agy-anim-twinkle", kind: "sparkle" as const },
  { label: "Finalizing task", anim: "agy-anim-lift", kind: "rocket" as const },
];

function PhaseIcon({ kind, anim }: { kind: (typeof AGY_WORKING_PHASES)[number]["kind"]; anim: string }) {
  const cls = anim;
  if (kind === "brain") return <Brain size={13} weight="fill" color="var(--island-accent)" className={cls} />;
  if (kind === "hammer") return <Hammer size={13} weight="fill" color="var(--island-amber)" className={cls} />;
  if (kind === "review") return <MagnifyingGlass size={13} weight="bold" color="var(--island-accent)" className={cls} />;
  if (kind === "sparkle") {
    return <Sparkle size={13} weight="fill" color="var(--island-accent)" className={cls} />;
  }
  return <RocketLaunch size={13} weight="fill" color="var(--island-accent)" className={cls} />;
}

export function CompactAntigravityRow({
  state,
  vertical = false,
}: {
  state: AntigravitySnapshot;
  vertical?: boolean;
}) {
  const [phaseIdx, setPhaseIdx] = useState(0);

  useEffect(() => {
    if (state.status !== "working") {
      setPhaseIdx(0);
      return;
    }
    const id = window.setInterval(() => {
      setPhaseIdx((i) => (i + 1) % AGY_WORKING_PHASES.length);
    }, 3000);
    return () => window.clearInterval(id);
  }, [state.status]);

  if (state.status === "asking") {
    if (vertical) {
      return (
        <div className="side-compact-col" title="Antigravity has a question">
          <span className="status-dot amber" />
          <Brain size={14} weight="fill" color="var(--island-amber)" className="agy-anim-breathe" />
          <span className="side-handle" />
        </div>
      );
    }
    return (
      <div className="compact-row" style={{ justifyContent: "flex-start" }}>
        <span className="status-dot amber" />
        <span className="t-compact clip" style={{ maxWidth: 152 }}>
          Antigravity has a question
        </span>
      </div>
    );
  }

  const phase = AGY_WORKING_PHASES[phaseIdx];

  if (vertical) {
    return (
      <div className="side-compact-col" title={phase.label}>
        <PhaseIcon kind={phase.kind} anim={phase.anim} />
        <AudioMeter bars={3} size="compact" active level={0.68} />
        <span className="side-handle" />
      </div>
    );
  }

  return (
    <div key={phase.label} className="compact-row compact-mist-enter">
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <PhaseIcon kind={phase.kind} anim={phase.anim} />
        <span className="t-compact clip" style={{ maxWidth: 124 }}>
          {phase.label}
        </span>
      </span>
      <AudioMeter bars={3} size="compact" active level={0.68} />
    </div>
  );
}

export function AntigravityWidget({
  state,
  googleAuth,
  onOpenGmailConnect,
}: {
  state: AntigravitySnapshot;
  googleAuth: GoogleAuthStatus;
  onOpenGmailConnect: () => void;
}) {
  const [typingOther, setTypingOther] = useState(false);
  const [customReply, setCustomReply] = useState("");
  const [promptInput, setPromptInput] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedReply, setCopiedReply] = useState(false);
  const [hooksConnectedBanner, setHooksConnectedBanner] = useState(false);

  if (!googleAuth.connected) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <span className="t-compact">Antigravity · Gemini</span>
        </div>
        <div className="state-banner">
          <Lock size={20} weight="fill" color="var(--island-amber)" />
          <div className="t-compact">Gmail sign-in required</div>
          <div className="t-subtitle" style={{ maxWidth: 260 }}>
            Antigravity connects to Gemini through your Gmail account. Sign in with Gmail first to unlock this panel.
          </div>
          <button
            type="button"
            className="noise-chip"
            style={{
              background: "var(--island-toggle-on)",
              color: "var(--island-toggle-on-text)",
              marginTop: 2,
            }}
            onClick={onOpenGmailConnect}
          >
            Connect Gmail
          </button>
        </div>
      </div>
    );
  }

  const jumpToWorkspace = () => {
    invoke("jump_to_antigravity", {
      workspaceHint: state.workspaceName || "",
    }).catch(() => {});
  };

  const handleInstallHooks = () => {
    invoke<string>("connect_antigravity_hooks")
      .then(() => {
        setHooksConnectedBanner(true);
        window.setTimeout(() => setHooksConnectedBanner(false), 3000);
      })
      .catch((err) => setLocalError(String(err)));
  };

  const handleSendPrompt = () => {
    const trimmed = promptInput.trim();
    if (!trimmed) return;
    setLocalError(null);
    setPromptInput("");
    invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
    invoke("send_antigravity_prompt", { prompt: trimmed }).catch((err) => {
      setLocalError(String(err));
    });
  };

  const handleOptionSelect = (label: string) => {
    if (state.hasPendingHookGate) {
      const decision = label.toLowerCase().startsWith("deny") ? "deny" : "allow";
      invoke("answer_antigravity_gate", { decision, reason: label }).catch(() => {});
    } else {
      invoke("send_antigravity_prompt", { prompt: label }).catch(() => {
        invoke("copy_text_to_clipboard", { text: label }).catch(() => {});
        jumpToWorkspace();
      });
    }
  };

  if (state.status === "asking") {
    return (
      <div className="agent-view" onClick={(e) => e.stopPropagation()}>
        <div className="agent-header">
          <div className="agent-title-cluster">
            <span className="status-dot amber" style={{ width: 10, height: 10 }} />
            <span className="t-compact">Antigravity has a question</span>
          </div>

          <button
            type="button"
            className="island-button"
            style={{ width: 30, height: 30, background: "var(--island-card)" }}
            aria-label="Go to Antigravity"
            title="Go to Antigravity"
            onClick={jumpToWorkspace}
          >
            <ArrowSquareOut size={14} weight="bold" />
          </button>
        </div>

        <div className="t-body clip" style={{ color: "var(--island-text)" }}>
          {state.question || state.focusText}
        </div>

        {typingOther ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor="agy-custom-reply" className="field-label">
              Your answer
            </label>
            <input
              id="agy-custom-reply"
              type="text"
              className="island-box"
              placeholder="Type your answer"
              value={customReply}
              autoFocus
              onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
              onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setTypingOther(false);
                  invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
                } else if (e.key === "Enter" && customReply.trim()) {
                  handleOptionSelect(customReply.trim());
                  setCustomReply("");
                  setTypingOther(false);
                  invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
                }
              }}
              onChange={(e) => setCustomReply(e.target.value)}
            />
            <span className="t-time">Enter to send · Esc to go back</span>
          </div>
        ) : (
          <div className="agent-rows tool-scroll">
            {state.options.map((opt) => (
              <button
                key={opt.label}
                type="button"
                className="island-row"
                onClick={() => handleOptionSelect(opt.label)}
              >
                <span className="t-compact" style={{ fontSize: 11 }}>
                  {opt.label}
                </span>
                {opt.description && (
                  <span className="t-subtitle" style={{ fontSize: 10 }}>
                    {opt.description}
                  </span>
                )}
              </button>
            ))}
            <button
              type="button"
              className="island-row"
              onClick={() => setTypingOther(true)}
            >
              <span className="t-compact" style={{ fontSize: 11 }}>
                Other
              </span>
              <span className="t-subtitle" style={{ fontSize: 10 }}>
                Type your own answer
              </span>
            </button>
          </div>
        )}
      </div>
    );
  }

  if (state.status === "working") {
    return (
      <div className="agent-view" onClick={(e) => e.stopPropagation()}>
        <div className="agent-header">
          <div className="agent-title-cluster">
            <span className="t-title">Antigravity</span>
            <AudioMeter bars={3} size="expanded" active level={0.72} />
          </div>

          <div className="tool-actions">
            {state.canStop && (
              <button
                type="button"
                className="island-button"
                style={{
                  width: 30,
                  height: 30,
                  background: "rgba(255, 69, 58, 0.22)",
                  color: "var(--island-unread)",
                }}
                aria-label="Stop Gemini"
                title="Stop Gemini"
                onClick={() => {
                  invoke("stop_antigravity_prompt").catch((err) => setLocalError(String(err)));
                }}
              >
                <Stop size={14} weight="fill" />
              </button>
            )}

            <button
              type="button"
              className="island-button"
              style={{ width: 30, height: 30, background: "var(--island-card)" }}
              aria-label="Go to Antigravity"
              title="Go to Antigravity"
              onClick={jumpToWorkspace}
            >
              <ArrowSquareOut size={14} weight="bold" />
            </button>
          </div>
        </div>

        <div className="t-body clip" style={{ color: "var(--island-text)", fontSize: 11.5 }}>
          {state.focusText}
        </div>

        <div className="agy-trace is-active" aria-hidden="true">
          {(state.activityLines && state.activityLines.length > 0
            ? state.activityLines.slice(-3)
            : ["~ Tracing workspace context", "$ agy · synthesizing next step"]
          ).map((line, i, arr) => {
            const isCli = line.startsWith("$");
            const cleanText = line.replace(/^[$~]\s*/, "");
            const isLatest = i === arr.length - 1;
            return (
              <div
                key={`${i}-${line}`}
                className={`agy-trace-line ${isCli ? "is-cli" : "is-thought"} ${isLatest ? "is-latest" : ""}`.trim()}
              >
                <span className="agy-trace-glyph">{isCli ? "▸" : "◈"}</span>
                <span className="agy-trace-text">{cleanText}</span>
                {isLatest && <span className="agy-trace-cursor" />}
              </div>
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span className="t-time tabular">{formatElapsed(state.elapsedSec)}</span>
          {state.stepProgress && (
            <span className="t-zone" style={{ color: "var(--island-accent)" }}>
              Steps {state.stepProgress}
            </span>
          )}
        </div>
      </div>
    );
  }

  const shownError = localError || state.promptError;

  return (
    <div className="agent-view" onClick={(e) => e.stopPropagation()}>
      <div className="agent-header">
        <div className="agent-title-cluster">
          <span className="t-title">Antigravity</span>
          {state.workspaceName && (
            <span
              style={{
                background: "var(--island-card)",
                borderRadius: 999,
                padding: "2px 8px",
                fontSize: 10,
                fontWeight: 600,
                color: "var(--island-muted)",
              }}
            >
              {state.workspaceName}
            </span>
          )}
        </div>

        <div className="tool-actions">
          {state.canRevert && (
            <button
              type="button"
              className="island-button faint"
              style={{ width: 26, height: 26, color: "var(--island-amber)" }}
              aria-label="Revert last workspace changes"
              title="Revert last changes"
              onClick={() => {
                setLocalError(null);
                invoke<string>("revert_antigravity_changes").catch((err) =>
                  setLocalError(String(err))
                );
              }}
            >
              <ArrowCounterClockwise size={13} weight="bold" />
            </button>
          )}

          {state.lastReply && (
            <>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 26, height: 26 }}
                aria-label="Copy Gemini reply"
                title="Copy reply"
                onClick={() => {
                  invoke("copy_text_to_clipboard", { text: state.lastReply }).then(() => {
                    setCopiedReply(true);
                    window.setTimeout(() => setCopiedReply(false), 1200);
                  });
                }}
              >
                {copiedReply ? (
                  <Check size={13} weight="bold" color="var(--island-accent)" />
                ) : (
                  <Copy size={13} weight="bold" />
                )}
              </button>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 26, height: 26 }}
                aria-label="Dismiss reply"
                title="Dismiss reply"
                onClick={() => invoke("clear_antigravity_reply").catch(() => {})}
              >
                <X size={13} weight="bold" />
              </button>
            </>
          )}

          <button
            type="button"
            className="island-button faint"
            style={{ width: 26, height: 26 }}
            aria-label="Connect Antigravity lifecycle hooks"
            title="Connect Antigravity lifecycle hooks"
            onClick={handleInstallHooks}
          >
            {hooksConnectedBanner ? (
              <Check size={13} weight="bold" color="var(--island-accent)" />
            ) : (
              <PlugsConnected size={13} weight="bold" />
            )}
          </button>

          <button
            type="button"
            className="island-button"
            style={{ width: 28, height: 28, background: "var(--island-card)" }}
            aria-label="Go to Antigravity"
            title="Go to Antigravity"
            onClick={jumpToWorkspace}
          >
            <ArrowSquareOut size={13} weight="bold" />
          </button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column", justifyContent: "center" }}>
        {shownError ? (
          <span style={{ fontSize: 11.5, lineHeight: "15px", color: "var(--island-amber)" }}>{shownError}</span>
        ) : hooksConnectedBanner ? (
          <span style={{ fontSize: 11.5, lineHeight: "15px", color: "var(--island-accent)" }}>
            Lifecycle hooks linked in ~/.gemini/config/hooks.json
          </span>
        ) : state.lastReply ? (
          <div
            style={{
              fontSize: 11.5,
              lineHeight: "15px",
              color: "var(--island-text)",
              display: "-webkit-box",
              WebkitLineClamp: 3,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {state.lastReply}
          </div>
        ) : (
          <div className="agy-trace" aria-hidden="true">
            {(state.activityLines && state.activityLines.length > 0
              ? state.activityLines.slice(-3)
              : [
                  `~ ${state.connected ? state.focusText : "Ready in workspace"}`,
                  "$ agy --print · standing by",
                ]
            ).map((line, i, arr) => {
              const isCli = line.startsWith("$");
              const cleanText = line.replace(/^[$~]\s*/, "");
              const isLatest = i === arr.length - 1;
              return (
                <div
                  key={`${i}-${line}`}
                  className={`agy-trace-line ${isCli ? "is-cli" : "is-thought"} ${isLatest ? "is-latest" : ""}`.trim()}
                >
                  <span className="agy-trace-glyph">{isCli ? "▸" : "◈"}</span>
                  <span className="agy-trace-text">{cleanText}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form
        style={{ display: "flex", alignItems: "center", gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          handleSendPrompt();
        }}
      >
        <label htmlFor="agy-prompt-input" className="field-label">
          Gemini
        </label>
        <input
          id="agy-prompt-input"
          type="text"
          className="tool-search"
          placeholder="Ask Gemini anything..."
          value={promptInput}
          onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
          onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
          onChange={(e) => setPromptInput(e.target.value)}
        />
        <button
          type="submit"
          className="island-button pill-active"
          style={{ width: 28, height: 26, flexShrink: 0 }}
          disabled={!promptInput.trim()}
          aria-label="Send prompt to Gemini"
          title="Send prompt"
        >
          <PaperPlaneRight size={13} weight="fill" />
        </button>
      </form>
    </div>
  );
}
