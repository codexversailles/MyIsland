import { useEffect, useMemo, useRef, useState } from "react";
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
  Terminal,
  X,
} from "@phosphor-icons/react";
import { AudioMeter } from "../components/AudioMeter";
import { GoogleAuthStatus } from "./GmailWidget";
import "../styles/agy-swarm.css";

export interface AgentOption {
  label: string;
  description: string;
}

export interface SwarmMemberInfo {
  name: string;
  role: string; // "coordinator" | "worker"
  state: "working" | "waiting" | "stopped" | "killed";
  task: string;
}

export interface SwarmMessageInfo {
  seq: number;
  from: string;
  to: string;
  snippet: string;
  isDone: boolean;
  kind: string;
}

export interface SwarmSnapshot {
  active: boolean;
  title: string;
  members: SwarmMemberInfo[];
  recentMessages: SwarmMessageInfo[];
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
  swarm?: SwarmSnapshot | null;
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
  swarm: null,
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

function SwarmBeeIcon({ size = 14 }: { size?: number }) {
  return (
    <span className="agy-bee-compact" aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none">
        <ellipse
          cx="8.1"
          cy="5.9"
          rx="2.5"
          ry="1.7"
          fill="rgba(255, 255, 255, 0.72)"
          className="agy-bee-wing-l"
        />
        <ellipse
          cx="10.4"
          cy="5.8"
          rx="2.3"
          ry="1.6"
          fill="rgba(255, 255, 255, 0.86)"
          className="agy-bee-wing-r"
        />
        <ellipse cx="9.2" cy="10.4" rx="5.2" ry="3.6" fill="#ffb340" />
        <rect x="6.5" y="7.1" width="1.5" height="6.6" rx="0.7" fill="#1e1508" />
        <rect x="9.6" y="7" width="1.5" height="6.8" rx="0.7" fill="#1e1508" />
        <circle cx="13.2" cy="9.7" r="0.85" fill="#1e1508" />
        <path d="M4.2 10.4L2.5 10.8L4.2 11.4Z" fill="#1e1508" />
      </svg>
    </span>
  );
}

interface HiveNodeSlot {
  member: SwarmMemberInfo;
  y: number;
  right: number;
  anchorX: number;
  anchorY: number;
}

interface BeeFlight {
  id: string;
  path: string;
  dur: string;
  begin: string;
  isDone: boolean;
  isAmbient?: boolean;
}

const WORKER_ARC_SLOTS: Record<number, Array<{ y: number; right: number }>> = {
  1: [{ y: 41, right: 14 }],
  2: [
    { y: 24, right: 14 },
    { y: 58, right: 14 },
  ],
  3: [
    { y: 16, right: 22 },
    { y: 41, right: 8 },
    { y: 66, right: 22 },
  ],
  4: [
    { y: 14, right: 22 },
    { y: 32, right: 8 },
    { y: 50, right: 8 },
    { y: 68, right: 22 },
  ],
  5: [
    { y: 11, right: 24 },
    { y: 26, right: 10 },
    { y: 41, right: 6 },
    { y: 56, right: 10 },
    { y: 71, right: 24 },
  ],
};

function shortAgentName(name: string): string {
  const clean = name.replace(/^@/, "").trim();
  if (!clean) return "agent";
  if (clean === "coordinator") return "coord";
  return clean.length > 13 ? `${clean.slice(0, 12)}…` : clean;
}

function buildCurvePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number
): string {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2 + bend;
  const cy = Math.max(8, Math.min(74, my));
  return `M ${x1.toFixed(1)},${y1.toFixed(1)} Q ${mx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

function SwarmHiveView({
  swarm,
  onTogglePrompt,
  onJump,
}: {
  swarm: SwarmSnapshot;
  onTogglePrompt: () => void;
  onJump: () => void;
}) {
  const messages = swarm.recentMessages ?? [];
  const cyclePool = useMemo(() => messages.slice(-3), [messages]);
  const latestSeq = messages.length > 0 ? messages[messages.length - 1].seq : -1;
  const lastSeqRef = useRef(latestSeq);
  const [bubbleIdx, setBubbleIdx] = useState(() =>
    Math.max(0, cyclePool.length - 1)
  );

  // Jump immediately to the newest message whenever a higher seq arrives
  useEffect(() => {
    if (latestSeq !== lastSeqRef.current) {
      lastSeqRef.current = latestSeq;
      setBubbleIdx(Math.max(0, cyclePool.length - 1));
    } else if (bubbleIdx >= cyclePool.length) {
      setBubbleIdx(Math.max(0, cyclePool.length - 1));
    }
  }, [latestSeq, cyclePool.length, bubbleIdx]);

  // Gently cycle through the last 3 messages every 4.5s
  useEffect(() => {
    if (cyclePool.length <= 1) return;
    const id = window.setInterval(() => {
      setBubbleIdx((prev) => (prev + 1) % cyclePool.length);
    }, 4500);
    return () => window.clearInterval(id);
  }, [cyclePool.length]);

  const activeMessage =
    cyclePool.length > 0
      ? cyclePool[Math.min(bubbleIdx, cyclePool.length - 1)]
      : null;

  const { coordinator, workerSlots, workingCount, totalAgents } = useMemo(() => {
    const coord =
      swarm.members.find((m) => m.role === "coordinator" || m.name === "coordinator") ?? {
        name: "coordinator",
        role: "coordinator",
        state: "working" as const,
        task: "",
      };

    const allWorkers = swarm.members.filter(
      (m) => m.role !== "coordinator" && m.name !== "coordinator"
    );
    const liveWorkers = allWorkers.filter((m) => m.state !== "killed");
    const chosen = (liveWorkers.length > 0 ? liveWorkers : allWorkers).slice(0, 5);
    const layout = WORKER_ARC_SLOTS[chosen.length] ?? [];

    const slots: HiveNodeSlot[] = chosen.map((member, idx) => {
      const slot = layout[idx] ?? { y: 41, right: 12 };
      const approxWidth = Math.min(96, Math.max(54, member.name.length * 5.6 + 22));
      return {
        member,
        y: slot.y,
        right: slot.right,
        anchorX: Math.max(194, 328 - slot.right - approxWidth - 3),
        anchorY: slot.y,
      };
    });

    const working = liveWorkers.filter((m) => m.state === "working").length;
    const agents = liveWorkers.length > 0 ? liveWorkers.length : Math.max(1, swarm.members.length);

    return {
      coordinator: coord,
      workerSlots: slots,
      workingCount: working,
      totalAgents: agents,
    };
  }, [swarm.members]);

  const flights = useMemo<BeeFlight[]>(() => {
    const coordAnchor = { x: 76, y: 41 };
    const anchorByName = new Map<string, { x: number; y: number }>();
    anchorByName.set("coordinator", coordAnchor);
    anchorByName.set(coordinator.name, coordAnchor);
    workerSlots.forEach((slot) => {
      anchorByName.set(slot.member.name, { x: slot.anchorX, y: slot.anchorY });
    });

    const fallbackWorker = workerSlots[0]
      ? { x: workerSlots[0].anchorX, y: workerSlots[0].anchorY }
      : { x: 256, y: 41 };

    const resolveAnchor = (name: string, preferWorker: boolean) => {
      const clean = name.replace(/^@/, "").trim();
      if (anchorByName.has(clean)) return anchorByName.get(clean)!;
      return preferWorker ? fallbackWorker : coordAnchor;
    };

    const result: BeeFlight[] = [];
    const seenPairs = new Set<string>();

    // 1. Latest 1-2 messages drive direct from -> to bee flights
    const latestTwo = messages.slice(-2).reverse();
    latestTwo.forEach((msg, idx) => {
      const fromKey = msg.from || "coordinator";
      const toKey = msg.to && msg.to !== "all" ? msg.to : workerSlots[0]?.member.name ?? "coordinator";
      const pairKey = `${fromKey}->${toKey}`;
      if (seenPairs.has(pairKey) || fromKey === toKey) return;
      seenPairs.add(pairKey);

      const start = resolveAnchor(fromKey, false);
      const end = resolveAnchor(toKey, true);
      const bend = idx % 2 === 0 ? -15 : 15;
      result.push({
        id: `msg-${msg.seq}`,
        path: buildCurvePath(start.x, start.y, end.x, end.y, bend),
        dur: `${(2.35 + idx * 0.45).toFixed(2)}s`,
        begin: `${(idx * 0.65).toFixed(2)}s`,
        isDone: msg.isDone,
      });
    });

    // 2. Continuous gentle flights from coordinator to currently working workers
    workerSlots.forEach((slot, idx) => {
      if (result.length >= 4) return;
      if (slot.member.state !== "working") return;
      const pairKey = `coordinator->${slot.member.name}`;
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);

      const bend = slot.y < 41 ? -12 : slot.y > 41 ? 12 : -14;
      result.push({
        id: `work-${slot.member.name}`,
        path: buildCurvePath(coordAnchor.x, coordAnchor.y, slot.anchorX, slot.anchorY, bend),
        dur: `${(2.8 + (idx % 3) * 0.55).toFixed(2)}s`,
        begin: `${((idx + 1) * 0.5).toFixed(2)}s`,
        isDone: false,
      });
    });

    // 3. Calm ambient patrol bee if hive is active but no flights queued
    if (result.length === 0) {
      result.push({
        id: "ambient-patrol",
        path: buildCurvePath(coordAnchor.x, coordAnchor.y, fallbackWorker.x, fallbackWorker.y, -13),
        dur: "3.4s",
        begin: "0s",
        isDone: false,
        isAmbient: true,
      });
    }

    return result;
  }, [coordinator.name, workerSlots, messages]);

  const highlightFrom = activeMessage?.from?.replace(/^@/, "") ?? "";
  const highlightTo = activeMessage?.to?.replace(/^@/, "") ?? "";

  return (
    <div className="agy-swarm-view" onClick={(e) => e.stopPropagation()}>
      {/* Top Mini Header (22px) */}
      <div className="agy-swarm-header">
        <div className="agy-swarm-title-cluster">
          <span className="agy-swarm-hex-dot" />
          <span className="agy-swarm-title" title={swarm.title || "Live Swarm"}>
            {swarm.title || "Live Swarm"}
          </span>
        </div>

        <div className="agy-swarm-header-right">
          <span className={`agy-swarm-badge ${workingCount === 0 ? "is-calm" : ""}`.trim()}>
            {workingCount > 0 ? `${workingCount} working` : `${totalAgents} agents`}
          </span>
          <button
            type="button"
            className="agy-swarm-icon-btn"
            aria-label="Switch to Prompt view"
            title="Switch to Prompt view"
            onClick={onTogglePrompt}
          >
            <Terminal size={11} weight="bold" />
          </button>
          <button
            type="button"
            className="agy-swarm-icon-btn"
            aria-label="Go to Antigravity"
            title="Go to Antigravity"
            onClick={onJump}
          >
            <ArrowSquareOut size={11} weight="bold" />
          </button>
        </div>
      </div>

      {/* Animated Hive Stage (82px) */}
      <div className="agy-hive-stage" aria-label="Live swarm hive visualization">
        <svg
          className="agy-hive-svg"
          viewBox="0 0 328 82"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <pattern
              id="agy-honeycomb-grid"
              width="18"
              height="15.6"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M9 0 L18 4.5 L18 11.1 L9 15.6 L0 11.1 L0 4.5 Z"
                fill="none"
                stroke="#ffb340"
                strokeOpacity="0.06"
                strokeWidth="0.7"
              />
            </pattern>
          </defs>

          <rect width="328" height="82" fill="url(#agy-honeycomb-grid)" />

          {/* Curved flight trails + animated bees */}
          {flights.map((flight) => (
            <g key={flight.id}>
              <path
                d={flight.path}
                className={`agy-flight-trail ${flight.isDone ? "is-done" : ""} ${
                  flight.isAmbient ? "is-ambient" : ""
                }`.trim()}
              />
              <g>
                <animateMotion
                  dur={flight.dur}
                  begin={flight.begin}
                  repeatCount="indefinite"
                  rotate="auto"
                  path={flight.path}
                />
                {/* Ambient warm glow */}
                <circle
                  cx="0"
                  cy="0"
                  r="5.6"
                  fill={flight.isDone ? "rgba(100, 210, 160, 0.22)" : "rgba(255, 179, 64, 0.24)"}
                />
                {/* Fluttering translucent wings hinged at thorax */}
                <g>
                  <animateTransform
                    attributeName="transform"
                    type="rotate"
                    values="-26 0 -0.8; 16 0 -0.8; -26 0 -0.8"
                    dur="0.16s"
                    repeatCount="indefinite"
                  />
                  <ellipse
                    cx="-0.9"
                    cy="-3.1"
                    rx="2.2"
                    ry="1.15"
                    fill="rgba(255, 255, 255, 0.82)"
                  />
                </g>
                <g>
                  <animateTransform
                    attributeName="transform"
                    type="rotate"
                    values="26 0 0.8; -16 0 0.8; 26 0 0.8"
                    dur="0.16s"
                    repeatCount="indefinite"
                  />
                  <ellipse
                    cx="-0.9"
                    cy="3.1"
                    rx="2.2"
                    ry="1.15"
                    fill="rgba(255, 255, 255, 0.76)"
                  />
                </g>
                {/* Golden-amber bee body + stripes */}
                <ellipse cx="0" cy="0" rx="3.8" ry="2.25" fill="#ffb340" />
                <rect x="-1.9" y="-2.1" width="1.05" height="4.2" rx="0.45" fill="#1a1207" />
                <rect x="0.3" y="-2.15" width="1.05" height="4.3" rx="0.45" fill="#1a1207" />
                <circle cx="2.6" cy="-0.45" r="0.55" fill="#1a1207" />
              </g>
            </g>
          ))}
        </svg>

        {/* Coordinator Pill (left) */}
        <div
          className={`agy-hive-node is-coordinator is-${coordinator.state} ${
            highlightFrom === coordinator.name || highlightTo === coordinator.name
              ? "is-highlighted"
              : ""
          }`.trim()}
          title={coordinator.task || coordinator.name}
        >
          <span className="agy-hive-dot" />
          <span className="agy-hive-node-name">{shortAgentName(coordinator.name)}</span>
        </div>

        {/* Worker Pills (curved right-side hive arc) */}
        {workerSlots.map((slot) => {
          const isHighlighted =
            highlightFrom === slot.member.name || highlightTo === slot.member.name;
          return (
            <div
              key={slot.member.name}
              className={`agy-hive-node is-worker is-${slot.member.state} ${
                isHighlighted ? "is-highlighted" : ""
              }`.trim()}
              style={{ top: slot.y, right: slot.right }}
              title={slot.member.task || `${slot.member.name} (${slot.member.state})`}
            >
              <span className="agy-hive-dot" />
              <span className="agy-hive-node-name">{shortAgentName(slot.member.name)}</span>
            </div>
          );
        })}
      </div>

      {/* Popup Conversation Speech Bubble (32px) */}
      {activeMessage ? (
        <div
          key={activeMessage.seq}
          className={`agy-swarm-bubble ${activeMessage.isDone ? "is-done" : ""}`.trim()}
        >
          <span className={`agy-swarm-route ${activeMessage.isDone ? "is-done" : ""}`.trim()}>
            {activeMessage.isDone && <Check size={9} weight="bold" />}
            <span>
              {shortAgentName(activeMessage.from)}
              {activeMessage.to ? ` → ${shortAgentName(activeMessage.to)}` : ""}
            </span>
          </span>
          <span className="agy-swarm-snippet">{activeMessage.snippet}</span>
        </div>
      ) : (
        <div className="agy-swarm-bubble">
          <span className="agy-swarm-route">hive</span>
          <span className="agy-swarm-snippet is-empty">
            Swarm active · listening for worker updates…
          </span>
        </div>
      )}
    </div>
  );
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

  if (state.swarm?.active) {
    const activeWorkers = state.swarm.members.filter(
      (m) => m.role !== "coordinator" && m.name !== "coordinator" && m.state !== "killed"
    ).length;
    const activeCount =
      activeWorkers > 0
        ? activeWorkers
        : state.swarm.members.filter((m) => m.state !== "killed").length;

    if (vertical) {
      return (
        <div
          className="side-compact-col"
          title={`Swarm · ${activeCount} active`}
        >
          <SwarmBeeIcon size={14} />
          <AudioMeter bars={3} size="compact" active level={0.68} />
          <span className="side-handle" />
        </div>
      );
    }

    return (
      <div key="agy-swarm-pill" className="compact-row compact-mist-enter">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <SwarmBeeIcon size={14} />
          <span className="t-compact clip" style={{ maxWidth: 124 }}>
            Swarm · {activeCount} active
          </span>
        </span>
        <AudioMeter bars={3} size="compact" active level={0.68} />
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
  const [showPromptView, setShowPromptView] = useState(false);

  const swarmActive = Boolean(state.swarm?.active);

  useEffect(() => {
    if (!swarmActive) {
      setShowPromptView(false);
    }
  }, [swarmActive]);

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

  if (state.swarm?.active && !showPromptView) {
    return (
      <SwarmHiveView
        swarm={state.swarm}
        onTogglePrompt={() => setShowPromptView(true)}
        onJump={jumpToWorkspace}
      />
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
            {state.swarm?.active && (
              <button
                type="button"
                className="agy-swarm-return-btn"
                aria-label="Return to Live Swarm Hive"
                title="Return to Live Swarm Hive"
                onClick={() => setShowPromptView(false)}
              >
                <span className="agy-swarm-hex-dot" style={{ width: 6, height: 6 }} />
                <span>Hive</span>
              </button>
            )}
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
          {state.workspaceName &&
            state.workspaceName.trim().toLowerCase() !== "antigravity" && (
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
          {state.swarm?.active && (
            <button
              type="button"
              className="agy-swarm-return-btn"
              aria-label="Return to Live Swarm Hive"
              title="Return to Live Swarm Hive"
              onClick={() => setShowPromptView(false)}
            >
              <span className="agy-swarm-hex-dot" style={{ width: 6, height: 6 }} />
              <span>Hive</span>
            </button>
          )}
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
