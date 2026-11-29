import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GearSix, Check, ArrowLeft, Sun, MoonStars } from "@phosphor-icons/react";
import { MistDigits } from "../components/MistDigits";

export interface WorldCity {
  label: string;
  timeZone: string;
}

export interface ClockConfig {
  use24Hour: boolean;
  showSeconds: boolean;
  selectedIndex: number;
  cities: WorldCity[];
}

const DEFAULT_CITIES: WorldCity[] = [
  { label: "Manila", timeZone: "Asia/Manila" },
  { label: "London", timeZone: "Europe/London" },
  { label: "New York", timeZone: "America/New_York" },
  { label: "Tokyo", timeZone: "Asia/Tokyo" },
];

const CITY_CATALOG: WorldCity[] = [
  { label: "Manila", timeZone: "Asia/Manila" },
  { label: "London", timeZone: "Europe/London" },
  { label: "New York", timeZone: "America/New_York" },
  { label: "Tokyo", timeZone: "Asia/Tokyo" },
  { label: "San Francisco", timeZone: "America/Los_Angeles" },
  { label: "Singapore", timeZone: "Asia/Singapore" },
  { label: "Sydney", timeZone: "Australia/Sydney" },
  { label: "Berlin", timeZone: "Europe/Berlin" },
  { label: "Dubai", timeZone: "Asia/Dubai" },
  { label: "Seoul", timeZone: "Asia/Seoul" },
];

function computeZoneLabel(city: WorldCity, now: Date): {
  dateText: string;
  timeDigits: string;
  meridiem: string;
  zoneText: string;
} {
  const dateText = new Intl.DateTimeFormat("en-US", {
    timeZone: city.timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);

  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: city.timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(now);
  const rawOffset = offsetParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const utcLabel = rawOffset === "GMT" ? "UTC+0" : rawOffset.replace("GMT", "UTC").replace("-", "−");

  return {
    dateText,
    timeDigits: "",
    meridiem: "",
    zoneText: `${city.label} · ${utcLabel}`,
  };
}

function formatClockTime(now: Date, tz: string, use24Hour: boolean, showSeconds: boolean) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    second: showSeconds ? "2-digit" : undefined,
    hour12: !use24Hour,
  }).formatToParts(now);

  const hour = parts.find((p) => p.type === "hour")?.value ?? "12";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  const second = parts.find((p) => p.type === "second")?.value;
  const dayPeriod = parts.find((p) => p.type === "dayPeriod")?.value?.toUpperCase() ?? "";

  const digits = showSeconds && second ? `${hour}:${minute}:${second}` : `${hour}:${minute}`;
  return { digits, meridiem: use24Hour ? "" : dayPeriod };
}

export function ClockWidget() {
  const [config, setConfig] = useState<ClockConfig>({
    use24Hour: false,
    showSeconds: false,
    selectedIndex: 0,
    cities: DEFAULT_CITIES,
  });
  const [now, setNow] = useState(() => new Date());
  const [editingSettings, setEditingSettings] = useState(false);

  useEffect(() => {
    invoke<ClockConfig | null>("get_kv_setting", { key: "clock_config" })
      .then((saved) => {
        if (saved && Array.isArray(saved.cities) && saved.cities.length === 4) {
          setConfig(saved);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let timerId: number;
    const scheduleTick = () => {
      setNow(new Date());
      const delay = 1000 - (Date.now() % 1000);
      timerId = window.setTimeout(scheduleTick, delay);
    };
    scheduleTick();
    return () => window.clearTimeout(timerId);
  }, []);

  const updateConfig = (next: ClockConfig) => {
    setConfig(next);
    invoke("set_kv_setting", { key: "clock_config", value: next }).catch(() => {});
  };

  if (editingSettings) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="island-button"
              style={{ width: 24, height: 24 }}
              aria-label="Back to clock"
              onClick={() => setEditingSettings(false)}
            >
              <ArrowLeft size={14} weight="bold" />
            </button>
            <span className="t-compact">Clock settings</span>
          </div>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className={`inbox-filter-btn`}
              aria-pressed={config.use24Hour}
              onClick={() => updateConfig({ ...config, use24Hour: !config.use24Hour })}
            >
              24-hour
            </button>
            <button
              type="button"
              className={`inbox-filter-btn`}
              aria-pressed={config.showSeconds}
              onClick={() => updateConfig({ ...config, showSeconds: !config.showSeconds })}
            >
              Seconds
            </button>
          </div>
        </div>
        <div className="tool-scroll" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
          {CITY_CATALOG.map((candidate) => {
            const inListIdx = config.cities.findIndex((c) => c.timeZone === candidate.timeZone);
            const active = inListIdx !== -1;
            return (
              <button
                key={candidate.timeZone}
                type="button"
                className="island-menu-item"
                style={{ background: active ? "var(--island-card)" : "transparent" }}
                onClick={() => {
                  if (active) return;
                  const updatedCities = [...config.cities];
                  updatedCities[config.selectedIndex] = candidate;
                  updateConfig({ ...config, cities: updatedCities });
                }}
              >
                <span>{candidate.label}</span>
                {active && <Check size={12} weight="bold" />}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const activeCity = config.cities[config.selectedIndex] ?? DEFAULT_CITIES[0];
  const meta = computeZoneLabel(activeCity, now);
  const { digits, meridiem } = formatClockTime(
    now,
    activeCity.timeZone,
    config.use24Hour,
    config.showSeconds
  );
  const hour24 = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: activeCity.timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(now)
  );
  const isDaytime = hour24 >= 6 && hour24 < 18;
  const secProgress = ((now.getSeconds() + now.getMilliseconds() / 1000) / 60) * 100;

  return (
    <div className="clock-view" onClick={(e) => e.stopPropagation()}>
      <div className="clock-part">
        <div className="t-date clip">{meta.dateText}</div>
        <div className="clock-time-row">
          <MistDigits
            value={digits}
            className="t-big-time tabular"
          />
          {meridiem && <span className="t-meridiem">{meridiem}</span>}
        </div>
        <div className="clock-sec-track" aria-hidden="true">
          <span className="clock-sec-fill" style={{ width: `${secProgress.toFixed(1)}%` }} />
        </div>
        <div className="clock-zone-pill">
          {isDaytime ? (
            <Sun size={11} weight="fill" color="var(--island-amber)" />
          ) : (
            <MoonStars size={11} weight="fill" color="var(--island-accent)" />
          )}
          <span className="t-zone clip">{meta.zoneText}</span>
        </div>
      </div>

      <div className="clock-side">
        <div className="clock-places" role="tablist" aria-label="World clock places">
          <span
            className="clock-marker"
            style={{ transform: `translateY(${7.5 + config.selectedIndex * 20}px)` }}
            aria-hidden="true"
          />
          {config.cities.map((city, idx) => (
            <button
              key={city.timeZone}
              type="button"
              role="tab"
              aria-selected={idx === config.selectedIndex}
              className={`clock-place ${idx === config.selectedIndex ? "chosen" : ""}`.trim()}
              onClick={() => updateConfig({ ...config, selectedIndex: idx })}
            >
              {city.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="island-button faint"
          style={{ width: 26, height: 26 }}
          aria-label="Clock settings: time format, seconds, zone and places"
          title="Clock settings"
          onClick={() => setEditingSettings(true)}
        >
          <GearSix size={14} weight="bold" />
        </button>
      </div>
    </div>
  );
}
