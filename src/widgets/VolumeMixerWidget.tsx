import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CaretDown,
  Check,
  Microphone,
  MicrophoneSlash,
  SpeakerHigh,
  SpeakerSlash,
  Waveform,
} from "@phosphor-icons/react";
import "../styles/volume-minimal.css";

interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
  flow: "output" | "input";
}

interface MixerChannelInfo {
  id: string;
  name: string;
  volume: number;
  muted: boolean;
  peak: number;
  iconDataUrl: string | null;
  isSystem: boolean;
}

interface MixerSnapshot {
  flow: "output" | "input";
  activeDeviceId: string;
  activeDeviceName: string;
  masterVolume: number;
  masterMuted: boolean;
  masterPeak: number;
  devices: AudioDeviceInfo[];
  channels: MixerChannelInfo[];
}

function MinimalRotaryKnob({
  value,
  muted,
  onChange,
}: {
  value: number;
  muted: boolean;
  onChange: (nextVal: number) => void;
}) {
  const dragStartRef = useRef<{ y: number; startVal: number } | null>(null);
  const clamped = Math.max(0, Math.min(100, value));
  const tickCount = 15;
  const pointerAngle = -135 + (clamped / 100) * 270;

  return (
    <svg
      width="72"
      height="66"
      viewBox="0 0 72 66"
      role="slider"
      tabIndex={0}
      aria-label="Master volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      className="vol-min-knob-svg"
      style={{ touchAction: "none" }}
      onWheel={(e) => {
        e.stopPropagation();
        const step = e.deltaY < 0 ? 4 : -4;
        onChange(Math.max(0, Math.min(100, clamped + step)));
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
        dragStartRef.current = { y: e.clientY, startVal: clamped };
      }}
      onPointerMove={(e) => {
        if (!dragStartRef.current) return;
        const dy = dragStartRef.current.y - e.clientY;
        const next = Math.round(
          Math.max(0, Math.min(100, dragStartRef.current.startVal + dy * 0.9))
        );
        onChange(next);
      }}
      onPointerUp={() => {
        dragStartRef.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowRight") {
          e.preventDefault();
          onChange(Math.min(100, clamped + 2));
        }
        if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
          e.preventDefault();
          onChange(Math.max(0, clamped - 2));
        }
      }}
    >
      <defs>
        <radialGradient id="volMinKnobMatte" cx="38%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#2f3239" />
          <stop offset="58%" stopColor="#202228" />
          <stop offset="100%" stopColor="#17191d" />
        </radialGradient>
        <filter id="volMinKnobShadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow
            dx="0"
            dy="2.5"
            stdDeviation="2.4"
            floodColor="#000000"
            floodOpacity="0.62"
          />
        </filter>
      </defs>

      <g transform="translate(36, 35)">
        {/* Minimal radial tick marks */}
        {Array.from({ length: tickCount }).map((_, idx) => {
          const deg = -135 + idx * (270 / (tickCount - 1));
          const ratio = idx / (tickCount - 1);
          const lit = !muted && clamped > 0 && ratio <= clamped / 100;
          return (
            <rect
              key={idx}
              x="-0.65"
              y="-31"
              width="1.3"
              height="3.2"
              rx="0.65"
              fill={lit ? "#7cb4ff" : "rgba(255,255,255,0.14)"}
              transform={`rotate(${deg.toFixed(2)})`}
            />
          );
        })}

        {/* Soft recessed dark matte well (zero border/stroke) */}
        <circle cx="0" cy="0" r="23.5" fill="#0c0d10" />

        {/* Matte tactile rotary dial */}
        <g filter="url(#volMinKnobShadow)">
          <circle cx="0" cy="0" r="20" fill="url(#volMinKnobMatte)" />
        </g>

        {/* Single crisp indicator line */}
        <g transform={`rotate(${pointerAngle.toFixed(2)})`}>
          <rect
            x="-1"
            y="-16.5"
            width="2"
            height="7"
            rx="1"
            fill={muted ? "#ff6961" : "rgba(245,245,247,0.92)"}
          />
        </g>
      </g>
    </svg>
  );
}

