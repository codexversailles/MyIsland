import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  ArrowsInLineHorizontal,
  CornersOut,
  Power,
} from "@phosphor-icons/react";
import {
  DockPosition,
  ShellVariant,
  SIDE_CY,
  SIDE_SPECS,
  SpringSeed,
  TOP_CX,
  TOP_SPECS,
  useIslandSpring,
} from "../engine/useIslandSpring";
import {
  BOTTOM_GUARD,
  buildFlowingBlobPath,
  createPerimeterMetrics,
  dockToS,
  PerimeterMetrics,
  projectCursorToS,
  snapSToExactDock,
  STAGE_H,
  STAGE_W,
  windowOriginForS,
} from "../engine/perimeterTrack";
import {
  DetachStartPayload,
  ResumePerimeterPayload,
} from "../engine/liquidPhysics";
import { SwitcherRail, WidgetIndex } from "./SwitcherRail";

interface PerimeterContext {
  monWidth: number;
  monHeight: number;
  scaleFactor: number;
  winXLogical: number;
  winYLogical: number;
  dock: DockPosition;
}

interface CursorLogicalPos {
  x: number;
  y: number;
  leftDown: boolean;
}

interface IslandStageProps {
  dock: DockPosition;
  onDockChange: (dock: DockPosition) => void;
  variant: ShellVariant;
  collapsedVariant: ShellVariant;
  isExpanded: boolean;
  isHovered: boolean;
  fullscreenHidden: boolean;
  detachHidden: boolean;
  userHidden: boolean;
  onHideIsland: () => void;
  onRestoreFromHidden: () => void;
  onCloseNoisePopup: () => void;
  activeWidget: WidgetIndex;
  onSelectWidget: (idx: WidgetIndex) => void;
  onToggleExpand: () => void;
  compactContent: React.ReactNode;
  expandedContent: React.ReactNode;
  popupContent?: React.ReactNode;
}

type FlowMode = "idle" | "drag" | "coast" | "return";

const CTX_MENU_W = 168;
const CTX_MENU_H = 144;

