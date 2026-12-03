import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { BellRinging, Clock, MusicNote } from "@phosphor-icons/react";
import { AudioMeter } from "./components/AudioMeter";
import { IslandStage } from "./components/IslandStage";
import { WidgetIndex } from "./components/SwitcherRail";
import { DockPosition } from "./engine/useIslandSpring";
import { resolveCompactActivity, resolveShellVariant } from "./engine/priorityMachine";
import { ClockWidget } from "./widgets/ClockWidget";
import {
  CompactMediaRow,
  EMPTY_MEDIA_SNAPSHOT,
  MediaSnapshot,
  NowPlayingWidget,
} from "./widgets/NowPlayingWidget";
import {
  CompactFocusRow,
  FocusNoisePopup,
  FocusState,
  FocusWidget,
  INITIAL_FOCUS_STATE,
} from "./widgets/FocusWidget";
import { NotesWidget } from "./widgets/NotesWidget";
import { CompactToastRow, InboxRecord, InboxWidget } from "./widgets/InboxWidget";
import { ClipboardWidget } from "./widgets/ClipboardWidget";
import { VolumeMixerWidget } from "./widgets/VolumeMixerWidget";
import {
  EMPTY_GOOGLE_AUTH,
  GmailWidget,
  GoogleAuthStatus,
} from "./widgets/GmailWidget";
import { CalendarWidget } from "./widgets/CalendarWidget";
import {
  AntigravitySnapshot,
  AntigravityWidget,
  CompactAntigravityRow,
  EMPTY_ANTIGRAVITY_SNAPSHOT,
} from "./widgets/AntigravityWidget";

interface WidgetSwapState {
  active: WidgetIndex;
  leaving: WidgetIndex | null;
  dir: 1 | -1;
  seq: number;
}

const SWAP_DURATION_MS = 420;

function computeSwapDir(from: WidgetIndex, to: WidgetIndex): 1 | -1 {
  if (from === 9 && to === 0) return 1;
  if (from === 0 && to === 9) return -1;
  return to > from ? 1 : -1;
}

