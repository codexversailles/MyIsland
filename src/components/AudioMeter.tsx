import { useEffect, useState } from "react";

interface AudioMeterProps {
  bars?: 3 | 5;
  size?: "compact" | "expanded";
  active: boolean;
  level?: number; // 0..1 live audio energy from WASAPI
}

const PHASE_OFFSETS_5 = [0.0, 1.3, 2.4, 3.7, 4.9];
const PHASE_OFFSETS_3 = [0.0, 1.8, 3.4];

export function AudioMeter({
  bars = 5,
  size = "expanded",
  active,
  level = 0.55,
}: AudioMeterProps) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      setTick((t) => (t + 1) % 1000);
    }, 90);
    return () => window.clearInterval(id);
  }, [active]);

  const heightPx = size === "compact" ? 14 : 20;
  const barWidth = size === "compact" ? 2 : 3;
  const gap = size === "compact" ? 2 : 3;
  const phases = bars === 3 ? PHASE_OFFSETS_3 : PHASE_OFFSETS_5;

  return (
    <span
      className="audio-meter"
      style={{ height: `${heightPx}px`, gap: `${gap}px` }}
      aria-hidden="true"
    >
      {phases.map((phase, idx) => {
        let ratio = 0.16;
        if (active) {
          const baseEnergy = Math.max(0.28, Math.min(1, level));
          const wave = 0.5 + 0.5 * Math.sin(tick * 0.65 + phase + idx * 0.7);
          ratio = Math.max(0.2, Math.min(1, baseEnergy * (0.42 + 0.58 * wave)));
        }
        const insetPct = ((1 - ratio) * 50).toFixed(1);
        return (
          <span
            key={idx}
            className="audio-meter-bar"
            style={{
              width: `${barWidth}px`,
              height: `${heightPx}px`,
              clipPath: `inset(${insetPct}% 0 ${insetPct}% 0 round 1px)`,
              opacity: active ? 1 : 0.35,
            }}
          />
        );
      })}
    </span>
  );
}
