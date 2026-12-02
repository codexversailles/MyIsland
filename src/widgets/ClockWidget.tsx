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

function getTimeZoneOffsetMinutes(timeZone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(now);
  const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const match = raw.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
  if (!match) return 0;
  const sign = match[1] === "+" ? 1 : -1;
  const h = Number(match[2] || 0);
  const m = Number(match[3] || 0);
  return sign * (h * 60 + m);
}

function computeClockMeta(city: WorldCity, now: Date) {
  const shortDate = new Intl.DateTimeFormat("en-US", {
    timeZone: city.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);

  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: city.timeZone,
    timeZoneName: "shortOffset",
  }).formatToParts(now);
  const rawOffset = offsetParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const utcLabel = rawOffset === "GMT" ? "UTC+0" : rawOffset.replace("GMT", "UTC").replace("-", "−");

  const localOffsetMin = -now.getTimezoneOffset();
  const cityOffsetMin = getTimeZoneOffsetMinutes(city.timeZone, now);
  const diffHours = (cityOffsetMin - localOffsetMin) / 60;
  const relLabel =
    Math.abs(diffHours) < 0.05
      ? "Local"
      : `${diffHours > 0 ? "+" : "−"}${Number.isInteger(Math.abs(diffHours)) ? Math.abs(diffHours) : Math.abs(diffHours).toFixed(1)}h`;

  const hour24 = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: city.timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(now)
  );
  const isDaytime = hour24 >= 6 && hour24 < 18;

  return { shortDate, utcLabel, relLabel, isDaytime };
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

const DEFAULT_CLOCK_CONFIG: ClockConfig = {
  use24Hour: false,
  showSeconds: false,
  selectedIndex: 0,
  cities: DEFAULT_CITIES,
};

let cachedClockConfig: ClockConfig | null = null;

function isSameClockConfig(a: ClockConfig, b: ClockConfig): boolean {
  if (
    a.use24Hour !== b.use24Hour ||
    a.showSeconds !== b.showSeconds ||
    a.selectedIndex !== b.selectedIndex ||
    a.cities.length !== b.cities.length
  ) {
    return false;
  }
  return a.cities.every(
    (c, i) => c.label === b.cities[i].label && c.timeZone === b.cities[i].timeZone
  );
}

export function ClockWidget() {
  const [config, setConfig] = useState<ClockConfig>(
    () => cachedClockConfig ?? DEFAULT_CLOCK_CONFIG
  );
  const [now, setNow] = useState(() => new Date());
  const [editingSettings, setEditingSettings] = useState(false);

  useEffect(() => {
    let cancelled = false;
    invoke<ClockConfig | null>("get_kv_setting", { key: "clock_config" })
      .then((saved) => {
        if (cancelled) return;
        if (saved && Array.isArray(saved.cities) && saved.cities.length === 4) {
          cachedClockConfig = saved;
          setConfig((prev) => (isSameClockConfig(prev, saved) ? prev : saved));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let timerId: number;
    const scheduleNext = () => {
      const delay = Math.max(50, 1000 - (Date.now() % 1000));
      timerId = window.setTimeout(() => {
        setNow(new Date());
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => window.clearTimeout(timerId);
  }, []);

  const updateConfig = (next: ClockConfig) => {
    cachedClockConfig = next;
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
              className="inbox-filter-btn"
              aria-pressed={config.use24Hour}
              onClick={() => updateConfig({ ...config, use24Hour: !config.use24Hour })}
            >
              24-hour
            </button>
            <button
              type="button"
              className="inbox-filter-btn"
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
  const meta = computeClockMeta(activeCity, now);
  const { digits, meridiem } = formatClockTime(
    now,
    activeCity.timeZone,
    config.use24Hour,
    config.showSeconds
  );

  return (
    <div className="clock-deck" onClick={(e) => e.stopPropagation()}>
      <div className="clock-deck-bar">
        <div className="clock-city-rail" role="tablist" aria-label="World clock places">
          {config.cities.map((city, idx) => (
            <button
              key={city.timeZone}
              type="button"
              role="tab"
              aria-selected={idx === config.selectedIndex}
              className={`clock-city-tab ${idx === config.selectedIndex ? "is-active" : ""}`.trim()}
              onClick={() => updateConfig({ ...config, selectedIndex: idx })}
            >
              {city.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="island-button faint"
          style={{ width: 24, height: 24, flexShrink: 0 }}
          aria-label="Clock settings: time format, seconds, zone and places"
          title="Clock settings"
          onClick={() => setEditingSettings(true)}
        >
          <GearSix size={13} weight="bold" />
        </button>
      </div>

      <div className="clock-deck-stage">
        <div className="clock-hero-block">
          <MistDigits
            value={digits}
            className={`clock-hero-digits tabular ${config.showSeconds ? "has-sec" : ""}`.trim()}
          />
          {meridiem && <span className="clock-hero-meridiem">{meridiem}</span>}
        </div>

        <div className="clock-meta-col">
          <div className="clock-daylight-row">
            {meta.isDaytime ? (
              <Sun size={13} weight="fill" color="var(--island-amber)" />
            ) : (
              <MoonStars size={13} weight="fill" color="var(--island-accent)" />
            )}
            <span className="clock-rel-tag">{meta.relLabel}</span>
          </div>
          <div className="clock-date-line clip">{meta.shortDate}</div>
          <div className="clock-utc-line">{meta.utcLabel}</div>
        </div>
      </div>
    </div>
  );
}
