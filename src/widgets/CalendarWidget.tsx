import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowSquareOut,
  ArrowsClockwise,
  CalendarBlank,
  MapPin,
  VideoCamera,
} from "@phosphor-icons/react";
import { GoogleAuthStatus } from "./GmailWidget";

interface CalendarEvent {
  id: string;
  summary: string;
  startIso: string;
  endIso: string;
  dayKey: string; // YYYY-MM-DD
  allDay: boolean;
  location: string | null;
  htmlLink: string | null;
  meetLink: string | null;
}

interface CalendarWidgetProps {
  auth: GoogleAuthStatus;
  onOpenConnect: () => void;
}

function toLocalDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatStartEnd(ev: CalendarEvent): { start: string; end: string } {
  if (ev.allDay) return { start: "All day", end: "" };
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
    return {
      start: fmt.format(new Date(ev.startIso)),
      end: fmt.format(new Date(ev.endIso)),
    };
  } catch {
    return { start: "", end: "" };
  }
}

function friendlyCalendarError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("insufficient") || lower.includes("scope")) {
    return "Calendar permission was not ticked. Sign out in Gmail and check Select all.";
  }
  if (lower.includes("accessnotconfigured") || lower.includes("not been used in project")) {
    return "Enable Google Calendar API in Google Cloud Console -> Library.";
  }
  return raw.length > 110 ? `${raw.slice(0, 110)}…` : raw;
}

