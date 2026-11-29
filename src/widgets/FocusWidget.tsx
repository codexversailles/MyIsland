import React, { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CaretDown,
  Check,
  GearSix,
  Minus,
  Pause,
  Play,
  Plus,
  ArrowCounterClockwise,
  FastForward,
  Stop,
  ArrowLeft,
  WaveSine,
} from "@phosphor-icons/react";
import { MistDigits } from "../components/MistDigits";
import { NoiseMode, noiseSynth } from "../engine/noiseSynth";

export type FocusMode = "zen" | "pomodoro";

export interface FocusState {
  mode: FocusMode;
  running: boolean;
  paused: boolean;
  zenMinutes: number;
  pomoWork: number;
  pomoShort: number;
  pomoLong: number;
  pomoSessions: number;
  currentSession: number;
  phase: "work" | "short" | "long";
  remainingSeconds: number;
  totalSeconds: number;
  noise: NoiseMode;
  noiseVolume: number;
  noiseMenuOpen: boolean;
  settingsOpen: boolean;
}

export const INITIAL_FOCUS_STATE: FocusState = {
  mode: "zen",
  running: false,
  paused: false,
  zenMinutes: 25,
  pomoWork: 25,
  pomoShort: 5,
  pomoLong: 15,
  pomoSessions: 4,
  currentSession: 1,
  phase: "work",
  remainingSeconds: 25 * 60,
  totalSeconds: 25 * 60,
  noise: "off",
  noiseVolume: 0.35,
  noiseMenuOpen: false,
  settingsOpen: false,
};

export function formatMinutesSeconds(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function CompactFocusRow({ state }: { state: FocusState }) {
  const circumference = 2 * Math.PI * 6;
  const ratio = state.totalSeconds > 0 ? state.remainingSeconds / state.totalSeconds : 0;
  const dashOffset = circumference * (1 - Math.max(0, Math.min(1, ratio)));

  return (
    <div className="compact-row">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle
          cx="7"
          cy="7"
          r="6"
          fill="none"
          stroke="var(--island-track)"
          strokeWidth="2"
        />
        <circle
          cx="7"
          cy="7"
          r="6"
          fill="none"
          stroke="var(--island-accent)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 7 7)"
        />
      </svg>
      <MistDigits value={formatMinutesSeconds(state.remainingSeconds)} className="t-compact tabular" />
    </div>
  );
}

interface FocusWidgetProps {
  state: FocusState;
  onChange: React.Dispatch<React.SetStateAction<FocusState>>;
  mediaPlaying: boolean;
  onPauseMedia: () => void;
}

const NOISE_LABELS: Record<NoiseMode, string> = {
  off: "Off",
  white: "White",
  pink: "Pink",
  brown: "Brown",
};

const NOISE_MENU_OPTIONS: Array<{ value: NoiseMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "white", label: "White noise" },
  { value: "pink", label: "Pink noise" },
  { value: "brown", label: "Brown noise" },
];

const ZEN_PRESETS = [15, 25, 45, 60];

export function FocusNoisePopup({
  state,
  onChange,
}: {
  state: FocusState;
  onChange: React.Dispatch<React.SetStateAction<FocusState>>;
}) {
  useEffect(() => {
    if (state.noiseMenuOpen) {
      invoke("update_popup_region", {
        popup: { x: 210, y: 38, width: 148, height: 136 },
      }).catch(() => {});
    } else {
      invoke("update_popup_region", { popup: null }).catch(() => {});
    }
  }, [state.noiseMenuOpen]);

  if (!state.noiseMenuOpen) return null;

  return (
    <div
      className="island-menu"
      role="menu"
      aria-label="Ambient noise"
      style={{ left: 214, top: 40 }}
      onClick={(e) => e.stopPropagation()}
    >
      {NOISE_MENU_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="menuitemradio"
          aria-checked={state.noise === opt.value}
          className="island-menu-item"
          onClick={() => {
            onChange((prev) => ({
              ...prev,
              noise: opt.value,
              noiseMenuOpen: false,
            }));
          }}
        >
          <span>{opt.label}</span>
          {state.noise === opt.value && <Check size={12} weight="bold" />}
        </button>
      ))}
    </div>
  );
}