export function IslandStage({
  dock,
  onDockChange,
  variant,
  collapsedVariant,
  isExpanded,
  isHovered,
  fullscreenHidden,
  detachHidden,
  userHidden,
  onHideIsland,
  onRestoreFromHidden,
  onCloseNoisePopup,
  activeWidget,
  onSelectWidget,
  onToggleExpand,
  compactContent,
  expandedContent,
  popupContent,
}: IslandStageProps) {
  const dockEdge = "top" as const;
  const [isFlowing, setIsFlowing] = useState(false);
  const [pullRevealDepth, setPullRevealDepth] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ open: boolean; x: number; y: number }>({
    open: false,
    x: 146,
    y: 38,
  });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const springSeedRef = useRef<SpringSeed | null>(null);

  const {
    fillPathRef,
    shadowPathRef,
    clipDivRef,
    compactLayerRef,
    expandedLayerRef,
  } = useIslandSpring(
    variant,
    isHovered,
    dockEdge,
    isFlowing,
    springSeedRef,
    userHidden,
    pullRevealDepth
  );

  const hiddenGrabRef = useRef({
    down: false,
    startY: 0,
    maxDy: 0,
    restored: false,
  });

  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => {
      if (!prev.open) return prev;
      invoke("update_popup_region", { popup: null }).catch(() => {});
      return { ...prev, open: false };
    });
  }, []);

  useEffect(() => {
    if (userHidden || detachHidden || isFlowing) {
      closeContextMenu();
    }
  }, [userHidden, detachHidden, isFlowing, closeContextMenu]);

  useEffect(() => {
    if (!userHidden) {
      setPullRevealDepth(null);
      hiddenGrabRef.current.down = false;
    }
  }, [userHidden]);

  useEffect(() => {
    const unlistenClose = listen("island://close", () => {
      closeContextMenu();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeContextMenu();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unlistenClose.then((fn) => fn());
    };
  }, [closeContextMenu]);

  const lastWheelSwitchRef = useRef(0);
  const singleClickTimerRef = useRef<number | null>(null);
  const lastClickTimeRef = useRef(0);

  const pointerRef = useRef({
    down: false,
    moved: false,
    detached: false,
    startX: 0,
    startY: 0,
  });

  const expandedPullRef = useRef({
    down: false,
    triggered: false,
    startX: 0,
    startY: 0,
  });

  const lastCtxRef = useRef<PerimeterContext | null>(null);
  const detachingRef = useRef(false);
  const reattachCooldownUntilRef = useRef(0);

  const flowRef = useRef<{
    mode: FlowMode;
    rafId: number;
    lastTs: number;
    s: number;
    v: number;
    sGoal: number;
    flowLen: number;
    flowLenVel: number;
    hideAlpha: number;
    metrics: PerimeterMetrics | null;
    cursor: CursorLogicalPos;
    cursorInFlight: boolean;
    posInFlight: boolean;
    lastWinX: number;
    lastWinY: number;
  }>({
    mode: "idle",
    rafId: 0,
    lastTs: 0,
    s: 0,
    v: 0,
    sGoal: 0,
    flowLen: 184,
    flowLenVel: 0,
    hideAlpha: 0,
    metrics: null,
    cursor: { x: 0, y: 0, leftDown: false },
    cursorInFlight: false,
    posInFlight: false,
    lastWinX: -9999,
    lastWinY: -9999,
  });

  useEffect(() => {
    return () => {
      if (flowRef.current.rafId) cancelAnimationFrame(flowRef.current.rafId);
      if (singleClickTimerRef.current) window.clearTimeout(singleClickTimerRef.current);
    };
  }, []);

  const isToast = variant === "toast" && dockEdge === "top";
  const isIdle = variant === "idle";

  const getCurrentSnappedLength = (edge: DockPosition["edge"]) => {
    return edge === "top" ? TOP_SPECS[variant].w : SIDE_SPECS[variant].h;
  };

  const paintFlowFrame = (
    s: number,
    v: number,
    winX: number,
    winY: number,
    m: PerimeterMetrics,
    len: number,
    hideAlpha: number
  ) => {
    const clipRes = buildFlowingBlobPath(s, v, winX, winY, m, false, len);
    const fillRes = buildFlowingBlobPath(s, v, winX, winY, m, true, len);

    if (fillPathRef.current) {
      fillPathRef.current.setAttribute("d", fillRes.path);
    }
    if (shadowPathRef.current) {
      shadowPathRef.current.style.opacity = "0";
    }
    if (clipDivRef.current) {
      clipDivRef.current.style.clipPath = `path("${clipRes.path}")`;
    }
    if (compactLayerRef.current) {
      const cOpacity = Math.max(0, Math.min(1, 1 - hideAlpha * 1.4));
      const cScale = 1 - hideAlpha * 0.08;
      const cBlur = hideAlpha > 0.02 ? hideAlpha * 5 : 0;
      compactLayerRef.current.style.opacity = cOpacity.toFixed(3);
      compactLayerRef.current.style.transform = `scale(${cScale.toFixed(3)})`;
      compactLayerRef.current.style.filter = cBlur > 0.05 ? `blur(${cBlur.toFixed(2)}px)` : "none";
    }
    return clipRes;
  };

  const pushWindowPos = (winX: number, winY: number) => {
    const fl = flowRef.current;
    if (fl.posInFlight) return;
    if (Math.abs(winX - fl.lastWinX) < 0.5 && Math.abs(winY - fl.lastWinY) < 0.5) return;
    fl.posInFlight = true;
    fl.lastWinX = winX;
    fl.lastWinY = winY;
    invoke("set_overlay_window_pos", { x: winX, y: winY })
      .catch(() => {})
      .finally(() => {
        fl.posInFlight = false;
      });
  };

  const finishFlowAndSave = (finalS: number, m: PerimeterMetrics, lastGeom: SpringSeed) => {
    const fl = flowRef.current;
    fl.mode = "idle";
    if (fl.rafId) {
      cancelAnimationFrame(fl.rafId);
      fl.rafId = 0;
    }
    const { dock: finalDock } = snapSToExactDock(finalS, m);
    // Seed useIslandSpring with the exact final blob dimensions so flow -> snapped morphs with zero jump
    springSeedRef.current = lastGeom;
    invoke("set_drag_active", { active: false }).catch(() => {});
    invoke<DockPosition>("save_dock_position", { dock: finalDock })
      .then((saved) => {
        onDockChange(saved);
        setIsFlowing(false);
      })
      .catch(() => {
        onDockChange(finalDock);
        setIsFlowing(false);
      });
  };

  useEffect(() => {
    if (!detachHidden) {
      detachingRef.current = false;
      pointerRef.current.down = false;
      pointerRef.current.moved = false;
      pointerRef.current.detached = false;
      expandedPullRef.current.down = false;
      expandedPullRef.current.triggered = false;
    }
  }, [detachHidden]);

  const computeAnchorForDock = (targetDock: DockPosition, ctx: PerimeterContext) => {
    const ratio = Math.max(0, Math.min(1, (targetDock.offsetRatio ?? 500) / 1000));
    if (targetDock.edge === "left") {
      const usableH = Math.max(0, ctx.monHeight - STAGE_H - BOTTOM_GUARD);
      return { anchorX: 0, anchorY: usableH * ratio + SIDE_CY };
    }
    if (targetDock.edge === "right") {
      const usableH = Math.max(0, ctx.monHeight - STAGE_H - BOTTOM_GUARD);
      return { anchorX: ctx.monWidth, anchorY: usableH * ratio + SIDE_CY };
    }
    const usableW = Math.max(0, ctx.monWidth - STAGE_W);
    return { anchorX: usableW * ratio + TOP_CX, anchorY: 0 };
  };

  const kickoffDetachSession = async (
    startVariant: "collapsed" | "expanded",
    instantOpen = false,
    dockOverride?: DockPosition,
    cursorOverride?: CursorLogicalPos,
    activeFlowLen?: number
  ) => {
    if (detachingRef.current) return;
    detachingRef.current = true;

    try {
      const [ctx, cursor] = await Promise.all([
        lastCtxRef.current ? Promise.resolve(lastCtxRef.current) : invoke<PerimeterContext>("get_perimeter_ctx"),
        cursorOverride ? Promise.resolve(cursorOverride) : invoke<CursorLogicalPos>("get_cursor_logical"),
      ]);
      lastCtxRef.current = ctx;

      const targetDock = dockOverride ?? dock;
      const edge = targetDock.edge;
      const isSide = edge !== "top";
      const specs = isSide ? SIDE_SPECS : TOP_SPECS;
      const restKey: ShellVariant = collapsedVariant === "toast" ? "idle" : collapsedVariant;
      const restSpec = specs[restKey] ?? specs.idle;
      const startSpec = startVariant === "expanded" ? specs.expanded : restSpec;

      // Match exact live silhouette: active flow length when peeling mid-slide, or hovered pill size at rest
      let pillW = startSpec.w;
      let pillH = startSpec.h;
      let pillE = startSpec.e;
      let pillR = startSpec.r;
      if (activeFlowLen !== undefined) {
        pillW = isSide ? 33 : activeFlowLen;
        pillH = isSide ? activeFlowLen : 33;
        pillE = 9.5;
        pillR = 13.5;
      } else if (startVariant === "collapsed" && isHovered) {
        pillW += isSide ? 4 : 10;
        pillH += isSide ? 8 : 2;
      }

      const { anchorX, anchorY } = computeAnchorForDock(targetDock, ctx);

      const payload: DetachStartPayload = {
        dock: targetDock,
        startVariant,
        instantOpen,
        anchorX,
        anchorY,
        pillW,
        pillH,
        pillE,
        pillR,
        restW: restSpec.w,
        restH: restSpec.h,
        restE: restSpec.e,
        restR: restSpec.r,
        cursorX: cursor.x,
        cursorY: cursor.y,
        monWidth: ctx.monWidth,
        monHeight: ctx.monHeight,
        scaleFactor: ctx.scaleFactor,
      };

      invoke("set_drag_active", { active: false }).catch(() => {});
      await invoke("start_detach_session", { payload });
    } catch {
      detachingRef.current = false;
      invoke("set_drag_active", { active: false }).catch(() => {});
    }
  };

  const runFlowLoop = () => {
    const fl = flowRef.current;
    if (fl.rafId) cancelAnimationFrame(fl.rafId);
    fl.lastTs = performance.now();

    const tick = (now: number) => {
      const m = fl.metrics;
      if (!m || fl.mode === "idle") {
        fl.rafId = 0;
        return;
      }

      const dt = Math.min(0.032, Math.max(0.001, (now - fl.lastTs) / 1000));
      fl.lastTs = now;

      // Smoothly spring blob length from snapped pill width/height into flowing droplet length
      const targetLen = 98 + Math.min(38, Math.abs(fl.v) * 0.024);
      const lenAccel = 320 * (targetLen - fl.flowLen) - 34 * fl.flowLenVel;
      fl.flowLenVel += lenAccel * dt;
      fl.flowLen += fl.flowLenVel * dt;
      fl.hideAlpha = Math.min(1, fl.hideAlpha + dt * 8.5);

      if (fl.mode === "drag") {
        if (!fl.cursorInFlight) {
          fl.cursorInFlight = true;
          invoke<CursorLogicalPos>("get_cursor_logical")
            .then((pos) => {
              fl.cursor = pos;
              if (!pos.leftDown && fl.mode === "drag") {
                const sStop = fl.s + fl.v / 14;
                fl.sGoal = snapSToExactDock(sStop, m).exactS;
                fl.mode = "coast";
                return;
              }

              // Mid-top-slide pull-off: pulling clearly downward (> 76px) peels off into floating pill
              if (
                pos.leftDown &&
                fl.mode === "drag" &&
                !detachingRef.current &&
                performance.now() >= reattachCooldownUntilRef.current
              ) {
                if (pos.y > 76) {
                  const snapped = snapSToExactDock(fl.s, m).dock;
                  const liveLen = fl.flowLen;
                  fl.mode = "idle";
                  if (fl.rafId) {
                    cancelAnimationFrame(fl.rafId);
                    fl.rafId = 0;
                  }
                  setIsFlowing(false);
                  void kickoffDetachSession("collapsed", false, snapped, pos, liveLen);
                }
              }
            })
            .catch(() => {})
            .finally(() => {
              fl.cursorInFlight = false;
            });
        }

        const sTarget = projectCursorToS(fl.cursor.x, fl.cursor.y, m);
        const minTopS = m.sTL + STAGE_W / 2;
        const maxTopS = m.sTR - STAGE_W / 2;
        // Tight, critically-damped tracking locked strictly along the top screen edge
        const accel = 520 * (sTarget - fl.s) - 45 * fl.v;
        fl.v = Math.max(-2800, Math.min(2800, fl.v + accel * dt));
        fl.s = Math.max(minTopS, Math.min(maxTopS, fl.s + fl.v * dt));
      } else if (fl.mode === "coast") {
        // Critically damped settle onto exact dock pixel (zero overshoot/slosh)
        const accel = 300 * (fl.sGoal - fl.s) - 35 * fl.v;
        fl.v += accel * dt;
        fl.s += fl.v * dt;

        if (Math.abs(fl.s - fl.sGoal) < 1.2 && Math.abs(fl.v) < 18) {
          fl.s = fl.sGoal;
          fl.v = 0;
          const { winX, winY } = windowOriginForS(fl.s, m);
          const geom = paintFlowFrame(fl.s, 0, winX, winY, m, fl.flowLen, 1);
          finishFlowAndSave(fl.s, m, { w: geom.width, h: geom.height, e: geom.ear, r: geom.radius });
          return;
        }
      } else if (fl.mode === "return") {
        // Crisp, critically-damped bezel glide to top-center
        const dist = fl.sGoal - fl.s;
        const accel = 200 * dist - 28.5 * fl.v;
        fl.v = Math.max(-2400, Math.min(2400, fl.v + accel * dt));
        fl.s += fl.v * dt;

        if (Math.abs(fl.s - fl.sGoal) < 1.2 && Math.abs(fl.v) < 20) {
          fl.s = fl.sGoal;
          fl.v = 0;
          const { winX, winY } = windowOriginForS(fl.s, m);
          const geom = paintFlowFrame(fl.s, 0, winX, winY, m, fl.flowLen, 1);
          finishFlowAndSave(fl.s, m, { w: geom.width, h: geom.height, e: geom.ear, r: geom.radius });
          return;
        }
      }

      const { winX, winY } = windowOriginForS(fl.s, m);
      pushWindowPos(winX, winY);
      paintFlowFrame(fl.s, fl.v, winX, winY, m, fl.flowLen, fl.hideAlpha);

      fl.rafId = requestAnimationFrame(tick);
    };

    fl.rafId = requestAnimationFrame(tick);
  };

  // Live handoff from DetachStage back into perimeter edge/side drag when pulled back onto a corner or bezel
  const resumePerimeterRef = useRef<(payload: ResumePerimeterPayload) => void>(() => {});
  resumePerimeterRef.current = async (payload: ResumePerimeterPayload) => {
    try {
      const ctx = lastCtxRef.current ?? (await invoke<PerimeterContext>("get_perimeter_ctx"));
      lastCtxRef.current = ctx;
      const m = createPerimeterMetrics(ctx.monWidth, ctx.monHeight);
      const fl = flowRef.current;

      // Resume at exact projected perimeter coordinate matching Rust's pre-positioned (winX, winY)
      const sStart = projectCursorToS(payload.cursorX, payload.cursorY, m);

      detachingRef.current = false;
      reattachCooldownUntilRef.current = performance.now() + 500;
      fl.metrics = m;
      fl.s = sStart;
      fl.v = 0;
      fl.flowLen = 104;
      fl.flowLenVel = 0;
      fl.hideAlpha = 1;
      fl.cursor = { x: payload.cursorX, y: payload.cursorY, leftDown: true };
      fl.cursorInFlight = false;
      fl.mode = "drag";

      const { winX, winY } = windowOriginForS(fl.s, m);
      fl.lastWinX = payload.winX;
      fl.lastWinY = payload.winY;
      pushWindowPos(winX, winY);
      paintFlowFrame(fl.s, 0, winX, winY, m, fl.flowLen, 1);

      setIsFlowing(true);
      runFlowLoop();
    } catch {
      invoke("set_drag_active", { active: false }).catch(() => {});
    }
  };

  useEffect(() => {
    const unlisten = listen<ResumePerimeterPayload>("island://resume-perimeter-drag", (event) => {
      resumePerimeterRef.current(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const startPerimeterReturnToCenter = async () => {
    try {
      const ctx = await invoke<PerimeterContext>("get_perimeter_ctx");
      const m = createPerimeterMetrics(ctx.monWidth, ctx.monHeight);
      const sStart = dockToS(ctx.dock, m);
      if (Math.abs(sStart - m.sCenter) < 12) return;

      const fl = flowRef.current;
      fl.metrics = m;
      fl.s = sStart;
      // Seed exact starting pill length & zero hideAlpha for seamless snapped -> flow morph
      fl.flowLen = getCurrentSnappedLength(ctx.dock.edge);
      fl.flowLenVel = 0;
      fl.hideAlpha = 0;
      // Kickstart with gentle directional impulse along the bezel
      fl.v = Math.sign(m.sCenter - sStart) * 240;
      fl.sGoal = m.sCenter;
      fl.mode = "return";
      fl.lastWinX = ctx.winXLogical;
      fl.lastWinY = ctx.winYLogical;

      setIsFlowing(true);
      runFlowLoop();
    } catch {
      // Ignore if context unavailable
    }
  };

  const handleExpandedWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isExpanded || Math.abs(e.deltaY) < 6) return;

    const target = e.target as HTMLElement | null;
    if (target?.closest('[role="slider"]')) return;

    const scrollEl = target?.closest(".tool-scroll, .mixer-devices, .note-page") as HTMLElement | null;
    if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 2) {
      const scrollingDown = e.deltaY > 0;
      const atTop = scrollEl.scrollTop <= 1;
      const atBottom = scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 2;
      if ((scrollingDown && !atBottom) || (!scrollingDown && !atTop)) {
        return;
      }
    }

    const now = performance.now();
    if (now - lastWheelSwitchRef.current < 210) return;
    lastWheelSwitchRef.current = now;

    const dir = e.deltaY > 0 ? 1 : -1;
    const next = ((activeWidget + dir + 10) % 10) as WidgetIndex;
    onSelectWidget(next);
  };

  const handlePillPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (isExpanded || userHidden || e.button !== 0 || detachingRef.current) return;
    closeContextMenu();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerRef.current = {
      down: true,
      moved: false,
      detached: false,
      startX: e.screenX,
      startY: e.screenY,
    };

    // Pre-warm perimeter metrics for instant top-edge drag or downward pull-off kickoff
    invoke<PerimeterContext>("get_perimeter_ctx")
      .then((ctx) => {
        lastCtxRef.current = ctx;
        const m = createPerimeterMetrics(ctx.monWidth, ctx.monHeight);
        const fl = flowRef.current;
        if (fl.mode === "idle") {
          fl.metrics = m;
          fl.s = dockToS(ctx.dock, m);
          fl.v = 0;
          fl.lastWinX = ctx.winXLogical;
          fl.lastWinY = ctx.winYLogical;
        }
      })
      .catch(() => {});
  };

  const handlePillPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const p = pointerRef.current;
    if (!p.down || p.detached) return;

    const dx = e.screenX - p.startX;
    const dy = e.screenY - p.startY;
    const dist = Math.hypot(dx, dy);

    if (!p.moved && dist > 7) {
      p.moved = true;
      if (singleClickTimerRef.current) {
        window.clearTimeout(singleClickTimerRef.current);
        singleClickTimerRef.current = null;
      }

      const inwardDelta = dy;
      const tangentDelta = Math.abs(dx);

      // Decide immediately at 7px: pulling downward enters the Navisle break-free pull directly
      if (inwardDelta > 4 && inwardDelta > tangentDelta * 0.85) {
        p.detached = true;
        void kickoffDetachSession("collapsed");
        return;
      }

      const fl = flowRef.current;
      invoke("set_drag_active", { active: true }).catch(() => {});
      invoke<CursorLogicalPos>("get_cursor_logical")
        .then((pos) => {
          fl.cursor = pos;
          if (fl.metrics && !detachingRef.current) {
            fl.flowLen = getCurrentSnappedLength(dockEdge);
            fl.flowLenVel = 0;
            fl.hideAlpha = 0;
            fl.mode = "drag";
            setIsFlowing(true);
            runFlowLoop();
          }
        })
        .catch(() => {});
    }
  };

  const handlePillPointerUp = () => {
    const p = pointerRef.current;
    if (!p.down) return;
    const wasDrag = p.moved;
    const wasDetached = p.detached;
    p.down = false;
    p.moved = false;
    p.detached = false;

    if (wasDetached) return;

    if (wasDrag) {
      const fl = flowRef.current;
      if (fl.mode === "drag" && fl.metrics) {
        const sStop = fl.s + fl.v / 14;
        fl.sGoal = snapSToExactDock(sStop, fl.metrics).exactS;
        fl.mode = "coast";
      } else if (fl.mode === "idle") {
        invoke("set_drag_active", { active: false }).catch(() => {});
      }
      return;
    }

    if (!isExpanded) {
      const now = performance.now();
      if (now - lastClickTimeRef.current < 260) {
        lastClickTimeRef.current = 0;
        if (singleClickTimerRef.current) {
          window.clearTimeout(singleClickTimerRef.current);
          singleClickTimerRef.current = null;
        }
        startPerimeterReturnToCenter();
      } else {
        lastClickTimeRef.current = now;
        singleClickTimerRef.current = window.setTimeout(() => {
          singleClickTimerRef.current = null;
          onToggleExpand();
        }, 200);
      }
    }
  };

  const handleExpandedPullDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!isExpanded || e.button !== 0 || detachingRef.current) return;
    closeContextMenu();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    expandedPullRef.current = {
      down: true,
      triggered: false,
      startX: e.screenX,
      startY: e.screenY,
    };
    invoke("set_drag_active", { active: true }).catch(() => {});
    invoke<PerimeterContext>("get_perimeter_ctx")
      .then((ctx) => {
        lastCtxRef.current = ctx;
      })
      .catch(() => {});
  };

  const handleExpandedPullMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const ep = expandedPullRef.current;
    if (!ep.down || ep.triggered) return;
    const dx = e.screenX - ep.startX;
    const dy = e.screenY - ep.startY;
    const pulled = dy > 8 || Math.hypot(dx, dy) > 14;
    if (pulled) {
      ep.triggered = true;
      void kickoffDetachSession("expanded");
    }
  };

  const handleExpandedPullUp = () => {
    const ep = expandedPullRef.current;
    if (!ep.down) return;
    const wasTriggered = ep.triggered;
    ep.down = false;
    ep.triggered = false;
    if (!wasTriggered) {
      invoke("set_drag_active", { active: false }).catch(() => {});
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (userHidden || detachHidden || isFlowing) return;
    e.stopPropagation();

    onCloseNoisePopup();
    const rect = stageRef.current?.getBoundingClientRect();
    const localX = rect ? e.clientX - rect.left : TOP_CX;
    const localY = rect ? e.clientY - rect.top : 24;
    const menuX = Math.max(12, Math.min(STAGE_W - CTX_MENU_W - 12, Math.round(localX - 24)));
    const menuY = isExpanded
      ? Math.max(36, Math.min(STAGE_H - CTX_MENU_H - 12, Math.round(localY + 4)))
      : 38;

    setContextMenu({ open: true, x: menuX, y: menuY });
    invoke("update_popup_region", {
      popup: { x: menuX, y: menuY, width: CTX_MENU_W, height: CTX_MENU_H },
    }).catch(() => {});
  };

  const handleHiddenGrabDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!userHidden || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    hiddenGrabRef.current = {
      down: true,
      startY: e.screenY,
      maxDy: 0,
      restored: false,
    };
    invoke("set_drag_active", { active: true }).catch(() => {});
    setPullRevealDepth(10);
  };

  const handleHiddenGrabMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = hiddenGrabRef.current;
    if (!g.down || g.restored) return;
    const dy = Math.max(0, e.screenY - g.startY);
    g.maxDy = Math.max(g.maxDy, dy);
    setPullRevealDepth(Math.min(40, 10 + dy * 0.85));

    // Pulling downward >= 18px smoothly pops the island right back onto the top edge!
    if (dy >= 18) {
      g.restored = true;
      g.down = false;
      setPullRevealDepth(null);
      invoke("set_drag_active", { active: false }).catch(() => {});
      onRestoreFromHidden();
    }
  };

  const handleHiddenGrabUp = () => {
    const g = hiddenGrabRef.current;
    if (!g.down) return;
    const wasRestored = g.restored;
    const maxDy = g.maxDy;
    g.down = false;
    g.restored = false;
    setPullRevealDepth(null);
    invoke("set_drag_active", { active: false }).catch(() => {});

    // Clicking the peeking bump OR releasing after a partial pull (>= 14px) brings the island right back
    if (!wasRestored && (maxDy < 8 || maxDy >= 14)) {
      onRestoreFromHidden();
    }
  };

  const isOffCenter = Math.abs((dock.offsetRatio ?? 500) - 500) > 10;

  return (
    <div
      ref={stageRef}
      className={`island-stage edge-${dockEdge} ${fullscreenHidden ? "is-fullscreen-hidden" : ""} ${detachHidden ? "is-detach-hidden" : ""} ${isHovered ? "is-hovered" : ""}`.trim()}
      style={{ width: `${STAGE_W}px`, height: `${STAGE_H}px` }}
      role="region"
      aria-label="Dynamic Island"
      onContextMenu={handleContextMenu}
    >
      <svg
        className="island-svg"
        width={STAGE_W}
        height={STAGE_H}
        viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
        style={{ width: `${STAGE_W}px`, height: `${STAGE_H}px` }}
        aria-hidden="true"
      >
        <path ref={shadowPathRef} className="island-shadow" />
        <path ref={fillPathRef} className="island-body" />
      </svg>

      <div ref={clipDivRef} className="island-clip" onWheel={handleExpandedWheel}>
        <button
          type="button"
          className="island-toggle"
          aria-expanded={isExpanded}
          aria-label="Open, pull down to detach, drag along top edge, right-click for menu, or double-click to center"
          style={{ pointerEvents: isExpanded || userHidden ? "none" : "auto" }}
          tabIndex={isExpanded || userHidden ? -1 : 0}
          onPointerDown={handlePillPointerDown}
          onPointerMove={handlePillPointerMove}
          onPointerUp={handlePillPointerUp}
          onKeyDown={(e) => {
            if (!isExpanded && !userHidden && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onToggleExpand();
            }
          }}
        />

        <div
          ref={compactLayerRef}
          className={`island-layer compact ${isToast ? "is-toast" : ""} ${isIdle ? "is-idle" : ""}`.trim()}
          aria-hidden={isExpanded || userHidden}
        >
          {compactContent}
        </div>

        <div
          ref={expandedLayerRef}
          className={`island-layer expanded ${isExpanded && !userHidden ? "is-interactive" : ""}`.trim()}
          aria-hidden={!isExpanded || userHidden}
        >
          {expandedContent}
          <SwitcherRail activeIndex={activeWidget} onSelect={onSelectWidget} awake={isHovered} />
          <button
            type="button"
            className="island-pull-handle"
            aria-label="Pull down to detach island into larger floating window"
            tabIndex={isExpanded && !userHidden ? 0 : -1}
            onPointerDown={handleExpandedPullDown}
            onPointerMove={handleExpandedPullMove}
            onPointerUp={handleExpandedPullUp}
            onPointerCancel={handleExpandedPullUp}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (isExpanded && !userHidden && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                void kickoffDetachSession("expanded", true);
              }
            }}
          >
            <span className="island-pull-bar" aria-hidden="true" />
          </button>
        </div>
      </div>

      {userHidden && !detachHidden && (
        <button
          type="button"
          className="island-hidden-grab"
          aria-label="Pull down or click to bring MyIsland back onto screen"
          onPointerDown={handleHiddenGrabDown}
          onPointerMove={handleHiddenGrabMove}
          onPointerUp={handleHiddenGrabUp}
          onPointerCancel={handleHiddenGrabUp}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onRestoreFromHidden();
            }
          }}
        />
      )}

      {contextMenu.open && !userHidden && !detachHidden && (
        <div
          className="island-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          role="menu"
          aria-label="MyIsland menu"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            type="button"
            className="island-ctx-item"
            role="menuitem"
            onClick={() => {
              closeContextMenu();
              onHideIsland();
            }}
          >
            <ArrowUp size={14} weight="regular" />
            <span>Hide for now</span>
          </button>
          <button
            type="button"
            className="island-ctx-item"
            role="menuitem"
            onClick={() => {
              closeContextMenu();
              void kickoffDetachSession(isExpanded ? "expanded" : "collapsed", true);
            }}
          >
            <CornersOut size={14} weight="regular" />
            <span>Open Window</span>
          </button>
          <button
            type="button"
            className="island-ctx-item"
            role="menuitem"
            disabled={!isOffCenter}
            onClick={() => {
              closeContextMenu();
              void startPerimeterReturnToCenter();
            }}
          >
            <ArrowsInLineHorizontal size={14} weight="regular" />
            <span>Center on top</span>
          </button>
          <div className="island-ctx-sep" role="separator" />
          <button
            type="button"
            className="island-ctx-item is-danger"
            role="menuitem"
            onClick={() => {
              closeContextMenu();
              invoke("quit_app").catch(() => {});
            }}
          >
            <Power size={14} weight="regular" />
            <span>Quit MyIsland</span>
          </button>
        </div>
      )}

      {popupContent && !contextMenu.open && !userHidden && (
        <div className="island-popups">{popupContent}</div>
      )}
    </div>
  );
}
