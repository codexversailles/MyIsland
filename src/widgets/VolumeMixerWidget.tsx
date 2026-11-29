import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CaretDown,
  Check,
  Microphone,
  SpeakerHigh,
  SpeakerSlash,
  Waveform,
} from "@phosphor-icons/react";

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

function RotaryMasterKnob({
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
  // 27 radial ticks across -135 deg to +135 deg (step 10.3846 deg)
  const tickCount = 27;
  const pointerAngle = -135 + (clamped / 100) * 270;

  return (
    <svg
      width="80"
      height="68"
      viewBox="0 0 80 72"
      role="slider"
      tabIndex={0}
      aria-label="Master volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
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
        const next = Math.round(Math.max(0, Math.min(100, dragStartRef.current.startVal + dy * 0.9)));
        onChange(next);
      }}
      onPointerUp={() => {
        dragStartRef.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowRight") onChange(Math.min(100, clamped + 2));
        if (e.key === "ArrowDown" || e.key === "ArrowLeft") onChange(Math.max(0, clamped - 2));
      }}
    >
      <defs>
        <radialGradient id="knobFaceGrad" cx="38%" cy="30%" r="72%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.18)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0.05)" />
        </radialGradient>
      </defs>
      <g transform="translate(40, 38)">
        {Array.from({ length: tickCount }).map((_, idx) => {
          const deg = -135 + idx * (270 / (tickCount - 1));
          const lit = !muted && idx / (tickCount - 1) <= clamped / 100;
          return (
            <rect
              key={idx}
              x="-0.85"
              y="-34"
              width="1.7"
              height="4.4"
              rx="0.85"
              fill={lit ? "var(--island-accent)" : "var(--island-track)"}
              transform={`rotate(${deg.toFixed(2)})`}
            />
          );
        })}

        <circle
          cx="0"
          cy="0"
          r="25"
          fill="url(#knobFaceGrad)"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />
        <g transform={`rotate(${pointerAngle.toFixed(2)})`}>
          <rect
            x="-1.3"
            y="-21"
            width="2.6"
            height="9"
            rx="1.3"
            fill={muted ? "var(--island-muted)" : "var(--island-text)"}
          />
        </g>
      </g>
    </svg>
  );
}

function VerticalAppFader({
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
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const clamped = Math.max(0, Math.min(100, value));
  // Track runs y=6 (100%) to y=62 (0%)
  const handleY = 62 - (clamped / 100) * 56;

  const updateFromClientY = (clientY: number) => {
    const el = svgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const relY = clientY - rect.top;
    const ratio = 1 - (relY - 6) / 56;
    onChange(Math.round(Math.max(0, Math.min(100, ratio * 100))));
  };

  return (
    <svg
      ref={svgRef}
      width="32"
      height="68"
      viewBox="0 0 32 68"
      role="slider"
      tabIndex={0}
      aria-label={`${label} volume`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      style={{ touchAction: "none" }}
      onWheel={(e) => {
        e.stopPropagation();
        const step = e.deltaY < 0 ? 5 : -5;
        onChange(Math.max(0, Math.min(100, clamped + step)));
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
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
      {/* 11 pairs of side scale ticks */}
      {Array.from({ length: 11 }).map((_, idx) => {
        const y = 6 + idx * 5.6;
        return (
          <g key={idx}>
            <rect x="6" y={y} width="3" height="1" fill="rgba(255,255,255,0.18)" />
            <rect x="23" y={y} width="3" height="1" fill="rgba(255,255,255,0.18)" />
          </g>
        );
      })}
      {/* Center track */}
      <rect x="14.75" y="6" width="2.5" height="56" rx="1.25" fill="var(--island-track)" />
      {/* Active fill */}
      <rect
        x="14.75"
        y={handleY}
        width="2.5"
        height={Math.max(0, 62 - handleY)}
        rx="1.25"
        fill={muted ? "var(--island-muted)" : "var(--island-accent)"}
      />
      {/* 12x4 pill handle */}
      <rect
        x="10"
        y={handleY - 2}
        width="12"
        height="4"
        rx="2"
        fill={muted ? "var(--island-muted)" : "var(--island-text)"}
      />
    </svg>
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
    <div className="tool-view" onClick={(e) => e.stopPropagation()}>
      <div className="tool-header" style={{ justifyContent: "flex-end" }}>
        <div className="tool-actions">
          <button
            type="button"
            className="mixer-device-btn"
            aria-label="Choose audio device"
            onClick={() => setPickingDevice((v) => !v)}
          >
            <span className="clip">{snap.activeDeviceName || "Speakers"}</span>
            <CaretDown size={11} weight="bold" />
          </button>

          <button
            type="button"
            className={`island-button ${flow === "output" ? "" : "faint"}`.trim()}
            style={{ width: 26, height: 26 }}
            aria-label="Output"
            title="Output devices"
            onClick={() => {
              setFlow("output");
              setPickingDevice(false);
            }}
          >
            <SpeakerHigh size={14} weight="bold" />
          </button>

          <button
            type="button"
            className={`island-button ${flow === "input" ? "" : "faint"}`.trim()}
            style={{ width: 26, height: 26 }}
            aria-label="Input"
            title="Input microphones"
            onClick={() => {
              setFlow("input");
              setPickingDevice(false);
            }}
          >
            <Microphone size={14} weight="bold" />
          </button>
        </div>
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
        <div className="mixer-devices">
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
              <span className="clip">Use {dev.name}</span>
              {dev.isDefault && <Check size={13} weight="bold" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="mixer">
          <div className="mixer-master">
            <RotaryMasterKnob
              value={snap.masterVolume}
              muted={snap.masterMuted}
              onChange={handleMasterVol}
            />
            <div className="mixer-master-words">
              <button
                type="button"
                className="island-button"
                style={{ width: 28, height: 28 }}
                aria-label={snap.masterMuted ? "Unmute" : "Mute"}
                onClick={handleMasterMute}
              >
                {snap.masterMuted ? (
                  <SpeakerSlash size={14} weight="fill" color="var(--island-unread)" />
                ) : (
                  <SpeakerHigh size={14} weight="fill" />
                )}
              </button>
              <span className="tabular">{snap.masterVolume}</span>
            </div>
          </div>

          <div className="mixer-divider" />

          <div className="mixer-rack">
            {flow === "input" ? (
              <div className="t-subtitle" style={{ paddingLeft: 6 }}>
                Microphone input level set to {snap.masterVolume}%
              </div>
            ) : snap.channels.length === 0 ? (
              <div className="t-subtitle" style={{ paddingLeft: 6 }}>
                No active app audio streams
              </div>
            ) : (
              snap.channels.map((ch) => (
                <div key={ch.id} className="mixer-channel" title={`${ch.name}: ${ch.volume}%`}>
                  <VerticalAppFader
                    value={ch.volume}
                    muted={ch.muted}
                    label={ch.name}
                    onChange={(v) => handleChannelVol(ch.id, v)}
                  />
                  <button
                    type="button"
                    className="island-button"
                    style={{ width: 28, height: 28, opacity: ch.muted ? 0.38 : ch.isSystem ? 0.68 : 1 }}
                    aria-label={`${ch.muted ? "Unmute" : "Mute"} ${ch.name}`}
                    onClick={() => handleChannelMute(ch.id, ch.muted)}
                  >
                    {ch.iconDataUrl ? (
                      <img
                        src={ch.iconDataUrl}
                        alt=""
                        width={18}
                        height={18}
                        style={{ borderRadius: 4 }}
                      />
                    ) : (
                      <Waveform size={15} weight="bold" />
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
