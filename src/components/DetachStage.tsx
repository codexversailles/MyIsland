import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DockPosition, TOP_SPECS } from "../engine/useIslandSpring";
import { STAGE_W } from "../engine/perimeterTrack";
import {
  clamp,
  createEmptyScene,
  DETACHED_WIN_H,
  DETACHED_WIN_R,
  DETACHED_WIN_W,
  DetachStartPayload,
  easeInOutCubic,
  easeOutCubic,
  evaluateCapillaryBlop,
  evaluateDropletFall,
  evaluateTensionCollapse,
  getTopCenterReturnSpec,
  lerp,
  LiquidScene,
  RayleighModeState,
  stepRayleighModes,
  Vec2,
} from "../engine/liquidPhysics";
import { LiquidRenderer } from "../engine/liquidShader";

interface CursorLogicalPos {
  x: number;
  y: number;
  leftDown: boolean;
}

type DetachPhase =
  | "hidden"
  | "peeling"
  | "launching"
  | "blooming"
  | "open"
  | "crumpling"
  | "dropping"
  | "blopping"
  | "retracting"
  | "reduced-exit";

interface SpringVal {
  val: number;
  vel: number;
  target: number;
}

function stepSpring(s: SpringVal, dt: number, k: number, c: number): boolean {
  const force = -k * (s.val - s.target) - c * s.vel;
  s.vel += force * dt;
  s.val += s.vel * dt;
  if (Math.abs(s.val - s.target) < 0.08 && Math.abs(s.vel) < 0.4) {
    s.val = s.target;
    s.vel = 0;
    return false;
  }
  return true;
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

const LAUNCH_DURATION_S = 0.115;
const CRUMPLE_DURATION_S = 0.235;
const DROP_DURATION_S = 0.255;
const BLOP_DURATION_S = 0.52;
const RETRACT_DURATION_S = 0.22;

// Navisle-style tight vertical pull distances (logical px downward from grab)
const SNAP_PULL_COLLAPSED = 42;
const RELEASE_OPEN_COLLAPSED = 28;
const SNAP_PULL_EXPANDED = 40;
const RELEASE_OPEN_EXPANDED = 26;

function resolveTopDockFromX(x: number, monWidth: number): { dock: DockPosition; exactAnchorX: number } {
  const usableW = Math.max(1, monWidth - STAGE_W);
  const winX = clamp(x - STAGE_W * 0.5, 0, usableW);
  const ratio = clamp(Math.round((winX / usableW) * 1000), 0, 1000);
  const exactAnchorX = usableW * (ratio / 1000) + STAGE_W * 0.5;
  return {
    dock: { edge: "top", offsetRatio: ratio, cornerBend: 0 },
    exactAnchorX,
  };
}

export function DetachStage() {
  const [shellState, setShellState] = useState<"closed" | "open" | "reduced-open" | "reduced-exit">("closed");
  const [shellBounds, setShellBounds] = useState({
    left: 0,
    top: 0,
    width: DETACHED_WIN_W,
    height: DETACHED_WIN_H,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<LiquidRenderer | null>(null);
  const canvasShellRef = useRef<HTMLDivElement | null>(null);

  const engineRef = useRef({
    phase: "hidden" as DetachPhase,
    rafId: 0,
    lastTs: 0,
    elapsed: 0,
    phaseTime: 0,
    payload: null as DetachStartPayload | null,
    reducedMotion: false,
    cursor: { x: 0, y: 0, leftDown: true } as CursorLogicalPos,
    cursorInFlight: false,
    // Navisle horizontal-pill + catenoid capillary bridge state (strictly top-locked)
    peelStartY: 16,
    curX: 960,
    curXVel: 0,
    curGap: 0,
    curGapVel: 0,
    curPillW: TOP_SPECS.idle.w,
    curPillH: TOP_SPECS.idle.h,
    curPillR: TOP_SPECS.idle.r,
    snappedFree: false,
    snapRecoil: 0,
    lastBridgeX: 960,
    lastBridgeWaist: 0,
    lastBridgeFlare: 0,
    lastBridgeSmooth: 0,
    lastBridgeEarK: 0,
    // Automatic pinch-off & glide into centered window (if released mid-filament)
    launchStartPos: { x: 0, y: 0 } as Vec2,
    launchCurPos: { x: 0, y: 0 } as Vec2,
    launchVel: { x: 0, y: 0 } as Vec2,
    launchStartW: TOP_SPECS.idle.w,
    launchStartH: TOP_SPECS.idle.h,
    launchStartR: 16,
    launchBridgeX: 960,
    launchBridgeWaist: 0,
    launchBridgeFlare: 0,
    launchBridgeSmooth: 0,
    launchBridgeEarK: 0,
    modes: { a2: 0, v2: 0, a3: 0, v3: 0, axisAngle: Math.PI / 2 } as RayleighModeState,
    // Bloom spring state into centered 760x500 window
    bloomCx: { val: 0, vel: 0, target: 0 } as SpringVal,
    bloomCy: { val: 0, vel: 0, target: 0 } as SpringVal,
    bloomW: { val: TOP_SPECS.idle.w, vel: 0, target: DETACHED_WIN_W } as SpringVal,
    bloomH: { val: TOP_SPECS.idle.h, vel: 0, target: DETACHED_WIN_H } as SpringVal,
    bloomR: { val: 16, vel: 0, target: DETACHED_WIN_R } as SpringVal,
    // Open window clamped dimensions
    openWinW: DETACHED_WIN_W,
    openWinH: DETACHED_WIN_H,
    // Dismiss flight / return dock state (dismiss ALWAYS drops to top-center)
    dropStart: { x: 0, y: 0 } as Vec2,
    returnDock: { edge: "top", offsetRatio: 500, cornerBend: 0 } as DockPosition,
    returnAnchorCoord: 960,
    returnW: TOP_SPECS.idle.w,
    returnH: TOP_SPECS.idle.h,
    returnE: TOP_SPECS.idle.e,
    returnR: TOP_SPECS.idle.r,
    // Retract snapshot (push back home into top notch)
    retractStartX: 960,
    retractTargetX: 960,
    retractStartGap: 0,
    retractStartW: TOP_SPECS.idle.w,
    retractStartH: TOP_SPECS.idle.h,
    retractStartR: TOP_SPECS.idle.r,
    retractStartWaist: 0,
    retractStartFlare: 0,
    retractStartSmooth: 0,
    retractStartEarK: 0,
    handingOff: false,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas && !rendererRef.current) {
      try {
        rendererRef.current = new LiquidRenderer(canvas);
        rendererRef.current.syncSize(window.innerWidth || 1920, window.innerHeight || 1080);
        rendererRef.current.clear();
      } catch {
        rendererRef.current = null;
      }
    }

    const renderScene = (scene: LiquidScene) => {
      rendererRef.current?.render(scene);
    };

    const clearCanvas = () => {
      rendererRef.current?.clear();
    };

    /**
     * Zero-glitch hide protocol:
     * 1) Wait 2 rAFs so `island` commits on DWM at exact same pixels
     * 2) Clear WebGL buffer to empty transparent (0,0,0,0)
     * 3) Wait 2 more rAFs so WebView2 presents the cleared buffer before hiding `detach-stage`
     */
    const flushAndHideStage = () => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          clearCanvas();
          setShellState("closed");
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (engineRef.current.phase === "hidden") {
                invoke("hide_detach_stage").catch(() => {});
              }
              engineRef.current.handingOff = false;
            });
          });
        });
      });
    };

    const completeReturnToIsland = (dockToApply: DockPosition) => {
      const st = engineRef.current;
      if (st.handingOff) return;
      st.handingOff = true;
      st.phase = "hidden";
      if (st.rafId) {
        cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }

      invoke("finish_detach_to_island", { dock: dockToApply }).catch(() => {});
      flushAndHideStage();
    };

    const openSettledWindow = (p: DetachStartPayload, reduced: boolean) => {
      const st = engineRef.current;
      const winW = Math.min(DETACHED_WIN_W, Math.max(360, p.monWidth - 64));
      const winH = Math.min(DETACHED_WIN_H, Math.max(260, p.monHeight - 88));
      const left = Math.round((p.monWidth - winW) / 2);
      const top = Math.round((p.monHeight - winH) / 2);

      st.openWinW = winW;
      st.openWinH = winH;
      st.phase = "open";
      st.phaseTime = 0;
      if (st.rafId) {
        cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }

      if (reduced) {
        clearCanvas();
      } else {
        // Render 1 exact static shadowless matte 760x500 WebGL frame (preserved at 0% CPU while open)
        const settledScene = createEmptyScene(p.monWidth, p.monHeight);
        settledScene.bodyActive = 1;
        settledScene.bodyX = p.monWidth * 0.5;
        settledScene.bodyY = p.monHeight * 0.5;
        settledScene.bodyHalfW = winW * 0.5;
        settledScene.bodyHalfH = winH * 0.5;
        settledScene.bodyRad = DETACHED_WIN_R;
        settledScene.bodyRot = 0;
        settledScene.sheen = 0;
        renderScene(settledScene);
      }

      setShellBounds({ left, top, width: winW, height: winH });
      setShellState(reduced ? "reduced-open" : "open");

      invoke("update_detach_mode", {
        dragging: false,
        interactiveRect: { x: left, y: top, width: winW, height: winH },
        allowOutsideDismiss: true,
      }).catch(() => {});
    };

    const commitPullToWindow = (p: DetachStartPayload) => {
      const st = engineRef.current;
      invoke("update_detach_mode", {
        dragging: false,
        interactiveRect: null,
        allowOutsideDismiss: false,
      }).catch(() => {});

      if (st.reducedMotion) {
        openSettledWindow(p, true);
        return;
      }

      const bodyY = st.curGap + st.curPillH * 0.5;
      const targetW = Math.min(DETACHED_WIN_W, Math.max(360, p.monWidth - 64));
      const targetH = Math.min(DETACHED_WIN_H, Math.max(260, p.monHeight - 88));

      // If already broken free from the top bezel, spring straight from the floating horizontal pill into the window!
      if (st.snappedFree || st.lastBridgeWaist <= 0.4) {
        st.bloomCx = { val: st.curX, vel: st.curXVel * 0.35, target: p.monWidth * 0.5 };
        st.bloomCy = { val: bodyY, vel: 260, target: p.monHeight * 0.5 };
        st.bloomW = { val: st.curPillW, vel: 360, target: targetW };
        st.bloomH = { val: st.curPillH, vel: 280, target: targetH };
        st.bloomR = { val: st.curPillR, vel: 0, target: DETACHED_WIN_R };
        st.phase = "blooming";
        st.phaseTime = 0;
        return;
      }

      // Otherwise rapidly pinch off the remaining catenoid filament while gliding toward center
      st.launchStartPos = { x: st.curX, y: bodyY };
      st.launchCurPos = { x: st.curX, y: bodyY };
      st.launchStartW = st.curPillW;
      st.launchStartH = st.curPillH;
      st.launchStartR = st.curPillR;
      st.launchBridgeX = st.lastBridgeX;
      st.launchBridgeWaist = st.lastBridgeWaist;
      st.launchBridgeFlare = st.lastBridgeFlare;
      st.launchBridgeSmooth = st.lastBridgeSmooth;
      st.launchBridgeEarK = st.lastBridgeEarK;
      st.modes = {
        a2: -0.025,
        v2: 1.5,
        a3: 0,
        v3: 0,
        axisAngle: Math.PI * 0.5,
      };
      st.phase = "launching";
      st.phaseTime = 0;
    };

    const startLoop = () => {
      const st = engineRef.current;
      if (st.rafId) cancelAnimationFrame(st.rafId);
      st.lastTs = performance.now();

      const tick = (now: number) => {
        const p = st.payload;
        if (!p || st.phase === "hidden" || st.phase === "open") {
          st.rafId = 0;
          return;
        }

        const dt = Math.min(0.032, Math.max(0.001, (now - st.lastTs) / 1000));
        st.lastTs = now;
        st.elapsed += dt;
        st.phaseTime += dt;

        if (st.phase === "peeling" && !st.cursorInFlight) {
          st.cursorInFlight = true;
          invoke<CursorLogicalPos>("get_cursor_logical")
            .then((pos) => {
              st.cursor = pos;
            })
            .catch(() => {})
            .finally(() => {
              st.cursorInFlight = false;
            });
        }

        const scene = createEmptyScene(p.monWidth, p.monHeight);

        if (st.phase === "peeling") {
          const pullDist = Math.max(0, st.cursor.y - st.peelStartY);
          const snapDist =
            p.startVariant === "expanded" ? SNAP_PULL_EXPANDED : SNAP_PULL_COLLAPSED;
          const releaseDist =
            p.startVariant === "expanded" ? RELEASE_OPEN_EXPANDED : RELEASE_OPEN_COLLAPSED;

          // Locked strictly to top edge with tight, restrained horizontal & vertical travel
          const minX = STAGE_W * 0.5;
          const maxX = Math.max(minX, p.monWidth - STAGE_W * 0.5);
          const dxFromGrab = st.cursor.x - p.cursorX;
          const targetX = clamp(p.anchorX + dxFromGrab * (st.snappedFree ? 0.35 : 0.22), minX, maxX);
          const accX = 380 * (targetX - st.curX) - 38 * st.curXVel;
          st.curXVel = clamp(st.curXVel + accX * dt, -3000, 3000);
          st.curX = clamp(st.curX + st.curXVel * dt, minX, maxX);

          // Check break-free snap and push-back-home re-wetting
          const uAttach = clamp(pullDist / snapDist, 0, 1);
          if (!st.snappedFree && pullDist >= snapDist && st.curGap >= 14) {
            st.snappedFree = true;
            st.snapRecoil = 1.0;
            st.modes = {
              a2: -0.024,
              v2: 1.6,
              a3: 0,
              v3: 0,
              axisAngle: Math.PI * 0.5,
            };
          } else if (st.snappedFree && pullDist < 16) {
            // Pushing the floating pill back up toward the top bezel smoothly re-wets the meniscus!
            st.snappedFree = false;
          }

          if (st.snapRecoil > 0) {
            st.snapRecoil = Math.max(0, st.snapRecoil - dt / 0.085);
          }

          // Compact vertical gap between y=0 and top edge of horizontal pill (17px at snap, max 26px)
          let targetGap: number;
          if (st.snappedFree) {
            const excess = Math.min(7, Math.max(0, pullDist - snapDist) * 0.08);
            targetGap = 19 + excess;
          } else {
            targetGap = lerp(0, 17, Math.pow(uAttach, 0.9));
          }

          const accGap = 420 * (targetGap - st.curGap) - 36 * st.curGapVel;
          st.curGapVel += accGap * dt;
          st.curGap = Math.max(0, st.curGap + st.curGapVel * dt);

          // Maintain exact full-width horizontal pill silhouette (contracting smoothly if started from expanded)
          const morphT = st.snappedFree ? 1 : easeOutCubic(clamp(uAttach / 0.55, 0, 1));
          const targetPillW = p.restW;
          const targetPillH = p.restH;
          const curW = lerp(p.pillW, targetPillW, morphT);
          const curH = lerp(p.pillH, targetPillH, morphT);
          const curR = lerp(
            p.pillR,
            targetPillH * 0.5,
            st.snappedFree ? 1 : clamp(uAttach / 0.45, 0, 1)
          );
          st.curPillW = curW;
          st.curPillH = curH;
          st.curPillR = curR;

          stepRayleighModes(st.modes, dt, 0, 0);

          const bodyY = st.curGap + curH * 0.5;
          const im = st.snappedFree ? 1 : smoothstep01(st.curGap / 5.5);

          if (im < 0.98 && !st.snappedFree) {
            // Seamless Frame-0 resting notch crossfade over first 5.5px of downward movement
            const remain = 1 - im;
            scene.bezelActive = 1;
            scene.bezelEdge = 0;
            scene.bezelAnchor = lerp(p.anchorX, st.curX, im);
            scene.bezelHalfSpan = curW * 0.5;
            scene.bezelDepth = Math.max(0.4, curH * remain);
            scene.bezelEar = p.pillE * remain;
            scene.bezelRad = clamp(p.pillR, 2, Math.min(scene.bezelHalfSpan, scene.bezelDepth * 0.49));
            scene.bridgeK = 8 * im * remain;
          }

          if (im > 0.02 || st.snappedFree) {
            scene.bodyActive = 1;
            scene.bodyX = st.curX;
            scene.bodyY = bodyY;
            scene.bodyHalfW = curW * 0.5;
            scene.bodyHalfH = curH * 0.5;
            scene.bodyRad = Math.min(curR, curH * 0.5);
            scene.bodyRot = 0;
            scene.bodyAngle = st.modes.axisAngle;
            scene.modeA2 = st.modes.a2;
            scene.modeA3 = 0;
          }

          let bridgeWaist = 0;
          let bridgeFlare = 0;
          let bridgeSmooth = 0;
          let bridgeEarK = 0;
          const bridgeX = lerp(p.anchorX, st.curX, 0.72);

          if (!st.snappedFree && im > 0.02) {
            // Exact Navisle concave catenoid bridge -> razor-thin central filament pinch!
            const gapFrac = clamp(st.curGap / 17, 0, 1);
            const pinch = clamp((gapFrac - 0.06) / 0.9, 0, 1);
            const remain = Math.pow(Math.max(0, 1 - Math.pow(pinch, 1.1)), 1.05);
            const maxWaist = Math.min(curW * 0.34, 62);
            bridgeWaist = lerp(1.4, maxWaist, remain) * im;
            bridgeFlare = lerp(3.5, 16, remain) * im;
            bridgeSmooth = lerp(7.5, 13.0, remain) * im;
            bridgeEarK = lerp(7.5, 13.0, remain) * im;

            if (bridgeWaist > 0.1) {
              scene.topBridgeActive = 1;
              scene.topBridgeX = bridgeX;
              scene.topBridgeWaist = bridgeWaist;
              scene.topBridgeFlare = bridgeFlare;
              scene.topBridgeSmooth = bridgeSmooth;
              scene.topBridgeEarK = bridgeEarK;
            }
          } else if (st.snappedFree && st.snapRecoil > 0.02) {
            // Crisp 80ms receding liquid cusp right on y=0 after the capillary filament snaps (Frame 5.5)
            const rc = st.snapRecoil * st.snapRecoil;
            scene.bezelActive = 1;
            scene.bezelEdge = 0;
            scene.bezelAnchor = st.lastBridgeX;
            scene.bezelHalfSpan = Math.max(2, 7 * rc);
            scene.bezelDepth = Math.max(0.4, 4.5 * rc);
            scene.bezelEar = 7 * rc;
            scene.bezelRad = Math.max(0.5, scene.bezelDepth * 0.45);
          }

          scene.sheen = st.snappedFree ? 0.22 : uAttach * 0.38;
          renderScene(scene);

          st.lastBridgeX = bridgeX;
          st.lastBridgeWaist = bridgeWaist;
          st.lastBridgeFlare = bridgeFlare;
          st.lastBridgeSmooth = bridgeSmooth;
          st.lastBridgeEarK = bridgeEarK;

          // ONLY opens the window when the user lets go of the mouse button!
          if (!st.cursor.leftDown) {
            if (st.snappedFree || pullDist >= releaseDist) {
              commitPullToWindow(p);
            } else {
              // Released close to top bezel -> snap smoothly back home into top notch
              const { dock: targetDock, exactAnchorX } = resolveTopDockFromX(st.curX, p.monWidth);
              const isCompact = p.restW > TOP_SPECS.idle.w + 4;
              const spec = TOP_SPECS[isCompact ? "compact" : "idle"];
              st.returnDock = targetDock;
              st.returnAnchorCoord = exactAnchorX;
              st.returnW = spec.w;
              st.returnH = spec.h;
              st.returnE = spec.e;
              st.returnR = spec.r;
              st.retractStartX = st.curX;
              st.retractTargetX = exactAnchorX;
              st.retractStartGap = st.curGap;
              st.retractStartW = curW;
              st.retractStartH = curH;
              st.retractStartR = curR;
              st.retractStartWaist = bridgeWaist;
              st.retractStartFlare = bridgeFlare;
              st.retractStartSmooth = bridgeSmooth;
              st.retractStartEarK = bridgeEarK;
              st.phase = "retracting";
              st.phaseTime = 0;

              invoke("update_detach_mode", {
                dragging: false,
                interactiveRect: null,
                allowOutsideDismiss: false,
              }).catch(() => {});
            }
          }
        } else if (st.phase === "launching") {
          // Rapid capillary filament snap-off & glide into centered full-window bloom
          const u = clamp(st.phaseTime / LAUNCH_DURATION_S, 0, 1);
          const centerX = p.monWidth * 0.5;
          const centerY = p.monHeight * 0.5;

          const glide = easeInOutCubic(u) * 0.24;
          const prevX = st.launchCurPos.x;
          const prevY = st.launchCurPos.y;
          const curX = lerp(st.launchStartPos.x, centerX, glide);
          const curY = lerp(st.launchStartPos.y, centerY, glide);
          st.launchCurPos = { x: curX, y: curY };
          st.launchVel = {
            x: (curX - prevX) / Math.max(0.004, dt),
            y: (curY - prevY) / Math.max(0.004, dt),
          };

          const pinchU = clamp(u / 0.55, 0, 1);
          const pinchRemain = Math.pow(Math.max(0, 1 - Math.pow(pinchU, 1.25)), 0.9);
          const waist = st.launchBridgeWaist * pinchRemain;
          if (pinchU < 0.96 && waist > 0.2) {
            scene.topBridgeActive = 1;
            scene.topBridgeX = st.launchBridgeX;
            scene.topBridgeWaist = waist;
            scene.topBridgeFlare = st.launchBridgeFlare * pinchRemain;
            scene.topBridgeSmooth = st.launchBridgeSmooth * pinchRemain;
            scene.topBridgeEarK = st.launchBridgeEarK * pinchRemain;
          }

          stepRayleighModes(st.modes, dt, 0, 0);
          const preExpand = easeInOutCubic(u);
          const curW = lerp(st.launchStartW, Math.max(st.launchStartW, 224), preExpand);
          const curH = lerp(st.launchStartH, Math.max(st.launchStartH, 72), preExpand);
          const curR = lerp(st.launchStartR, 28, preExpand);

          scene.bodyActive = 1;
          scene.bodyX = curX;
          scene.bodyY = curY;
          scene.bodyHalfW = curW * 0.5;
          scene.bodyHalfH = curH * 0.5;
          scene.bodyRad = Math.min(curR, curH * 0.5);
          scene.bodyRot = 0;
          scene.bodyAngle = st.modes.axisAngle;
          scene.modeA2 = st.modes.a2;
          scene.sheen = lerp(0.35, 0.2, u);
          renderScene(scene);

          if (u >= 1) {
            const targetW = Math.min(DETACHED_WIN_W, Math.max(360, p.monWidth - 64));
            const targetH = Math.min(DETACHED_WIN_H, Math.max(260, p.monHeight - 88));
            st.bloomCx = { val: curX, vel: st.launchVel.x * 0.65, target: centerX };
            st.bloomCy = { val: curY, vel: st.launchVel.y * 0.65, target: centerY };
            st.bloomW = { val: curW, vel: 420, target: targetW };
            st.bloomH = { val: curH, vel: 320, target: targetH };
            st.bloomR = { val: curR, vel: 0, target: DETACHED_WIN_R };
            st.phase = "blooming";
            st.phaseTime = 0;
          }
        } else if (st.phase === "blooming") {
          const mX = stepSpring(st.bloomCx, dt, 275, 25.0);
          const mY = stepSpring(st.bloomCy, dt, 275, 25.0);
          const mW = stepSpring(st.bloomW, dt, 285, 24.8);
          const mH = stepSpring(st.bloomH, dt, 285, 24.8);
          const mR = stepSpring(st.bloomR, dt, 285, 24.8);
          stepRayleighModes(st.modes, dt, 0, 0);

          const growFrac = clamp(
            (st.bloomH.val - 32) / Math.max(1, st.bloomH.target - 32),
            0,
            1
          );

          scene.bodyActive = 1;
          scene.bodyX = st.bloomCx.val;
          scene.bodyY = st.bloomCy.val;
          scene.bodyHalfW = Math.max(12, st.bloomW.val * 0.5);
          scene.bodyHalfH = Math.max(12, st.bloomH.val * 0.5);
          scene.bodyRad = Math.max(6, st.bloomR.val);
          scene.bodyRot = 0;
          scene.bodyAngle = st.modes.axisAngle;
          scene.modeA2 = st.modes.a2 * (1 - growFrac);
          scene.modeA3 = st.modes.a3 * (1 - growFrac);
          scene.sheen = lerp(0.25, 0.0, growFrac);

          renderScene(scene);

          const settled = (!mX && !mY && !mW && !mH && !mR) || st.phaseTime >= 0.62;
          if (settled) {
            openSettledWindow(p, false);
            return;
          }
        } else if (st.phase === "retracting") {
          // Smooth snap-home back into top bezel notch
          const u = clamp(st.phaseTime / RETRACT_DURATION_S, 0, 1);
          const ease = easeOutCubic(u);
          const curX = lerp(st.retractStartX, st.retractTargetX, ease);
          const curGap = lerp(st.retractStartGap, 0, ease);
          const curW = lerp(st.retractStartW, st.returnW, ease);
          const curH = lerp(st.retractStartH, st.returnH, ease);
          const curR = lerp(st.retractStartR, st.returnR, ease);

          const bz = easeInOutCubic(clamp((u - 0.5) / 0.5, 0, 1));
          const nk = 1 - easeOutCubic(clamp(u / 0.72, 0, 1));

          if (u < 0.96) {
            scene.bodyActive = 1;
            scene.bodyX = curX;
            scene.bodyY = curGap + curH * 0.5;
            scene.bodyHalfW = curW * 0.5;
            scene.bodyHalfH = curH * 0.5;
            scene.bodyRad = Math.min(curR, curH * 0.5);
            scene.bodyRot = 0;
          }

          if (nk > 0.02 && st.retractStartWaist > 0.2) {
            scene.topBridgeActive = 1;
            scene.topBridgeX = curX;
            scene.topBridgeWaist = lerp(st.retractStartWaist, curW * 0.45, 1 - nk);
            scene.topBridgeFlare = st.retractStartFlare * nk;
            scene.topBridgeSmooth = st.retractStartSmooth * nk;
            scene.topBridgeEarK = lerp(st.retractStartEarK, st.returnE * 1.2, 1 - nk);
          }

          if (bz > 0.01) {
            scene.bezelActive = 1;
            scene.bezelEdge = 0;
            scene.bezelAnchor = st.retractTargetX;
            scene.bezelHalfSpan = lerp(curW * 0.5, st.returnW * 0.5, bz);
            scene.bezelDepth = lerp(0.5, st.returnH, bz);
            scene.bezelEar = lerp(0, st.returnE, bz);
            scene.bezelRad = clamp(
              st.returnR,
              2,
              Math.min(scene.bezelHalfSpan, Math.max(2, scene.bezelDepth * 0.49))
            );
          }

          scene.sheen = (1 - ease) * 0.28;
          renderScene(scene);

          if (u >= 1) {
            completeReturnToIsland(st.returnDock);
            return;
          }
        } else if (st.phase === "crumpling") {
          const t = clamp(st.phaseTime / CRUMPLE_DURATION_S, 0, 1);
          const res = evaluateTensionCollapse({
            cx: p.monWidth * 0.5,
            cy: p.monHeight * 0.5,
            winW: st.openWinW,
            winH: st.openWinH,
            t,
            scene,
          });
          renderScene(scene);

          if (t >= 1) {
            st.dropStart = res.dotCenter;
            st.phase = "dropping";
            st.phaseTime = 0;
          }
        } else if (st.phase === "dropping") {
          const t = clamp(st.phaseTime / DROP_DURATION_S, 0, 1);
          evaluateDropletFall({
            startX: st.dropStart.x,
            startY: st.dropStart.y,
            targetX: st.returnAnchorCoord,
            targetY: 0,
            t,
            durationS: DROP_DURATION_S,
            scene,
          });
          renderScene(scene);

          if (t >= 1) {
            st.phase = "blopping";
            st.phaseTime = 0;
          }
        } else if (st.phase === "blopping") {
          const t = clamp(st.phaseTime / BLOP_DURATION_S, 0, 1);
          evaluateCapillaryBlop({
            edge: "top",
            anchorCoord: st.returnAnchorCoord,
            targetW: st.returnW,
            targetH: st.returnH,
            targetE: st.returnE,
            targetR: st.returnR,
            t,
            durationS: BLOP_DURATION_S,
            scene,
          });
          renderScene(scene);

          if (t >= 1) {
            completeReturnToIsland(st.returnDock);
            return;
          }
        }

        st.rafId = requestAnimationFrame(tick);
      };

      st.rafId = requestAnimationFrame(tick);
    };

    const triggerDismiss = () => {
      const st = engineRef.current;
      const p = st.payload;
      if (!p || st.phase !== "open") return;

      invoke("update_detach_mode", {
        dragging: false,
        interactiveRect: null,
        allowOutsideDismiss: false,
      }).catch(() => {});

      // Clicking outside ALWAYS drops back to top-center (middle of top bezel)
      const isCompact = p.restW > TOP_SPECS.idle.w + 4;
      const topCenter = getTopCenterReturnSpec(p.monWidth, isCompact ? "compact" : "idle");
      st.returnDock = topCenter.dock;
      st.returnAnchorCoord = topCenter.anchorX;
      st.returnW = topCenter.w;
      st.returnH = topCenter.h;
      st.returnE = topCenter.e;
      st.returnR = topCenter.r;

      if (st.reducedMotion) {
        st.phase = "reduced-exit";
        setShellState("reduced-exit");
        window.setTimeout(() => {
          completeReturnToIsland(topCenter.dock);
        }, 170);
        return;
      }

      st.phase = "crumpling";
      st.phaseTime = 0;
      setShellState("closed");
      startLoop();
    };

    const unlistenStart = listen<DetachStartPayload>("detach://start", (event) => {
      const p = event.payload;
      const st = engineRef.current;
      if (st.rafId) {
        cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }

      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      st.payload = p;
      st.reducedMotion = reduced;
      st.handingOff = false;
      st.elapsed = 0;
      st.phaseTime = 0;
      st.cursor = { x: p.cursorX, y: p.cursorY, leftDown: true };
      st.cursorInFlight = false;

      st.peelStartY = p.cursorY;
      st.curX = p.anchorX;
      st.curXVel = 0;
      st.curGap = 0;
      st.curGapVel = 0;
      st.curPillW = p.pillW;
      st.curPillH = p.pillH;
      st.curPillR = p.pillR;
      st.snappedFree = false;
      st.snapRecoil = 0;
      st.lastBridgeX = p.anchorX;
      st.lastBridgeWaist = 0;
      st.lastBridgeFlare = 0;
      st.lastBridgeSmooth = 0;
      st.lastBridgeEarK = 0;
      st.modes = { a2: 0, v2: 0, a3: 0, v3: 0, axisAngle: Math.PI * 0.5 };

      rendererRef.current?.syncSize(p.monWidth, p.monHeight);
      setShellState("closed");

      if (p.instantOpen) {
        invoke("update_detach_mode", {
          dragging: false,
          interactiveRect: null,
          allowOutsideDismiss: false,
        }).catch(() => {});
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            invoke("confirm_detach_visible").catch(() => {});
          });
        });
        if (reduced) {
          openSettledWindow(p, true);
          return;
        }
        const targetW = Math.min(DETACHED_WIN_W, Math.max(360, p.monWidth - 64));
        const targetH = Math.min(DETACHED_WIN_H, Math.max(260, p.monHeight - 88));
        st.bloomCx = { val: p.anchorX, vel: 0, target: p.monWidth * 0.5 };
        st.bloomCy = { val: Math.max(24, p.pillH * 0.55), vel: 160, target: p.monHeight * 0.5 };
        st.bloomW = { val: Math.min(p.pillW, 240), vel: 280, target: targetW };
        st.bloomH = { val: Math.min(p.pillH, 120), vel: 200, target: targetH };
        st.bloomR = { val: p.pillR, vel: 0, target: DETACHED_WIN_R };
        st.phase = "blooming";
        startLoop();
        return;
      }

      st.phase = "peeling";

      // Paint initial frame synchronously matching exact top island notch before hiding `island`
      const scene0 = createEmptyScene(p.monWidth, p.monHeight);
      scene0.bezelActive = 1;
      scene0.bezelEdge = 0;
      scene0.bezelAnchor = p.anchorX;
      scene0.bezelHalfSpan = p.pillW * 0.5;
      scene0.bezelDepth = p.pillH;
      scene0.bezelEar = p.pillE;
      scene0.bezelRad = p.pillR;
      renderScene(scene0);

      // Wait 2 rAFs so DWM commits the pixel-identical WebGL frame BEFORE `island` hides
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (engineRef.current.phase !== "hidden") {
            invoke("confirm_detach_visible").catch(() => {});
          }
        });
      });

      startLoop();
    });

    const unlistenDismiss = listen("detach://dismiss", () => {
      triggerDismiss();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && engineRef.current.phase === "open") {
        e.preventDefault();
        triggerDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (engineRef.current.rafId) cancelAnimationFrame(engineRef.current.rafId);
      unlistenStart.then((fn) => fn());
      unlistenDismiss.then((fn) => fn());
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  return (
    <div className="detach-stage">
      <canvas ref={canvasRef} className="detach-gl-canvas" aria-hidden="true" />

      {shellState !== "closed" && (
        <div
          ref={canvasShellRef}
          className={`detach-canvas-shell ${
            shellState === "reduced-open"
              ? "is-reduced-enter"
              : shellState === "reduced-exit"
              ? "is-reduced-exit"
              : ""
          }`.trim()}
          style={{
            left: `${shellBounds.left}px`,
            top: `${shellBounds.top}px`,
            width: `${shellBounds.width}px`,
            height: `${shellBounds.height}px`,
          }}
          role="dialog"
          aria-label="MyIsland detached window"
          tabIndex={-1}
        />
      )}
    </div>
  );
}