export function App() {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [fullscreenHidden, setFullscreenHidden] = useState(false);
  const [detachHidden, setDetachHidden] = useState(false);
  const [userHidden, setUserHidden] = useState(false);
  const [compactRevealSeq, setCompactRevealSeq] = useState(0);
  const wasDetachHiddenRef = useRef(false);
  const [swap, setSwap] = useState<WidgetSwapState>({
    active: 0,
    leaving: null,
    dir: 1,
    seq: 0,
  });
  const activeWidget = swap.active;
  const activeWidgetRef = useRef<WidgetIndex>(0);
  const swapSeqRef = useRef(0);
  const swapTimerRef = useRef<number | null>(null);
  const [dock, setDock] = useState<DockPosition>({ edge: "top", offsetRatio: 500 });

  const jumpToWidget = useCallback((next: WidgetIndex) => {
    if (swapTimerRef.current) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    activeWidgetRef.current = next;
    swapSeqRef.current += 1;
    setSwap({ active: next, leaving: null, dir: 1, seq: swapSeqRef.current });
  }, []);

  const selectWidget = useCallback((next: WidgetIndex) => {
    const prev = activeWidgetRef.current;
    if (next === prev) return;
    const dir = computeSwapDir(prev, next);
    const nextSeq = swapSeqRef.current + 1;
    activeWidgetRef.current = next;
    swapSeqRef.current = nextSeq;

    if (swapTimerRef.current) {
      window.clearTimeout(swapTimerRef.current);
    }
    setSwap({ active: next, leaving: prev, dir, seq: nextSeq });

    swapTimerRef.current = window.setTimeout(() => {
      swapTimerRef.current = null;
      setSwap((curr) => (curr.seq === nextSeq ? { ...curr, leaving: null } : curr));
    }, SWAP_DURATION_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (swapTimerRef.current) {
        window.clearTimeout(swapTimerRef.current);
      }
    };
  }, []);

  const [media, setMedia] = useState<MediaSnapshot>(EMPTY_MEDIA_SNAPSHOT);
  const [focus, setFocus] = useState<FocusState>(INITIAL_FOCUS_STATE);
  const [inboxItems, setInboxItems] = useState<InboxRecord[]>([]);
  const [activeToast, setActiveToast] = useState<InboxRecord | null>(null);
  const [showUnreadWhenIdle, setShowUnreadWhenIdle] = useState(true);
  const [googleAuth, setGoogleAuth] = useState<GoogleAuthStatus>(EMPTY_GOOGLE_AUTH);
  const [agy, setAgy] = useState<AntigravitySnapshot>(EMPTY_ANTIGRAVITY_SNAPSHOT);
  const [idleTimeParts, setIdleTimeParts] = useState(() => {
    const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).formatToParts(new Date());
    const h = parts.find((p) => p.type === "hour")?.value ?? "12";
    const m = parts.find((p) => p.type === "minute")?.value ?? "00";
    const dp = parts.find((p) => p.type === "dayPeriod")?.value?.toUpperCase() ?? "";
    return { digits: `${h}:${m}`, meridiem: dp };
  });

  const toastTimerRef = useRef<number | null>(null);

  const refreshInbox = useCallback(() => {
    invoke<InboxRecord[]>("list_inbox_items")
      .then(setInboxItems)
      .catch(() => {});
  }, []);

  // Bootstrap initial snapshots & native Tauri event listeners
  useEffect(() => {
    invoke<DockPosition>("get_dock_position")
      .then((d) => setDock({ ...d, edge: "top", cornerBend: 0 }))
      .catch(() => {});
    invoke<MediaSnapshot>("get_current_media").then(setMedia).catch(() => {});
    invoke<AntigravitySnapshot>("get_antigravity_state").then(setAgy).catch(() => {});
    invoke<GoogleAuthStatus>("get_google_auth").then(setGoogleAuth).catch(() => {});
    refreshInbox();

    const unlisteners = [
      listen<boolean>("island://hover", (e) => setIsHovered(e.payload)),
      listen<boolean>("island://fullscreen", (e) => {
        setFullscreenHidden(e.payload);
        if (e.payload) setIsExpanded(false);
      }),
      listen<boolean>("island://detach-hidden", (e) => {
        if (e.payload) {
          wasDetachHiddenRef.current = true;
          setDetachHidden(true);
          setIsExpanded(false);
          setIsHovered(false);
          setFocus((p) => (p.noiseMenuOpen ? { ...p, noiseMenuOpen: false } : p));
          invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
        } else {
          if (wasDetachHiddenRef.current) {
            wasDetachHiddenRef.current = false;
            setCompactRevealSeq((n) => n + 1);
          }
          setDetachHidden(false);
        }
      }),
      listen("island://resume-perimeter-drag", () => {
        wasDetachHiddenRef.current = false;
        setDetachHidden(false);
        setIsExpanded(false);
        setIsHovered(false);
      }),
      listen("island://toggle-expand", () => {
        setUserHidden((wasHidden) => {
          if (wasHidden) {
            setCompactRevealSeq((n) => n + 1);
            setIsExpanded(false);
            return false;
          }
          setIsExpanded((v) => !v);
          return false;
        });
      }),
      listen("island://close", () => setIsExpanded(false)),
      listen<DockPosition>("island://dock", (e) =>
        setDock({ ...e.payload, edge: "top", cornerBend: 0 })
      ),
      listen<MediaSnapshot>("island://media", (e) => setMedia(e.payload)),
      listen<AntigravitySnapshot>("island://antigravity", (e) => setAgy(e.payload)),
      listen<GoogleAuthStatus>("island://google-auth", (e) => setGoogleAuth(e.payload)),
      listen("island://inbox-updated", () => refreshInbox()),
      listen<InboxRecord>("island://toast", (e) => {
        setActiveToast(e.payload);
        refreshInbox();
        if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => {
          setActiveToast(null);
        }, 4200);
      }),
    ];

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFocus((p) => ({ ...p, noiseMenuOpen: false }));
        setIsExpanded(false);
        invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unlisteners.forEach((p) => p.then((fn) => fn()));
    };
  }, [refreshInbox]);

  // Keep compact idle mini-clock fresh on minute boundaries
  useEffect(() => {
    const updateClock = () => {
      const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).formatToParts(new Date());
      const h = parts.find((p) => p.type === "hour")?.value ?? "12";
      const m = parts.find((p) => p.type === "minute")?.value ?? "00";
      const dp = parts.find((p) => p.type === "dayPeriod")?.value?.toUpperCase() ?? "";
      setIdleTimeParts({ digits: `${h}:${m}`, meridiem: dp });
    };
    updateClock();
    const id = window.setInterval(updateClock, 15000);
    return () => window.clearInterval(id);
  }, []);

  // Authoritative 1s countdown loop for Focus Timer
  useEffect(() => {
    if (!focus.running || focus.paused) return;
    const id = window.setInterval(() => {
      setFocus((prev) => {
        if (!prev.running || prev.paused) return prev;
        if (prev.remainingSeconds > 1) {
          return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
        }
        // Stretch completed
        if (prev.mode === "zen") {
          return {
            ...prev,
            running: false,
            paused: false,
            remainingSeconds: prev.zenMinutes * 60,
          };
        }
        if (prev.phase === "work") {
          const isLast = prev.currentSession >= prev.pomoSessions;
          const nextPhase = isLast ? "long" : "short";
          const dur = (isLast ? prev.pomoLong : prev.pomoShort) * 60;
          return { ...prev, phase: nextPhase, remainingSeconds: dur, totalSeconds: dur };
        }
        const nextSession = prev.phase === "long" ? 1 : prev.currentSession + 1;
        const dur = prev.pomoWork * 60;
        return {
          ...prev,
          phase: "work",
          currentSession: nextSession,
          remainingSeconds: dur,
          totalSeconds: dur,
        };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [focus.running, focus.paused]);

  // Close floating menus when collapsing or switching widgets
  useEffect(() => {
    if (!isExpanded || activeWidget !== 2) {
      setFocus((p) => (p.noiseMenuOpen ? { ...p, noiseMenuOpen: false } : p));
    }
    if (!isExpanded) {
      if (swapTimerRef.current) {
        window.clearTimeout(swapTimerRef.current);
        swapTimerRef.current = null;
      }
      setSwap((curr) => (curr.leaving !== null ? { ...curr, leaving: null } : curr));
      invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
    }
  }, [isExpanded, activeWidget]);

  const unreadCount = inboxItems.filter((i) => i.unread).length;
  const compactKind = resolveCompactActivity({
    isExpanded,
    hasActiveToast: activeToast !== null,
    antigravityStatus: googleAuth.connected ? agy.status : "idle",
    focusRunning: focus.running,
    mediaPlaying: media.hasSession && media.playing,
    unreadInboxCount: unreadCount,
    showUnreadSummaryWhenIdle: showUnreadWhenIdle,
  });

  const collapsedVariant = resolveShellVariant(false, compactKind);
  const variant = resolveShellVariant(isExpanded, compactKind);

  const handleToggleExpand = () => {
    if (!isExpanded) {
      // Jump straight to the widget owning the compact live activity when clicked
      if (compactKind === "toast" || compactKind === "inbox-unread") {
        setActiveToast(null);
        jumpToWidget(4);
      } else if (compactKind === "antigravity-asking" || compactKind === "antigravity-working") {
        jumpToWidget(9);
      } else if (compactKind === "focus-running") {
        jumpToWidget(2);
      } else if (compactKind === "media-playing") {
        jumpToWidget(1);
      }
      setIsExpanded(true);
    } else {
      setIsExpanded(false);
    }
  };

  const isSideDock = dock.edge !== "top";

  // When docked on left/right side, display ONLY feature icons (zero text)
  let compactInner = null;
  if (compactKind === "toast" || compactKind === "inbox-unread") {
    compactInner = isSideDock ? (
      <div className="side-compact-col" title={activeToast?.title || "New notifications"}>
        <span className="status-dot" />
        <BellRinging size={15} weight="fill" color="var(--island-accent)" className="agy-anim-tilt" />
        <span className="side-handle" />
      </div>
    ) : (
      <CompactToastRow toast={activeToast} unreadCount={unreadCount} />
    );
  } else if (compactKind === "antigravity-asking" || compactKind === "antigravity-working") {
    compactInner = <CompactAntigravityRow state={agy} vertical={isSideDock} />;
  } else if (compactKind === "focus-running") {
    const circ = 2 * Math.PI * 6;
    const ratio = focus.totalSeconds > 0 ? focus.remainingSeconds / focus.totalSeconds : 0;
    compactInner = isSideDock ? (
      <div className="side-compact-col" title="Focus Timer running">
        <svg width="16" height="16" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="7" cy="7" r="6" fill="none" stroke="var(--island-track)" strokeWidth="2" />
          <circle
            cx="7"
            cy="7"
            r="6"
            fill="none"
            stroke="var(--island-text)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={circ * (1 - Math.max(0, Math.min(1, ratio)))}
            transform="rotate(-90 7 7)"
          />
        </svg>
        <span className="side-handle" />
      </div>
    ) : (
      <CompactFocusRow state={focus} />
    );
  } else if (compactKind === "media-playing") {
    compactInner = isSideDock ? (
      <div className="side-compact-col" title={media.title}>
        {media.artworkUrl ? (
          <img src={media.artworkUrl} alt="" className="island-artwork sm" />
        ) : (
          <MusicNote size={14} weight="fill" color="var(--island-text)" />
        )}
        <AudioMeter bars={3} size="compact" active={media.playing} level={media.audioPeak} />
      </div>
    ) : (
      <CompactMediaRow media={media} />
    );
  } else if (isSideDock) {
    compactInner = (
      <div className="side-compact-col">
        <Clock size={14} weight="fill" color="rgba(245, 245, 245, 0.72)" />
        <span className="side-handle" aria-hidden="true" />
      </div>
    );
  } else {
    compactInner = (
      <div className="idle-pill-row">
        <span className="idle-time tabular">
          {idleTimeParts.digits}
          {idleTimeParts.meridiem && <span className="idle-meridiem">{idleTimeParts.meridiem}</span>}
        </span>
        {agy.connected && (
          <span
            className="idle-dot"
            aria-hidden="true"
          />
        )}
        <span className="idle-hover-bar" aria-hidden="true" />
      </div>
    );
  }

  const compactContent = compactInner ? (
    <div
      key={`${compactKind}-${compactRevealSeq}`}
      className={`compact-mist-enter ${compactRevealSeq > 0 ? "is-return-reveal" : ""}`.trim()}
    >
      {compactInner}
    </div>
  ) : null;

  const renderWidget = (idx: WidgetIndex) => {
    switch (idx) {
      case 0:
        return <ClockWidget />;
      case 1:
        return (
          <NowPlayingWidget
            media={media}
            focusRunning={focus.running}
            onStopFocus={() =>
              setFocus((p) => ({
                ...p,
                running: false,
                paused: false,
                noiseMenuOpen: false,
              }))
            }
          />
        );
      case 2:
        return (
          <FocusWidget
            state={focus}
            onChange={setFocus}
            mediaPlaying={media.hasSession && media.playing}
            onPauseMedia={() => {
              invoke("media_control", { action: "playPause", value: null }).catch(() => {});
            }}
          />
        );
      case 3:
        return <NotesWidget />;
      case 4:
        return (
          <InboxWidget
            items={inboxItems}
            onRefresh={refreshInbox}
            showUnreadWhenIdle={showUnreadWhenIdle}
            onToggleUnreadWhenIdle={() => setShowUnreadWhenIdle((v) => !v)}
          />
        );
      case 5:
        return <ClipboardWidget />;
      case 6:
        return <VolumeMixerWidget />;
      case 7:
        return <GmailWidget auth={googleAuth} onAuthChange={setGoogleAuth} />;
      case 8:
        return (
          <CalendarWidget
            auth={googleAuth}
            onOpenConnect={() => selectWidget(7)}
          />
        );
      case 9:
        return (
          <AntigravityWidget
            state={agy}
            googleAuth={googleAuth}
            onOpenGmailConnect={() => selectWidget(7)}
          />
        );
    }
  };

  const isSwapping = swap.leaving !== null && swap.leaving !== swap.active;

  const expandedContent = (
    <div
      className="swap-stage"
      style={{ ["--swap-dir" as string]: swap.dir }}
    >
      {isSwapping && swap.leaving !== null && (
        <div
          key={`leave-${swap.seq}`}
          className="swap-item is-leaving"
          aria-hidden="true"
        >
          {renderWidget(swap.leaving)}
        </div>
      )}
      <div
        key={`active-${swap.active}-${swap.seq}`}
        className={`swap-item ${isExpanded && isSwapping ? "is-entering" : ""}`.trim()}
      >
        {renderWidget(swap.active)}
      </div>
    </div>
  );

  const popupContent =
    isExpanded && activeWidget === 2 ? (
      <FocusNoisePopup state={focus} onChange={setFocus} />
    ) : null;

  const handleHideIsland = useCallback(() => {
    setIsExpanded(false);
    setFocus((p) => (p.noiseMenuOpen ? { ...p, noiseMenuOpen: false } : p));
    invoke("set_keyboard_focus", { enabled: false }).catch(() => {});
    setUserHidden(true);
  }, []);

  const handleRestoreFromHidden = useCallback(() => {
    setUserHidden(false);
    setCompactRevealSeq((n) => n + 1);
  }, []);

  const handleCloseNoisePopup = useCallback(() => {
    setFocus((p) => (p.noiseMenuOpen ? { ...p, noiseMenuOpen: false } : p));
  }, []);

  return (
    <IslandStage
      dock={dock}
      onDockChange={(next) => setDock({ ...next, edge: "top", cornerBend: 0 })}
      variant={variant}
      collapsedVariant={collapsedVariant}
      isExpanded={isExpanded}
      isHovered={isHovered}
      fullscreenHidden={false}
      detachHidden={detachHidden}
      userHidden={userHidden}
      onHideIsland={handleHideIsland}
      onRestoreFromHidden={handleRestoreFromHidden}
      onCloseNoisePopup={handleCloseNoisePopup}
      activeWidget={activeWidget}
      onSelectWidget={selectWidget}
      onToggleExpand={handleToggleExpand}
      compactContent={compactContent}
      expandedContent={expandedContent}
      popupContent={popupContent}
    />
  );
}