function MinimalVerticalFader({
  value,
  muted,
  label,
  onChange,
}: {
  value: number;
  muted: boolean;
  label: string;
  onChange: (nextVal: number) => void;
}) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const clamped = Math.max(0, Math.min(100, value));
  const capOffset = (clamped / 100) * 9;

  const updateFromClientY = (clientY: number) => {
    const el = slotRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = 1 - (clientY - rect.top) / Math.max(1, rect.height);
    onChange(Math.round(Math.max(0, Math.min(100, ratio * 100))));
  };

  return (
    <div
      ref={slotRef}
      role="slider"
      tabIndex={0}
      aria-label={`${label} volume`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      className={`vol-min-fader ${muted ? "is-muted" : ""}`.trim()}
      onWheel={(e) => {
        e.stopPropagation();
        const step = e.deltaY < 0 ? 5 : -5;
        onChange(Math.max(0, Math.min(100, clamped + step)));
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        draggingRef.current = true;
        updateFromClientY(e.clientY);
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current) return;
        updateFromClientY(e.clientY);
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowRight") {
          e.preventDefault();
          onChange(Math.min(100, clamped + 4));
        } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
          e.preventDefault();
          onChange(Math.max(0, clamped - 4));
        }
      }}
    >
      <div className="vol-min-fader-slot">
        <div className="vol-min-fader-fill" style={{ height: `${clamped}%` }} />
      </div>
      <div
        className="vol-min-fader-cap"
        style={{ bottom: `calc(${clamped}% - ${capOffset.toFixed(2)}px)` }}
      >
        <span className="vol-min-fader-notch" />
      </div>
    </div>
  );
}