export function FocusWidget({ state, onChange, mediaPlaying, onPauseMedia }: FocusWidgetProps) {
  useEffect(() => {
    noiseSynth.setState(state.noise, state.running && !state.paused, state.noiseVolume);
  }, [state.noise, state.running, state.paused, state.noiseVolume]);

  const startTimer = () => {
    if (mediaPlaying) return;
    const durationSec =
      state.mode === "zen" ? state.zenMinutes * 60 : state.pomoWork * 60;
    onChange((prev) => ({
      ...prev,
      running: true,
      paused: false,
      currentSession: 1,
      phase: "work",
      remainingSeconds: durationSec,
      totalSeconds: durationSec,
      noiseMenuOpen: false,
    }));
  };

  const skipStretch = () => {
    onChange((prev) => {
      if (prev.mode === "zen") {
        return { ...prev, running: false, paused: false, remainingSeconds: prev.zenMinutes * 60 };
      }
      if (prev.phase === "work") {
        const isLast = prev.currentSession >= prev.pomoSessions;
        const nextPhase = isLast ? "long" : "short";
        const dur = (isLast ? prev.pomoLong : prev.pomoShort) * 60;
        return { ...prev, phase: nextPhase, remainingSeconds: dur, totalSeconds: dur };
      } else {
        const nextSession = prev.phase === "long" ? 1 : prev.currentSession + 1;
        const dur = prev.pomoWork * 60;
        return {
          ...prev,
          phase: "work",
          currentSession: nextSession,
          remainingSeconds: dur,
          totalSeconds: dur,
        };
      }
    });
  };

  if (state.settingsOpen) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="island-button"
              style={{ width: 24, height: 24 }}
              aria-label="Back to focus timer"
              onClick={() => onChange((p) => ({ ...p, settingsOpen: false }))}
            >
              <ArrowLeft size={14} weight="bold" />
            </button>
            <span className="t-compact">Focus settings</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 8 }}>
          <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
            <span>Ambient noise volume ({Math.round(state.noiseVolume * 100)}%)</span>
            <input
              type="range"
              min={5}
              max={100}
              value={Math.round(state.noiseVolume * 100)}
              onChange={(e) =>
                onChange((p) => ({ ...p, noiseVolume: Number(e.target.value) / 100 }))
              }
              style={{ width: 120, accentColor: "var(--island-accent)" }}
            />
          </label>
          <span className="t-subtitle">
            Synthesizes gapless White, Pink, or Brown ambient sound locally while your focus session runs.
          </span>
        </div>
      </div>
    );
  }

  if (state.running) {
    const progress =
      state.totalSeconds > 0
        ? Math.max(0, Math.min(1, 1 - state.remainingSeconds / state.totalSeconds))
        : 0;
    const radius = 26;
    const circ = 2 * Math.PI * radius;
    const offset = circ * (1 - progress);
    const pct = Math.round(progress * 100);

    return (
      <div className="zen-deck" onClick={(e) => e.stopPropagation()}>
        <div className="zen-deck-top">
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <span className={`zen-live-dot ${state.paused ? "is-paused" : ""}`.trim()} />
            <span className="t-compact" style={{ fontSize: 11.5 }}>
              {state.mode === "pomodoro"
                ? state.phase === "work"
                  ? `Session ${state.currentSession}/${state.pomoSessions}`
                  : state.phase === "long"
                  ? "Long break"
                  : "Short break"
                : state.paused
                ? "Zen paused"
                : "Zen focus"}
            </span>
          </div>

          <div className="tool-actions">
            <button
              type="button"
              className="noise-chip"
              onClick={() => onChange((p) => ({ ...p, noiseMenuOpen: !p.noiseMenuOpen }))}
            >
              <WaveSine size={11} weight="bold" />
              <span>{NOISE_LABELS[state.noise]}</span>
              <CaretDown size={10} weight="bold" />
            </button>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 24, height: 24 }}
              aria-label="Focus settings"
              onClick={() => onChange((p) => ({ ...p, settingsOpen: true }))}
            >
              <GearSix size={13} weight="bold" />
            </button>
          </div>
        </div>

        <div className="zen-running-stage">
          <div className="zen-ring-wrap" aria-hidden="true">
            <svg width="62" height="62" viewBox="0 0 62 62">
              <circle
                cx="31"
                cy="31"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.09)"
                strokeWidth="3.5"
              />
              <circle
                cx="31"
                cy="31"
                r={radius}
                fill="none"
                stroke="var(--island-accent)"
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeDasharray={circ}
                strokeDashoffset={offset}
                transform="rotate(-90 31 31)"
                style={{ transition: "stroke-dashoffset 0.5s ease" }}
              />
            </svg>
            <span className="zen-ring-pct tabular">{pct}%</span>
          </div>

          <div className="zen-running-center">
            <MistDigits
              value={formatMinutesSeconds(state.remainingSeconds)}
              className="zen-running-digits tabular"
            />
            {state.mode === "pomodoro" && (
              <span className="set-dots" aria-hidden="true">
                {Array.from({ length: state.pomoSessions }).map((_, idx) => {
                  const sNum = idx + 1;
                  const cls =
                    sNum < state.currentSession
                      ? "done"
                      : sNum === state.currentSession
                      ? "current"
                      : "";
                  return <span key={idx} className={`set-dot ${cls}`.trim()} />;
                })}
              </span>
            )}
          </div>

          <div className="zen-running-controls">
            <button
              type="button"
              className="island-button pill-active"
              style={{ width: 34, height: 34 }}
              aria-label={state.paused ? "Resume focus" : "Pause focus"}
              onClick={() => onChange((p) => ({ ...p, paused: !p.paused }))}
            >
              {state.paused ? <Play size={15} weight="fill" /> : <Pause size={15} weight="fill" />}
            </button>
            <div style={{ display: "flex", gap: 2 }}>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 24, height: 24 }}
                aria-label="Start the cycle over"
                title="Restart"
                onClick={startTimer}
              >
                <ArrowCounterClockwise size={13} weight="bold" />
              </button>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 24, height: 24 }}
                aria-label="Skip to the next stretch"
                title="Skip"
                onClick={skipStretch}
              >
                <FastForward size={13} weight="fill" />
              </button>
              <button
                type="button"
                className="island-button faint"
                style={{ width: 24, height: 24 }}
                aria-label="Stop"
                title="Stop"
                onClick={() =>
                  onChange((p) => ({
                    ...p,
                    running: false,
                    paused: false,
                    noiseMenuOpen: false,
                  }))
                }
              >
                <Stop size={13} weight="fill" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="zen-deck" onClick={(e) => e.stopPropagation()}>
      <div className="zen-deck-top">
        <div className="zen-mode-switch" role="tablist" aria-label="Focus mode">
          <button
            type="button"
            role="tab"
            aria-selected={state.mode === "zen"}
            className={`zen-mode-btn ${state.mode === "zen" ? "is-active" : ""}`.trim()}
            onClick={() => onChange((p) => ({ ...p, mode: "zen" }))}
          >
            Zen
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={state.mode === "pomodoro"}
            className={`zen-mode-btn ${state.mode === "pomodoro" ? "is-active" : ""}`.trim()}
            onClick={() => onChange((p) => ({ ...p, mode: "pomodoro" }))}
          >
            Pomodoro
          </button>
        </div>

        <div className="tool-actions">
          {mediaPlaying ? (
            <button
              type="button"
              className="noise-chip"
              style={{ color: "var(--island-amber)" }}
              title="Pause music to start Focus Timer"
              onClick={onPauseMedia}
            >
              Pause music
            </button>
          ) : (
            <button
              type="button"
              className="noise-chip"
              aria-expanded={state.noiseMenuOpen}
              onClick={() => onChange((p) => ({ ...p, noiseMenuOpen: !p.noiseMenuOpen }))}
            >
              <WaveSine size={11} weight="bold" />
              <span>{NOISE_LABELS[state.noise]}</span>
              <CaretDown size={10} weight="bold" />
            </button>
          )}
          <button
            type="button"
            className="island-button faint"
            style={{ width: 24, height: 24 }}
            aria-label="Focus settings"
            onClick={() => onChange((p) => ({ ...p, settingsOpen: true }))}
          >
            <GearSix size={13} weight="bold" />
          </button>
        </div>
      </div>

      {state.mode === "zen" ? (
        <div className="zen-setup-body">
          <div className="zen-dial-row">
            <button
              type="button"
              className="zen-step-btn"
              aria-label="5 minutes less"
              disabled={state.zenMinutes <= 5}
              onClick={() =>
                onChange((p) => ({ ...p, zenMinutes: Math.max(5, p.zenMinutes - 5) }))
              }
            >
              <Minus size={12} weight="bold" />
            </button>
            <div className="zen-dial-readout">
              <MistDigits value={String(state.zenMinutes)} className="zen-setup-digits tabular" />
              <span className="zen-unit">min</span>
            </div>
            <button
              type="button"
              className="zen-step-btn"
              aria-label="5 minutes more"
              disabled={state.zenMinutes >= 180}
              onClick={() =>
                onChange((p) => ({ ...p, zenMinutes: Math.min(180, p.zenMinutes + 5) }))
              }
            >
              <Plus size={12} weight="bold" />
            </button>
          </div>

          <button
            type="button"
            className={`zen-start-pill ${mediaPlaying ? "is-disabled" : ""}`.trim()}
            disabled={mediaPlaying}
            aria-label={mediaPlaying ? "Pause music before starting focus" : "Start Zen"}
            title={mediaPlaying ? "Pause music first" : "Start Focus"}
            onClick={startTimer}
          >
            <Play size={14} weight="fill" />
            <span>Start</span>
          </button>
        </div>
      ) : (
        <div className="zen-setup-body">
          <div className="zen-pomo-strip">
            {[
              { key: "pomoWork" as const, label: "Work", min: 5, max: 90 },
              { key: "pomoShort" as const, label: "Short", min: 1, max: 30 },
              { key: "pomoLong" as const, label: "Long", min: 5, max: 60 },
              { key: "pomoSessions" as const, label: "Sets", min: 1, max: 12 },
            ].map((field) => (
              <div key={field.key} className="zen-pomo-cell">
                <input
                  id={`pomo-${field.key}`}
                  type="number"
                  className="tabular"
                  min={field.min}
                  max={field.max}
                  value={state[field.key]}
                  onFocus={() => invoke("set_keyboard_focus", { enabled: true }).catch(() => {})}
                  onBlur={() => invoke("set_keyboard_focus", { enabled: false }).catch(() => {})}
                  onChange={(e) => {
                    const val = Math.max(field.min, Math.min(field.max, Number(e.target.value) || field.min));
                    onChange((p) => ({ ...p, [field.key]: val }));
                  }}
                />
                <label htmlFor={`pomo-${field.key}`}>{field.label}</label>
              </div>
            ))}
          </div>

          <button
            type="button"
            className={`zen-start-pill ${mediaPlaying ? "is-disabled" : ""}`.trim()}
            disabled={mediaPlaying}
            aria-label={mediaPlaying ? "Pause music before starting focus" : "Start Pomodoro"}
            title={mediaPlaying ? "Pause music first" : "Start Pomodoro"}
            onClick={startTimer}
          >
            <Play size={14} weight="fill" />
            <span>Go</span>
          </button>
        </div>
      )}

      {state.mode === "zen" && (
        <div className="zen-preset-rail">
          {ZEN_PRESETS.map((mins) => (
            <button
              key={mins}
              type="button"
              className={`zen-preset-chip tabular ${state.zenMinutes === mins ? "is-active" : ""}`.trim()}
              onClick={() => onChange((p) => ({ ...p, zenMinutes: mins }))}
            >
              {mins}m
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
