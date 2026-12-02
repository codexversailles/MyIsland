import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  MusicNote,
  Pause,
  Play,
  Repeat,
  RepeatOnce,
  Shuffle,
  SkipBack,
  SkipForward,
} from "@phosphor-icons/react";
import { AudioMeter } from "../components/AudioMeter";

export interface MediaSnapshot {
  hasSession: boolean;
  sourceType: string;
  sourceApp: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
  playing: boolean;
  elapsedSec: number;
  durationSec: number;
  shuffle: boolean;
  repeatMode: "off" | "all" | "track";
  audioPeak: number;
}

export const EMPTY_MEDIA_SNAPSHOT: MediaSnapshot = {
  hasSession: false,
  sourceType: "none",
  sourceApp: "",
  title: "",
  artist: "",
  artworkUrl: null,
  playing: false,
  elapsedSec: 0,
  durationSec: 0,
  shuffle: false,
  repeatMode: "off",
  audioPeak: 0,
};

const COMPACT_MARQUEE_GAP = 28;
const COMPACT_MARQUEE_SPEED_PX_PER_SEC = 26;

function formatMediaTime(sec: number, negative = false): string {
  const safe = Number.isFinite(sec) ? sec : 0;
  const s = Math.max(0, Math.floor(safe));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const body =
    hrs > 0
      ? `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
      : `${mins}:${String(rem).padStart(2, "0")}`;
  return `${negative ? "-" : ""}${body}`;
}

function clampElapsed(sec: number, durationSec: number): number {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  return durationSec > 0 ? Math.min(durationSec, safe) : safe;
}

export function CompactMediaRow({ media }: { media: MediaSnapshot }) {
  const label = media.title.trim() || media.artist.trim() || media.sourceApp.trim() || "Playing";
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [marquee, setMarquee] = useState<{ overflowing: boolean; loopPx: number; durationSec: number }>({
    overflowing: false,
    loopPx: 0,
    durationSec: 9,
  });

  useLayoutEffect(() => {
    const measure = () => {
      const viewportEl = viewportRef.current;
      const textEl = measureRef.current;
      if (!viewportEl || !textEl) return;
      const containerWidth = viewportEl.clientWidth;
      const textWidth = Math.ceil(textEl.getBoundingClientRect().width);
      const isOverflow = containerWidth > 0 && textWidth > containerWidth - 4;
      if (!isOverflow) {
        setMarquee((prev) => (prev.overflowing ? { overflowing: false, loopPx: 0, durationSec: 9 } : prev));
        return;
      }
      const loopPx = textWidth + COMPACT_MARQUEE_GAP;
      const durationSec = Math.max(
        6.5,
        Number((loopPx / COMPACT_MARQUEE_SPEED_PX_PER_SEC / 0.88).toFixed(2))
      );
      setMarquee((prev) =>
        prev.overflowing && prev.loopPx === loopPx && prev.durationSec === durationSec
          ? prev
          : { overflowing: true, loopPx, durationSec }
      );
    };

    measure();
    const viewportEl = viewportRef.current;
    const ro = typeof ResizeObserver !== "undefined" && viewportEl ? new ResizeObserver(measure) : null;
    if (ro && viewportEl) ro.observe(viewportEl);
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });

    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [label]);

  const trackStyle = marquee.overflowing
    ? ({
        ["--marquee-loop-px" as string]: `${marquee.loopPx}px`,
        ["--marquee-duration" as string]: `${marquee.durationSec}s`,
        ["--marquee-gap" as string]: `${COMPACT_MARQUEE_GAP}px`,
      } as React.CSSProperties)
    : undefined;

  return (
    <div className="compact-row compact-media-row">
      {media.artworkUrl ? (
        <img src={media.artworkUrl} alt="" className="island-artwork sm" />
      ) : (
        <span
          className="island-artwork sm"
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
        >
          <MusicNote size={11} weight="fill" color="var(--island-muted)" />
        </span>
      )}

      <div
        ref={viewportRef}
        className={`compact-marquee-viewport t-compact ${marquee.overflowing ? "is-overflowing" : ""}`.trim()}
      >
        {marquee.overflowing && <span className="compact-marquee-mist is-left" aria-hidden="true" />}
        <div className="compact-marquee-mask">
          <div key={label} className="compact-marquee-track" style={trackStyle}>
            <span className="compact-marquee-item">
              <span ref={measureRef}>{label}</span>
            </span>
            {marquee.overflowing && (
              <span className="compact-marquee-item" aria-hidden="true">
                {label}
              </span>
            )}
          </div>
        </div>
        {marquee.overflowing && <span className="compact-marquee-mist is-right" aria-hidden="true" />}
      </div>

      <AudioMeter bars={5} size="compact" active={media.playing} level={media.audioPeak} />
    </div>
  );
}

export function NowPlayingWidget({
  media,
  focusRunning,
  onStopFocus,
}: {
  media: MediaSnapshot;
  focusRunning: boolean;
  onStopFocus: () => void;
}) {
  const [dragProgress, setDragProgress] = useState<number | null>(null);
  const [marqueePaused, setMarqueePaused] = useState(false);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [liveElapsed, setLiveElapsed] = useState<number>(() =>
    clampElapsed(media.elapsedSec, media.durationSec)
  );
  const anchorElapsedRef = useRef<number>(clampElapsed(media.elapsedSec, media.durationSec));
  const anchorTimeRef = useRef<number>(performance.now());
  const lastSyncKeyRef = useRef<string>("");
  const lastBackendElapsedRef = useRef<number>(media.elapsedSec);
  const lastPlayingRef = useRef<boolean>(media.playing);
  const prevTrackKeyRef = useRef<string>("");
  const loadingTimeoutRef = useRef<number | null>(null);
  const seekRef = useRef<HTMLDivElement | null>(null);

  const currentTrackKey = `${media.title}|${media.artist}`;
  const syncTrackKey = `${media.hasSession}|${media.sourceApp}|${media.title}|${media.artist}|${Math.round(media.durationSec)}`;

  useEffect(() => {
    const incoming = clampElapsed(media.elapsedSec, media.durationSec);
    const trackChanged = syncTrackKey !== lastSyncKeyRef.current;
    const playingChanged = media.playing !== lastPlayingRef.current;
    const elapsedChanged = Math.abs(media.elapsedSec - lastBackendElapsedRef.current) > 0.05;

    lastSyncKeyRef.current = syncTrackKey;
    lastPlayingRef.current = media.playing;
    lastBackendElapsedRef.current = media.elapsedSec;

    if (!media.hasSession) {
      anchorElapsedRef.current = 0;
      anchorTimeRef.current = performance.now();
      setLiveElapsed(0);
      return;
    }

    if (trackChanged || playingChanged || elapsedChanged || !media.playing) {
      anchorElapsedRef.current = incoming;
      anchorTimeRef.current = performance.now();
      setLiveElapsed(incoming);
    }
  }, [media.hasSession, media.playing, media.elapsedSec, media.durationSec, syncTrackKey]);

  useEffect(() => {
    if (!media.hasSession || !media.playing || dragProgress !== null) return;
    const id = window.setInterval(() => {
      const deltaSec = Math.max(0, (performance.now() - anchorTimeRef.current) / 1000);
      const next = clampElapsed(anchorElapsedRef.current + deltaSec, media.durationSec);
      setLiveElapsed(next);
    }, 500);
    return () => window.clearInterval(id);
  }, [media.hasSession, media.playing, media.durationSec, dragProgress]);

  const commitSeek = (targetSec: number) => {
    const clamped = clampElapsed(targetSec, media.durationSec);
    anchorElapsedRef.current = clamped;
    anchorTimeRef.current = performance.now();
    setLiveElapsed(clamped);
    sendAction("seek", clamped);
  };

  useEffect(() => {
    if (loadingTrack && media.hasSession && currentTrackKey !== prevTrackKeyRef.current) {
      setLoadingTrack(false);
      if (loadingTimeoutRef.current) {
        window.clearTimeout(loadingTimeoutRef.current);
        loadingTimeoutRef.current = null;
      }
    }
  }, [loadingTrack, media.hasSession, currentTrackKey]);

  useEffect(() => {
    return () => {
      if (loadingTimeoutRef.current) window.clearTimeout(loadingTimeoutRef.current);
    };
  }, []);

  const sendAction = (action: string, value?: number) => {
    if (action === "next" || action === "previous") {
      prevTrackKeyRef.current = currentTrackKey;
      setLoadingTrack(true);
      if (loadingTimeoutRef.current) window.clearTimeout(loadingTimeoutRef.current);
      loadingTimeoutRef.current = window.setTimeout(() => {
        setLoadingTrack(false);
      }, 3200);
    }
    invoke("media_control", { action, value: value ?? null }).catch(() => {});
  };

  if (focusRunning) {
    return (
      <div
        className="expanded-grid"
        style={{ placeItems: "center", textAlign: "center" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            gridRow: "1 / -1",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 8,
          }}
        >
          <MusicNote size={22} weight="bold" color="var(--island-muted)" />
          <div className="t-compact">Focus Timer is active</div>
          <div className="t-subtitle">Stop Focus to use Now Playing</div>
          <button type="button" className="noise-chip" onClick={onStopFocus}>
            Stop Focus
          </button>
        </div>
      </div>
    );
  }

  if (loadingTrack) {
    return (
      <div className="expanded-grid" aria-busy="true" aria-label="Loading next track" onClick={(e) => e.stopPropagation()}>
        <div className="media-top">
          <div className="skeleton-block" style={{ width: 44, height: 44, borderRadius: 10 }} />
          <div className="media-text" style={{ gap: 6 }}>
            <div className="skeleton-block" style={{ width: "78%", height: 14 }} />
            <div className="skeleton-block" style={{ width: "48%", height: 10 }} />
          </div>
          <div className="skeleton-block" style={{ width: 24, height: 16, borderRadius: 4 }} />
        </div>

        <div className="media-timeline">
          <div className="skeleton-block" style={{ width: 26, height: 10 }} />
          <div className="skeleton-block" style={{ width: "100%", height: 4, borderRadius: 999 }} />
          <div className="skeleton-block" style={{ width: 30, height: 10 }} />
        </div>

        <div className="media-controls">
          <div>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 36, height: 36 }}
              aria-label="Toggle shuffle"
              onClick={() => sendAction("toggleShuffle")}
            >
              <Shuffle size={16} weight="bold" />
            </button>
          </div>

          <div className="media-buttons">
            <button
              type="button"
              className="island-button"
              style={{ width: 36, height: 36 }}
              aria-label="Previous track"
              onClick={() => sendAction("previous")}
            >
              <SkipBack size={18} weight="fill" />
            </button>
            <button
              type="button"
              className="island-button"
              style={{ width: 44, height: 44 }}
              aria-label="Play or pause"
              onClick={() => sendAction("playPause")}
            >
              <Pause size={24} weight="fill" />
            </button>
            <button
              type="button"
              className="island-button"
              style={{ width: 36, height: 36 }}
              aria-label="Next track"
              onClick={() => sendAction("next")}
            >
              <SkipForward size={18} weight="fill" />
            </button>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="island-button faint"
              style={{ width: 36, height: 36 }}
              aria-label="Cycle repeat"
              onClick={() => sendAction("cycleRepeat")}
            >
              <Repeat size={16} weight="bold" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!media.hasSession) {
    return (
      <div
        className="expanded-grid"
        style={{ placeItems: "center", textAlign: "center" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ gridRow: "1 / -1", display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
          <MusicNote size={22} weight="bold" color="var(--island-muted)" />
          <div className="t-compact">Nothing playing</div>
          <div className="t-subtitle">Play audio in Spotify, YouTube Web, or any media app</div>
        </div>
      </div>
    );
  }

  const effectiveRatio =
    dragProgress !== null
      ? dragProgress
      : media.durationSec > 0
      ? Math.max(0, Math.min(1, liveElapsed / media.durationSec))
      : 0;

  const shownElapsed =
    dragProgress !== null && media.durationSec > 0
      ? dragProgress * media.durationSec
      : liveElapsed;
  const shownRemaining = Math.max(0, media.durationSec - shownElapsed);

  const computeRatioFromClientX = (clientX: number) => {
    const el = seekRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (media.durationSec <= 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragProgress(computeRatioFromClientX(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (dragProgress === null) return;
    setDragProgress(computeRatioFromClientX(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragProgress === null) return;
    const ratio = computeRatioFromClientX(e.clientX);
    setDragProgress(null);
    if (media.durationSec > 0) {
      commitSeek(ratio * media.durationSec);
    }
  };

  const titleOverflow = media.title.length > 26;

  return (
    <div className="expanded-grid" onClick={(e) => e.stopPropagation()}>
      <div className="media-top">
        {media.artworkUrl ? (
          <div className="media-art-wrap">
            <img
              src={media.artworkUrl}
              alt=""
              aria-hidden="true"
              className={`media-ambient-glow ${media.playing ? "is-playing" : ""}`.trim()}
            />
            <img src={media.artworkUrl} alt="" className="island-artwork lg" />
          </div>
        ) : (
          <div
            className="island-artwork lg"
            style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <MusicNote size={20} weight="fill" color="var(--island-muted)" />
          </div>
        )}

        <div className="media-text">
          <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
            <div
              className={`marquee marquee-fade-end t-title ${titleOverflow && !marqueePaused ? "is-overflowing" : ""}`.trim()}
              style={{ flex: 1 }}
            >
              <span className="marquee-inner">{media.title}</span>
            </div>
            {titleOverflow && (
              <button
                type="button"
                className="island-button faint"
                style={{ width: 18, height: 18, flexShrink: 0 }}
                aria-label={marqueePaused ? "Resume title scroll" : "Pause title scroll"}
                title={marqueePaused ? "Resume title scroll" : "Pause title scroll"}
                onClick={() => setMarqueePaused((p) => !p)}
              >
                {marqueePaused ? <Play size={10} weight="fill" /> : <Pause size={10} weight="fill" />}
              </button>
            )}
          </div>
          <div className="t-subtitle clip">{media.artist || media.sourceApp}</div>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          {media.playing ? (
            <AudioMeter bars={5} size="expanded" active level={media.audioPeak} />
          ) : (
            <span style={{ width: 27, height: 20 }} />
          )}
        </div>
      </div>

      <div className="media-timeline">
        <span className="t-time tabular">{formatMediaTime(shownElapsed, false)}</span>

        <div
          ref={seekRef}
          role="slider"
          tabIndex={0}
          aria-label="Track position"
          aria-valuemin={0}
          aria-valuemax={Math.round(media.durationSec)}
          aria-valuenow={Math.round(shownElapsed)}
          className={`seek ${dragProgress !== null ? "dragging" : ""}`.trim()}
          data-gliding={media.playing && dragProgress === null ? "true" : undefined}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onKeyDown={(e) => {
            if (media.durationSec <= 0) return;
            if (e.key === "ArrowRight") commitSeek(Math.min(media.durationSec, liveElapsed + 5));
            if (e.key === "ArrowLeft") commitSeek(Math.max(0, liveElapsed - 5));
          }}
        >
          <div className="track">
            <div className="track-fill" style={{ width: `${(effectiveRatio * 100).toFixed(2)}%` }} />
            <span className="seek-knob" style={{ left: `${(effectiveRatio * 100).toFixed(2)}%` }} />
          </div>
        </div>

        <span className="t-time tabular">
          {media.durationSec > 0 ? formatMediaTime(shownRemaining, true) : "--:--"}
        </span>
      </div>

      <div className="media-controls">
        <div>
          <button
            type="button"
            className={`island-button ${media.shuffle ? "" : "faint"}`.trim()}
            style={{ width: 36, height: 36 }}
            aria-label={media.shuffle ? "Turn shuffle off" : "Turn shuffle on"}
            title={media.shuffle ? "Shuffle on" : "Shuffle off"}
            onClick={() => sendAction("toggleShuffle")}
          >
            <Shuffle size={16} weight="bold" />
          </button>
        </div>

        <div className="media-buttons">
          <button
            type="button"
            className="island-button"
            style={{ width: 36, height: 36 }}
            aria-label="Previous track"
            onClick={() => sendAction("previous")}
          >
            <SkipBack size={18} weight="fill" />
          </button>

          <button
            type="button"
            className="island-button media-play-btn"
            style={{ width: 42, height: 42 }}
            aria-label={media.playing ? "Pause" : "Play"}
            onClick={() => sendAction("playPause")}
          >
            {media.playing ? <Pause size={21} weight="fill" /> : <Play size={21} weight="fill" />}
          </button>

          <button
            type="button"
            className="island-button"
            style={{ width: 36, height: 36 }}
            aria-label="Next track"
            onClick={() => sendAction("next")}
          >
            <SkipForward size={18} weight="fill" />
          </button>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className={`island-button ${media.repeatMode === "off" ? "faint" : ""}`.trim()}
            style={{ width: 36, height: 36 }}
            aria-label={
              media.repeatMode === "track"
                ? "Repeat this track"
                : media.repeatMode === "all"
                ? "Repeat all"
                : "Turn repeat on"
            }
            title={`Repeat: ${media.repeatMode}`}
            onClick={() => sendAction("cycleRepeat")}
          >
            {media.repeatMode === "track" ? (
              <RepeatOnce size={16} weight="bold" />
            ) : (
              <Repeat size={16} weight="bold" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
