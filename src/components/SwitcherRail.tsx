import React from "react";

export const WIDGET_NAMES = [
  "Clock",
  "Now Playing",
  "Focus Timer",
  "Notes",
  "Inbox",
  "Clipboard",
  "Volume Mixer",
  "Gmail",
  "Google Calendar",
  "Antigravity",
] as const;

export type WidgetIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

interface SwitcherRailProps {
  activeIndex: WidgetIndex;
  onSelect: (index: WidgetIndex) => void;
  awake?: boolean;
}

export function SwitcherRail({ activeIndex, onSelect, awake = false }: SwitcherRailProps) {
  const handleWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    if (Math.abs(e.deltaY) < 4) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    const next = Math.max(0, Math.min(WIDGET_NAMES.length - 1, activeIndex + dir)) as WidgetIndex;
    if (next !== activeIndex) {
      onSelect(next);
    }
  };

  return (
    <nav
      className={`switcher ${awake ? "awake" : ""}`.trim()}
      aria-label="Island widgets"
      onWheel={handleWheel}
      onClick={(e) => e.stopPropagation()}
    >
      <span
        className="switcher-marker"
        style={{ transform: `translateY(${activeIndex * 10}px)` }}
        aria-hidden="true"
      />
      {WIDGET_NAMES.map((label, idx) => {
        const isCurrent = idx === activeIndex;
        return (
          <button
            key={label}
            type="button"
            className="switcher-dot"
            style={{ top: `${idx * 10}px` }}
            aria-label={label}
            aria-current={isCurrent ? "true" : undefined}
            title={label}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(idx as WidgetIndex);
            }}
          >
            <span className="switcher-dot-pip" />
          </button>
        );
      })}
    </nav>
  );
}