export function VolumeMixerWidget() {
  const [flow, setFlow] = useState<"output" | "input">("output");
  const [pickingDevice, setPickingDevice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snap, setSnap] = useState<MixerSnapshot>({
    flow: "output",
    activeDeviceId: "",
    activeDeviceName: "Speakers",
    masterVolume: 72,
    masterMuted: false,
    masterPeak: 0,
    devices: [],
    channels: [],
  });

  const refresh = (targetFlow = flow) => {
    invoke<MixerSnapshot>("get_mixer_state", { flow: targetFlow })
      .then((data) => {
        setSnap(data);
        setLoading(false);
        setErrorMsg(null);
      })
      .catch((err) => {
        setLoading(false);
        setErrorMsg(String(err));
      });
  };

  useEffect(() => {
    refresh(flow);
    const id = window.setInterval(() => refresh(flow), 900);
    return () => window.clearInterval(id);
  }, [flow]);

  const handleMasterVol = (val: number) => {
    setSnap((p) => ({ ...p, masterVolume: val }));
    invoke("set_master_audio_volume", { flow, volume: val }).catch(() => {});
  };

  const handleMasterMute = () => {
    const nextMuted = !snap.masterMuted;
    setSnap((p) => ({ ...p, masterMuted: nextMuted }));
    invoke("set_master_audio_mute", { flow, muted: nextMuted }).catch(() => {});
  };

  const handleChannelVol = (channelId: string, val: number) => {
    setSnap((p) => ({
      ...p,
      channels: p.channels.map((c) => (c.id === channelId ? { ...c, volume: val } : c)),
    }));
    invoke("set_app_channel_audio", { channelId, volume: val, muted: null }).catch(() => {});
  };

  const handleChannelMute = (channelId: string, currMuted: boolean) => {
    const nextMuted = !currMuted;
    setSnap((p) => ({
      ...p,
      channels: p.channels.map((c) => (c.id === channelId ? { ...c, muted: nextMuted } : c)),
    }));
    invoke("set_app_channel_audio", { channelId, volume: null, muted: nextMuted }).catch(() => {});
  };

  return (
    <div className="tool-view mixer vol-min-mixer" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header">
        <div className="vol-min-flow" role="tablist" aria-label="Audio direction">
          <button
            type="button"
            role="tab"
            aria-selected={flow === "output"}
            className={`vol-min-flow-btn ${flow === "output" ? "is-active" : ""}`.trim()}
            onClick={() => {
              setFlow("output");
              setPickingDevice(false);
            }}
          >
            <SpeakerHigh size={11} weight="bold" />
            <span>Out</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={flow === "input"}
            className={`vol-min-flow-btn ${flow === "input" ? "is-active" : ""}`.trim()}
            onClick={() => {
              setFlow("input");
              setPickingDevice(false);
            }}
          >
            <Microphone size={11} weight="bold" />
            <span>In</span>
          </button>
        </div>

        <button
          type="button"
          className={`vol-min-device-pill ${pickingDevice ? "is-open" : ""}`.trim()}
          aria-label="Choose audio device"
          onClick={() => setPickingDevice((v) => !v)}
        >
          <span className="clip">{snap.activeDeviceName || "Speakers"}</span>
          <CaretDown size={10} weight="bold" />
        </button>
      </div>

      {loading ? (
        <div className="state-banner">Loading audio devices…</div>
      ) : errorMsg ? (
        <div className="state-banner">
          <span>Could not read Windows audio mixer.</span>
          <button
            type="button"
            className="noise-chip"
            onClick={() => {
              setLoading(true);
              refresh(flow);
            }}
          >
            Retry
          </button>
        </div>
      ) : pickingDevice ? (
        <div className="mixer-devices tool-scroll">
          {snap.devices.map((dev) => (
            <button
              key={dev.id}
              type="button"
              className="island-menu-item"
              onClick={() => {
                invoke("switch_audio_device", { deviceId: dev.id })
                  .then(() => {
                    setPickingDevice(false);
                    refresh(flow);
                  })
                  .catch(() => setPickingDevice(false));
              }}
            >
              <span className="clip">{dev.name}</span>
              {dev.isDefault && <Check size={12} weight="bold" color="var(--island-accent)" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="vol-min-deck">
          <div className="vol-min-master-bay">
            <MinimalRotaryKnob
              value={snap.masterVolume}
              muted={snap.masterMuted}
              onChange={handleMasterVol}
            />
            <div className="vol-min-master-footer">
              <button
                type="button"
                className={`vol-min-mute-btn ${snap.masterMuted ? "is-muted" : ""}`.trim()}
                aria-label={snap.masterMuted ? "Unmute" : "Mute"}
                onClick={handleMasterMute}
              >
                {flow === "input" ? (
                  snap.masterMuted ? (
                    <MicrophoneSlash size={11} weight="fill" />
                  ) : (
                    <Microphone size={11} weight="fill" />
                  )
                ) : snap.masterMuted ? (
                  <SpeakerSlash size={11} weight="fill" />
                ) : (
                  <SpeakerHigh size={11} weight="fill" />
                )}
              </button>
              <span
                className={`vol-min-readout tabular ${snap.masterMuted ? "is-muted" : ""}`.trim()}
              >
                {String(snap.masterVolume).padStart(2, "0")}
              </span>
            </div>
          </div>

          <div className="vol-min-fader-bay interactive-surface">
            {flow === "input" ? (
              <div className="vol-min-empty">Mic gain · {snap.masterVolume}%</div>
            ) : snap.channels.length === 0 ? (
              <div className="vol-min-empty">No active app channels</div>
            ) : (
              snap.channels.map((ch) => (
                <div key={ch.id} className="vol-min-channel" title={`${ch.name}: ${ch.volume}%`}>
                  <MinimalVerticalFader
                    value={ch.volume}
                    muted={ch.muted}
                    label={ch.name}
                    onChange={(v) => handleChannelVol(ch.id, v)}
                  />
                  <button
                    type="button"
                    className={`vol-min-ch-btn ${ch.muted ? "is-muted" : ""}`.trim()}
                    aria-label={`${ch.muted ? "Unmute" : "Mute"} ${ch.name}`}
                    onClick={() => handleChannelMute(ch.id, ch.muted)}
                  >
                    {ch.iconDataUrl ? (
                      <img
                        src={ch.iconDataUrl}
                        alt=""
                        width={14}
                        height={14}
                        style={{ borderRadius: 3 }}
                      />
                    ) : (
                      <Waveform size={12} weight="bold" />
                    )}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