export function CalendarWidget({ auth, onOpenConnect }: CalendarWidgetProps) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string>("WEEK");

  const weekDays = useMemo(() => {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }).map((_, offset) => {
      const d = new Date(base);
      d.setDate(base.getDate() + offset);
      return {
        key: toLocalDayKey(d),
        isToday: offset === 0,
        isTomorrow: offset === 1,
        shortDay: new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(d).slice(0, 2),
        dayNum: d.getDate(),
        fullLabel: new Intl.DateTimeFormat("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
        }).format(d),
      };
    });
  }, []);

  const loadWeek = () => {
    if (!auth.connected) return;
    setLoading(true);
    setErrorMsg(null);
    invoke<CalendarEvent[]>("get_google_calendar_week")
      .then((list) => {
        setEvents(list);
        setLoading(false);
      })
      .catch((err) => {
        setErrorMsg(friendlyCalendarError(String(err)));
        setLoading(false);
      });
  };

  useEffect(() => {
    if (auth.connected) {
      loadWeek();
    }
  }, [auth.connected]);

  if (!auth.connected) {
    return (
      <div className="tool-view" onClick={(e) => e.stopPropagation()}>
        <div className="tool-header">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <CalendarBlank size={14} weight="fill" />
            <span className="t-compact">Calendar</span>
          </div>
        </div>
        <div className="state-banner">
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: "rgba(110, 168, 254, 0.16)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <CalendarBlank size={18} weight="fill" color="var(--island-accent)" />
          </div>
          <div className="t-compact">Preview your week</div>
          <div className="t-subtitle" style={{ maxWidth: 245 }}>
            Sign in with Google to view your upcoming schedules and plans.
          </div>
          <button
            type="button"
            className="noise-chip"
            style={{
              background: "var(--island-toggle-on)",
              color: "var(--island-toggle-on-text)",
              marginTop: 2,
              padding: "0 12px",
              height: 25,
            }}
            onClick={onOpenConnect}
          >
            Connect Gmail
          </button>
        </div>
      </div>
    );
  }

  const eventCountByDay = new Map<string, number>();
  for (const ev of events) {
    eventCountByDay.set(ev.dayKey, (eventCountByDay.get(ev.dayKey) || 0) + 1);
  }

  const filteredEvents =
    selectedDay === "WEEK" ? events : events.filter((e) => e.dayKey === selectedDay);

  const groupedByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of filteredEvents) {
      const list = map.get(ev.dayKey) ?? [];
      list.push(ev);
      map.set(ev.dayKey, list);
    }
    return Array.from(map.entries());
  }, [filteredEvents]);

  const activeDayMeta = weekDays.find((d) => d.key === selectedDay);

  return (
    <div className="tool-view" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
      <div className="tool-header" style={{ minHeight: 22 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <CalendarBlank size={13} weight="fill" color="var(--island-accent)" />
          <span className="t-compact clip">
            {selectedDay === "WEEK"
              ? "This Week"
              : activeDayMeta?.isToday
              ? `Today · ${activeDayMeta.fullLabel}`
              : activeDayMeta?.fullLabel || "Schedule"}
          </span>
        </div>

        <div className="tool-actions">
          <button
            type="button"
            className="noise-chip"
            style={{
              height: 20,
              padding: "0 7px",
              fontSize: 10,
              background: selectedDay === "WEEK" ? "var(--island-toggle-on)" : "var(--island-card)",
              color: selectedDay === "WEEK" ? "var(--island-toggle-on-text)" : "var(--island-text)",
            }}
            onClick={() => setSelectedDay("WEEK")}
          >
            Week ({events.length})
          </button>
          <button
            type="button"
            className="island-button faint"
            style={{ width: 22, height: 22 }}
            aria-label="Refresh calendar"
            title="Refresh"
            onClick={loadWeek}
          >
            <ArrowsClockwise size={12} weight="bold" className={loading ? "is-spinning" : ""} />
          </button>
          <button
            type="button"
            className="island-button faint"
            style={{ width: 22, height: 22 }}
            aria-label="Open Google Calendar"
            title="Open Google Calendar"
            onClick={() => {
              invoke("open_external_url", { url: "https://calendar.google.com" }).catch(() => {});
            }}
          >
            <ArrowSquareOut size={12} weight="bold" />
          </button>
        </div>
      </div>

      {/* 7-Day Interactive Week Strip */}
      <div className="cal-week-strip" role="tablist" aria-label="Days of the week">
        {weekDays.map((day) => {
          const count = Math.min(3, eventCountByDay.get(day.key) || 0);
          return (
            <button
              key={day.key}
              type="button"
              role="tab"
              aria-selected={selectedDay === day.key}
              className={`cal-day-pill ${day.isToday ? "is-today" : ""} ${selectedDay === day.key ? "active" : ""}`.trim()}
              onClick={() => setSelectedDay(selectedDay === day.key ? "WEEK" : day.key)}
            >
              <span className="cal-day-lbl">{day.shortDay}</span>
              <span className="cal-day-num tabular">{day.dayNum}</span>
              {count > 0 && (
                <span className="cal-day-dots" aria-hidden="true">
                  {Array.from({ length: count }).map((_, i) => (
                    <span key={i} className="cal-day-dot" />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="tool-scroll">
        {loading && events.length === 0 ? (
          <div className="gmail-list">
            {[0, 1].map((i) => (
              <div key={i} className="cal-event-card" style={{ pointerEvents: "none" }}>
                <div className="skeleton-block" style={{ width: 3, height: 24 }} />
                <div className="skeleton-block" style={{ width: 42, height: 10 }} />
                <div className="skeleton-block" style={{ width: "80%", height: 11 }} />
                <span />
              </div>
            ))}
          </div>
        ) : errorMsg ? (
          <div className="state-banner">
            <span style={{ color: "var(--island-amber)", maxWidth: 265 }}>{errorMsg}</span>
            <button type="button" className="noise-chip" onClick={loadWeek}>
              Retry
            </button>
          </div>
        ) : groupedByDay.length === 0 ? (
          <div className="state-banner">
            <span>{selectedDay === "WEEK" ? "No plans this week" : "Clear day — no events"}</span>
          </div>
        ) : (
          <div className="gmail-list">
            {groupedByDay.map(([dayKey, dayEvents]) => {
              const meta = weekDays.find((d) => d.key === dayKey);
              const heading = meta?.isToday
                ? "Today"
                : meta?.isTomorrow
                ? "Tomorrow"
                : meta?.fullLabel || dayKey;

              return (
                <div key={dayKey} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  {selectedDay === "WEEK" && <div className="cal-group-label">{heading}</div>}
                  {dayEvents.map((ev) => {
                    const { start, end } = formatStartEnd(ev);
                    return (
                      <button
                        key={`${ev.id}-${ev.startIso}`}
                        type="button"
                        className="cal-event-card"
                        onClick={() => {
                          const target = ev.meetLink || ev.htmlLink;
                          if (target) {
                            invoke("open_external_url", { url: target }).catch(() => {});
                          }
                        }}
                      >
                        <span className={`cal-event-bar ${ev.allDay ? "all-day" : ""}`.trim()} />
                        <span className="cal-time-col tabular">
                          <span style={{ color: "var(--island-text)", fontWeight: 600 }}>{start}</span>
                          {end && <span style={{ fontSize: 9.5 }}>{end}</span>}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="t-compact clip" style={{ fontSize: 11.5 }}>
                            {ev.summary}
                          </div>
                          {ev.location && (
                            <div
                              className="t-subtitle clip"
                              style={{ fontSize: 10, display: "flex", alignItems: "center", gap: 3 }}
                            >
                              <MapPin size={10} weight="bold" />
                              <span className="clip">{ev.location}</span>
                            </div>
                          )}
                        </div>
                        {ev.meetLink ? (
                          <span className="cal-meet-pill">
                            <VideoCamera size={11} weight="fill" />
                            <span>Meet</span>
                          </span>
                        ) : (
                          <span />
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
