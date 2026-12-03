import { MutableRefObject, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type ShellVariant = "idle" | "compact" | "toast" | "expanded";
export type DockEdge = "top" | "left" | "right";

export interface DockPosition {
  edge: DockEdge;
  offsetRatio: number;
  cornerBend?: number;
}

export interface BlobMotion {
  active: boolean;
  stretchX: number; // -26..26
  stretchY: number; // -26..26
  cornerBend: number; // -100..100
}

export interface ShellSpec {
  w: number;
  h: number;
  e: number;
  r: number;
  expandProgress: number;
}

export const TOP_SPECS: Record<ShellVariant, ShellSpec> = {
  idle: { w: 184, h: 32, e: 8, r: 13, expandProgress: 0 },
  compact: { w: 204, h: 32, e: 8, r: 13, expandProgress: 0 },
  toast: { w: 306, h: 32, e: 8, r: 13, expandProgress: 0 },
  expanded: { w: 392, h: 176, e: 24, r: 38, expandProgress: 1 },
};

// All collapsed side states stay sleek vertical icon-only capsules (zero horizontal text expansion)
export const SIDE_SPECS: Record<ShellVariant, ShellSpec> = {
  idle: { w: 34, h: 86, e: 9, r: 15, expandProgress: 0 },
  compact: { w: 38, h: 104, e: 9, r: 16, expandProgress: 0 },
  toast: { w: 38, h: 104, e: 9, r: 16, expandProgress: 0 },
  expanded: { w: 392, h: 176, e: 24, r: 38, expandProgress: 1 },
};

export const TOP_CX = 230;
export const SIDE_W = 460;
export const SIDE_CY = 140;

const f = (n: number) => Number(n.toFixed(2));

function buildTopPath(
  w: number,
  h: number,
  e: number,
  r: number,
  _progress: number,
  bleed: boolean,
  bend = 0
): string {
  if (h <= 0.25 || w <= 2) return "";

  const xL = TOP_CX - w / 2;
  const xR = TOP_CX + w / 2;
  const eL = Math.max(4, e + (bend < 0 ? Math.abs(bend) * 0.16 : 0));
  const eR = Math.max(4, e + (bend > 0 ? bend * 0.16 : 0));

  // True 2-segment G2-continuous corners & bezel ears (zero curvature at straight-edge tangents)
  const eYL = Math.min(eL * 1.15, h * 0.48);
  const eYR = Math.min(eR * 1.15, h * 0.48);
  const meL = Math.min(eL, eYL) * 0.22189;
  const meR = Math.min(eR, eYR) * 0.22189;

  const rL = r + (bend < 0 ? Math.abs(bend) * 0.08 : 0);
  const rR = r + (bend > 0 ? bend * 0.08 : 0);
  const sxL = Math.min(w * 0.42, rL * 1.32);
  const syL = Math.min(h - eYL, rL * 1.32);
  const mL = Math.min(sxL, syL) * 0.22189;
  const sxR = Math.min(w * 0.42, rR * 1.32);
  const syR = Math.min(h - eYR, rR * 1.32);
  const mR = Math.min(sxR, syR) * 0.22189;

  const head = bleed
    ? [`M ${f(xL - eL)} -4`, `L ${f(xR + eR)} -4`, `L ${f(xR + eR)} 0`]
    : [`M ${f(xL - eL)} 0`, `L ${f(xR + eR)} 0`];

  return [
    ...head,
    // Top-right G2 concave ear
    `C ${f(xR + eR * 0.58)} 0 ${f(xR + 2 * meR)} 0 ${f(xR + meR)} ${f(meR)}`,
    `C ${f(xR)} ${f(2 * meR)} ${f(xR)} ${f(eYR * 0.58)} ${f(xR)} ${f(eYR)}`,
    `L ${f(xR)} ${f(h - syR)}`,
    // Bottom-right G2 continuous corner
    `C ${f(xR)} ${f(h - syR * 0.58)} ${f(xR)} ${f(h - 2 * mR)} ${f(xR - mR)} ${f(h - mR)}`,
    `C ${f(xR - 2 * mR)} ${f(h)} ${f(xR - sxR * 0.58)} ${f(h)} ${f(xR - sxR)} ${f(h)}`,
    `L ${f(xL + sxL)} ${f(h)}`,
    // Bottom-left G2 continuous corner
    `C ${f(xL + sxL * 0.58)} ${f(h)} ${f(xL + 2 * mL)} ${f(h)} ${f(xL + mL)} ${f(h - mL)}`,
    `C ${f(xL)} ${f(h - 2 * mL)} ${f(xL)} ${f(h - syL * 0.58)} ${f(xL)} ${f(h - syL)}`,
    `L ${f(xL)} ${f(eYL)}`,
    // Top-left G2 concave ear
    `C ${f(xL)} ${f(eYL * 0.58)} ${f(xL)} ${f(2 * meL)} ${f(xL - meL)} ${f(meL)}`,
    `C ${f(xL - 2 * meL)} 0 ${f(xL - eL * 0.58)} 0 ${f(xL - eL)} 0`,
    `Z`,
  ].join(" ");
}

function buildLeftPath(
  w: number,
  h: number,
  e: number,
  r: number,
  progress: number,
  bleed: boolean,
  bend = 0
): string {
  const yT = SIDE_CY - h / 2;
  const yB = SIDE_CY + h / 2;
  const rc = 0.5522847 + (0.67 - 0.5522847) * Math.max(0, Math.min(1, progress));
  const rcInv = 1 - rc;
  const eT = Math.max(4, e + (bend < 0 ? Math.abs(bend) * 0.16 : 0));

  const head = bleed
    ? [`M -4 ${f(yT - eT)}`, `L 0 ${f(yT - eT)}`]
    : [`M 0 ${f(yT - eT)}`];

  return [
    ...head,
    `C 0 ${f(yT - eT + eT * 0.67)} ${f(eT * 0.33)} ${f(yT)} ${f(eT)} ${f(yT)}`,
    `L ${f(w - r)} ${f(yT)}`,
    `C ${f(w - r * rcInv)} ${f(yT)} ${f(w)} ${f(yT + r * rcInv)} ${f(w)} ${f(yT + r)}`,
    `L ${f(w)} ${f(yB - r)}`,
    `C ${f(w)} ${f(yB - r * rcInv)} ${f(w - r * rcInv)} ${f(yB)} ${f(w - r)} ${f(yB)}`,
    `L ${f(e)} ${f(yB)}`,
    `C ${f(e * 0.33)} ${f(yB)} 0 ${f(yB + e - e * 0.67)} 0 ${f(yB + e)}`,
    bleed ? `L -4 ${f(yB + e)} Z` : `Z`,
  ].join(" ");
}

function buildRightPath(
  w: number,
  h: number,
  e: number,
  r: number,
  progress: number,
  bleed: boolean,
  bend = 0
): string {
  const x0 = SIDE_W;
  const xL = SIDE_W - w;
  const yT = SIDE_CY - h / 2;
  const yB = SIDE_CY + h / 2;
  const rc = 0.5522847 + (0.67 - 0.5522847) * Math.max(0, Math.min(1, progress));
  const rcInv = 1 - rc;
  const eT = Math.max(4, e + (bend > 0 ? bend * 0.16 : 0));

  const head = bleed
    ? [`M ${x0 + 4} ${f(yT - eT)}`, `L ${x0} ${f(yT - eT)}`]
    : [`M ${x0} ${f(yT - eT)}`];

  return [
    ...head,
    `C ${x0} ${f(yT - eT + eT * 0.67)} ${f(x0 - eT * 0.33)} ${f(yT)} ${f(x0 - eT)} ${f(yT)}`,
    `L ${f(xL + r)} ${f(yT)}`,
    `C ${f(xL + r * rcInv)} ${f(yT)} ${f(xL)} ${f(yT + r * rcInv)} ${f(xL)} ${f(yT + r)}`,
    `L ${f(xL)} ${f(yB - r)}`,
    `C ${f(xL)} ${f(yB - r * rcInv)} ${f(xL + r * rcInv)} ${f(yB)} ${f(xL + r)} ${f(yB)}`,
    `L ${f(x0 - e)} ${f(yB)}`,
    `C ${f(x0 - e * 0.33)} ${f(yB)} ${x0} ${f(yB + e - e * 0.67)} ${x0} ${f(yB + e)}`,
    bleed ? `L ${x0 + 4} ${f(yB + e)} Z` : `Z`,
  ].join(" ");
}

function buildEdgePath(
  edge: DockEdge,
  w: number,
  h: number,
  e: number,
  r: number,
  progress: number,
  bleed: boolean,
  bend = 0
): string {
  if (edge === "left") return buildLeftPath(w, h, e, r, progress, bleed, bend);
  if (edge === "right") return buildRightPath(w, h, e, r, progress, bleed, bend);
  return buildTopPath(w, h, e, r, progress, bleed, bend);
}

interface SpringScalar {
  val: number;
  vel: number;
  target: number;
}

function stepSpring(s: SpringScalar, dt: number, stiffness = 390, damping = 31): boolean {
  const force = -stiffness * (s.val - s.target) - damping * s.vel;
  s.vel += force * dt;
  s.val += s.vel * dt;
  if (Math.abs(s.val - s.target) < 0.04 && Math.abs(s.vel) < 0.08) {
    s.val = s.target;
    s.vel = 0;
    return false;
  }
  return true;
}

export interface SpringSeed {
  w: number;
  h: number;
  e: number;
  r: number;
}

export function useIslandSpring(
  variant: ShellVariant,
  hoverNudge: boolean,
  edge: DockEdge,
  isFlowing: boolean,
  seedRef?: MutableRefObject<SpringSeed | null>,
  userHidden = false,
  pullRevealDepth: number | null = null
) {
  const fillPathRef = useRef<SVGPathElement | null>(null);
  const shadowPathRef = useRef<SVGPathElement | null>(null);
  const clipDivRef = useRef<HTMLDivElement | null>(null);
  const compactLayerRef = useRef<HTMLDivElement | null>(null);
  const expandedLayerRef = useRef<HTMLDivElement | null>(null);

  const [settledExpanded, setSettledExpanded] = useState(variant === "expanded");

  const springsRef = useRef<{
    w: SpringScalar;
    h: SpringScalar;
    e: SpringScalar;
    r: SpringScalar;
    p: SpringScalar;
    b: SpringScalar;
  }>({
    w: { val: 184, vel: 0, target: 184 },
    h: { val: 32, vel: 0, target: 32 },
    e: { val: 8, vel: 0, target: 8 },
    r: { val: 13, vel: 0, target: 13 },
    p: { val: 0, vel: 0, target: 0 },
    b: { val: 0, vel: 0, target: 0 },
  });

  const prevEdgeRef = useRef<DockEdge>(edge);

  useEffect(() => {
    // While the 1D top-edge drag physics engine is actively painting the liquid pill, pause static springs
    if (isFlowing) {
      springsRef.current.b.val = 1;
      springsRef.current.b.target = 1;
      return;
    }

    const specs = edge === "top" ? TOP_SPECS : SIDE_SPECS;
    const base = specs[variant];
    const isSide = edge !== "top";

    let targetW = base.w;
    let targetH = base.h;
    let targetE = base.e;
    let targetR = base.r;
    let targetP = base.expandProgress;
    let targetB = 0;

    if (userHidden) {
      targetP = 0;
      targetB = 1;
      if (pullRevealDepth !== null) {
        const pullFrac = Math.max(0, Math.min(1, (pullRevealDepth - 8) / 26));
        const eased = 1 - Math.pow(1 - pullFrac, 3);
        targetW = 122 + (base.w - 122) * eased;
        targetH = Math.max(6, Math.min(base.h + 8, pullRevealDepth));
        targetE = 24 + (base.e - 24) * pullFrac;
        targetR = 18 + (base.r - 18) * pullFrac;
      } else if (hoverNudge) {
        // Sleek curved obsidian bump peeking gently out of top edge when cursor touches y <= 6px
        targetW = 122;
        targetH = 8;
        targetE = 24;
        targetR = 18;
      } else {
        // Completely swallowed by top screen edge (0px visible)
        targetW = 110;
        targetH = 0;
        targetE = 22;
        targetR = 12;
      }
    } else if (variant !== "expanded" && hoverNudge) {
      targetW += isSide ? 4 : 10;
      targetH += isSide ? 8 : 2;
    }

    if (seedRef?.current) {
      // Seamless handoff from the exact final pixel geometry of the flowing blob into the snapped pill
      const sd = seedRef.current;
      seedRef.current = null;
      prevEdgeRef.current = edge;
      springsRef.current.w = { val: sd.w, vel: 0, target: targetW };
      springsRef.current.h = { val: sd.h, vel: 0, target: targetH };
      springsRef.current.e = { val: sd.e, vel: 0, target: targetE };
      springsRef.current.r = { val: sd.r, vel: 0, target: targetR };
      springsRef.current.p = { val: targetP, vel: 0, target: targetP };
      springsRef.current.b = { val: 1, vel: 0, target: targetB };
    } else if (prevEdgeRef.current !== edge) {
      prevEdgeRef.current = edge;
      springsRef.current.w = { val: targetW, vel: 0, target: targetW };
      springsRef.current.h = { val: targetH, vel: 0, target: targetH };
      springsRef.current.e = { val: targetE, vel: 0, target: targetE };
      springsRef.current.r = { val: targetR, vel: 0, target: targetR };
      springsRef.current.p = { val: targetP, vel: 0, target: targetP };
      springsRef.current.b.target = targetB;
    } else {
      springsRef.current.w.target = targetW;
      springsRef.current.h.target = targetH;
      springsRef.current.e.target = targetE;
      springsRef.current.r.target = targetR;
      springsRef.current.p.target = targetP;
      springsRef.current.b.target = targetB;
    }

    // Push accurate logical hit region: when hidden, keep only a whisper-thin top-edge sensor (expands while peeking)
    const hitRegion = userHidden
      ? {
          x: TOP_CX - 90,
          y: 0,
          width: 180,
          height: hoverNudge || pullRevealDepth !== null ? 16 : 2,
        }
      : {
          x: TOP_CX - targetW / 2 - targetE,
          y: 0,
          width: targetW + targetE * 2,
          height: targetH + (variant === "expanded" ? 14 : 6),
        };

    invoke("update_hit_region", {
      primary: hitRegion,
      expanded: !userHidden && variant === "expanded",
    }).catch(() => {});

    let rafId = 0;
    let lastTs = performance.now();

    const applyFrame = () => {
      const sp = springsRef.current;
      const effH = Math.max(0, sp.h.val);
      const clipPath = buildEdgePath(edge, sp.w.val, effH, sp.e.val, sp.r.val, sp.p.val, false, 0);
      const fillPath = buildEdgePath(edge, sp.w.val, effH, sp.e.val, sp.r.val, sp.p.val, true, 0);

      if (fillPathRef.current) {
        fillPathRef.current.setAttribute("d", fillPath);
      }
      if (shadowPathRef.current) {
        shadowPathRef.current.setAttribute("d", clipPath);
        const pClamped = Math.max(0, Math.min(1, sp.p.val));
        // Shadow only on expanded deck (zero drop shadow when collapsed/hidden for seamless obsidian hardware blend)
        const shadowAlpha = pClamped * 0.36;
        const shadowBlur = 8 + pClamped * 8;
        const sx = edge === "left" ? pClamped * 6 : edge === "right" ? -(pClamped * 6) : 0;
        const sy = edge === "top" ? pClamped * 8 : pClamped * 4;
        shadowPathRef.current.style.fillOpacity = shadowAlpha.toFixed(3);
        shadowPathRef.current.style.filter = `blur(${shadowBlur.toFixed(1)}px)`;
        shadowPathRef.current.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        shadowPathRef.current.style.opacity = pClamped > 0.02 ? "1" : "0";
      }
      if (clipDivRef.current) {
        clipDivRef.current.style.clipPath = clipPath ? `path("${clipPath}")` : "inset(100%)";
      }
      if (compactLayerRef.current) {
        const hideFactor = Math.max(sp.p.val, sp.b.val);
        const cOpacity =
          variant === "expanded" || userHidden
            ? Math.max(0, Math.min(1, 1 - hideFactor * 3.2))
            : Math.max(0, Math.min(1, 1 - Math.max(0, hideFactor - 0.18) * 2.2));
        const cScale = 1 - hideFactor * 0.06;
        const cBlur = hideFactor > 0.02 ? Math.min(5, hideFactor * 8) : 0;
        compactLayerRef.current.style.opacity = cOpacity.toFixed(3);
        compactLayerRef.current.style.transform = `scale(${cScale.toFixed(3)})`;
        compactLayerRef.current.style.filter = cBlur > 0.05 ? `blur(${cBlur.toFixed(2)}px)` : "none";
      }
      if (expandedLayerRef.current) {
        const growing = !userHidden && variant === "expanded";
        // Match Navisle choreography: reveal around progress 0.45..0.55 on grow; crisp unblurred fast exit on shrink
        const eOpacity = growing
          ? Math.max(0, Math.min(1, (sp.p.val - 0.42) / 0.52))
          : Math.max(0, Math.min(1, (sp.p.val - 0.65) / 0.35));
        const sc = Math.max(0.6, Math.min(1, sp.w.val / 392));
        const eBlur = growing && sp.p.val < 0.985 ? Math.max(0, (1 - sp.p.val) * 10) : 0;
        const tx =
          edge === "left"
            ? (sp.w.val - 392) * 0.06
            : edge === "right"
            ? (392 - sp.w.val) * 0.06
            : 0;
        const ty = edge === "top" ? (sp.h.val - 176) * 0.06 : 0;
        expandedLayerRef.current.style.opacity = eOpacity.toFixed(3);
        expandedLayerRef.current.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${sc.toFixed(3)})`;
        expandedLayerRef.current.style.filter = eBlur > 0.05 ? `blur(${eBlur.toFixed(2)}px)` : "none";
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const sp = springsRef.current;
      // Snappy direct follow when pulling back from hidden; smooth Navisle spring otherwise
      const isLivePull = userHidden && pullRevealDepth !== null;
      const k = isLivePull ? 560 : userHidden ? 360 : variant === "expanded" ? 305 : 385;
      const c = isLivePull ? 44 : userHidden ? 32 : variant === "expanded" ? 21.6 : 29.8;
      const mW = stepSpring(sp.w, dt, k, c);
      const mH = stepSpring(sp.h, dt, k, c);
      const mE = stepSpring(sp.e, dt, k, c);
      const mR = stepSpring(sp.r, dt, k, c);
      const mP = stepSpring(sp.p, dt, k, c);
      const mB = stepSpring(sp.b, dt, userHidden ? 420 : 260, userHidden ? 34 : 22);

      applyFrame();

      if (mW || mH || mE || mR || mP || mB) {
        rafId = requestAnimationFrame(tick);
      } else {
        setSettledExpanded(!userHidden && variant === "expanded");
      }
    };

    applyFrame();
    rafId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(rafId);
  }, [variant, hoverNudge, edge, isFlowing, userHidden, pullRevealDepth]);

  return {
    fillPathRef,
    shadowPathRef,
    clipDivRef,
    compactLayerRef,
    expandedLayerRef,
    settledExpanded,
  };
}
