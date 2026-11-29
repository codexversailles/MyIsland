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
  progress: number,
  bleed: boolean,
  bend = 0
): string {
  const xL = TOP_CX - w / 2;
  const xR = TOP_CX + w / 2;
  const rc = 0.5522847 + (0.67 - 0.5522847) * Math.max(0, Math.min(1, progress));
  const rcInv = 1 - rc;
  const eL = Math.max(4, e + (bend < 0 ? Math.abs(bend) * 0.16 : 0));
  const eR = Math.max(4, e + (bend > 0 ? bend * 0.16 : 0));
  const rL = Math.min(h * 0.49, r + (bend < 0 ? Math.abs(bend) * 0.08 : 0));
  const rR = Math.min(h * 0.49, r + (bend > 0 ? bend * 0.08 : 0));

  const head = bleed
    ? [`M ${f(xL - eL)} -4`, `L ${f(xR + eR)} -4`, `L ${f(xR + eR)} 0`]
    : [`M ${f(xL - eL)} 0`, `L ${f(xR + eR)} 0`];

  return [
    ...head,
    `C ${f(xR + eR - eR * 0.67)} 0 ${f(xR)} ${f(eR * 0.33)} ${f(xR)} ${f(eR)}`,
    `L ${f(xR)} ${f(h - rR)}`,
    `C ${f(xR)} ${f(h - rR * rcInv)} ${f(xR - rR * rcInv)} ${f(h)} ${f(xR - rR)} ${f(h)}`,
    `L ${f(xL + rL)} ${f(h)}`,
    `C ${f(xL + rL * rcInv)} ${f(h)} ${f(xL)} ${f(h - rL * rcInv)} ${f(xL)} ${f(h - rL)}`,
    `L ${f(xL)} ${f(eL)}`,
    `C ${f(xL)} ${f(eL * 0.33)} ${f(xL - eL + eL * 0.67)} 0 ${f(xL - eL)} 0`,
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
  seedRef?: MutableRefObject<SpringSeed | null>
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
    // While the 1D perimeter physics engine is actively painting the liquid blob, pause static edge springs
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
    const targetE = base.e;
    const targetR = base.r;

    if (variant !== "expanded" && hoverNudge) {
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
      springsRef.current.p = { val: base.expandProgress, vel: 0, target: base.expandProgress };
      springsRef.current.b = { val: 1, vel: 0, target: 0 };
    } else if (prevEdgeRef.current !== edge) {
      prevEdgeRef.current = edge;
      springsRef.current.w = { val: targetW, vel: 0, target: targetW };
      springsRef.current.h = { val: targetH, vel: 0, target: targetH };
      springsRef.current.e = { val: targetE, vel: 0, target: targetE };
      springsRef.current.r = { val: targetR, vel: 0, target: targetR };
      springsRef.current.p = { val: base.expandProgress, vel: 0, target: base.expandProgress };
      springsRef.current.b.target = 0;
    } else {
      springsRef.current.w.target = targetW;
      springsRef.current.h.target = targetH;
      springsRef.current.e.target = targetE;
      springsRef.current.r.target = targetR;
      springsRef.current.p.target = base.expandProgress;
      springsRef.current.b.target = 0;
    }

    // Push accurate logical hit region for Top, Left, or Right edge on unified 460x280 stage
    const hitRegion =
      edge === "top"
        ? {
            x: TOP_CX - targetW / 2 - targetE,
            y: 0,
            width: targetW + targetE * 2,
            height: targetH + (variant === "expanded" ? 14 : 6),
          }
        : edge === "left"
        ? {
            x: 0,
            y: SIDE_CY - targetH / 2 - targetE,
            width: targetW + (variant === "expanded" ? 14 : 6),
            height: targetH + targetE * 2,
          }
        : {
            x: SIDE_W - targetW - (variant === "expanded" ? 14 : 6),
            y: SIDE_CY - targetH / 2 - targetE,
            width: targetW + (variant === "expanded" ? 14 : 6),
            height: targetH + targetE * 2,
          };

    invoke("update_hit_region", {
      primary: hitRegion,
      expanded: variant === "expanded",
    }).catch(() => {});

    let rafId = 0;
    let lastTs = performance.now();

    const applyFrame = () => {
      const sp = springsRef.current;
      const clipPath = buildEdgePath(edge, sp.w.val, sp.h.val, sp.e.val, sp.r.val, sp.p.val, false, 0);
      const fillPath = buildEdgePath(edge, sp.w.val, sp.h.val, sp.e.val, sp.r.val, sp.p.val, true, 0);

      if (fillPathRef.current) {
        fillPathRef.current.setAttribute("d", fillPath);
      }
      if (shadowPathRef.current) {
        shadowPathRef.current.setAttribute("d", clipPath);
        const pClamped = Math.max(0, Math.min(1, sp.p.val));
        const shadowAlpha = 0.22 + pClamped * 0.18 + sp.b.val * 0.08;
        const shadowBlur = 7 + pClamped * 9 + sp.b.val * 4;
        const sx = edge === "left" ? 3 + pClamped * 6 : edge === "right" ? -(3 + pClamped * 6) : 0;
        const sy = edge === "top" ? 3 + pClamped * 7 : 2 + pClamped * 4;
        shadowPathRef.current.style.fillOpacity = shadowAlpha.toFixed(3);
        shadowPathRef.current.style.filter = `blur(${shadowBlur.toFixed(1)}px)`;
        shadowPathRef.current.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        shadowPathRef.current.style.opacity = "1";
      }
      if (clipDivRef.current) {
        clipDivRef.current.style.clipPath = `path("${clipPath}")`;
      }
      if (compactLayerRef.current) {
        const hideFactor = Math.max(sp.p.val, sp.b.val);
        const cOpacity = Math.max(0, Math.min(1, 1 - hideFactor * 2.2));
        const cScale = 1 - hideFactor * 0.1;
        const cBlur = hideFactor > 0.02 ? hideFactor * 6 : 0;
        compactLayerRef.current.style.opacity = cOpacity.toFixed(3);
        compactLayerRef.current.style.transform = `scale(${cScale.toFixed(3)})`;
        compactLayerRef.current.style.filter = cBlur > 0.05 ? `blur(${cBlur.toFixed(2)}px)` : "none";
      }
      if (expandedLayerRef.current) {
        const eProgress = Math.max(0, Math.min(1, (sp.p.val - 0.1) / 0.9));
        const sc = 0.65 + 0.35 * sp.p.val;
        const eBlur = sp.p.val < 0.985 ? (1 - sp.p.val) * 9 : 0;
        const tx =
          edge === "left"
            ? -12 * (1 - sp.p.val)
            : edge === "right"
            ? 12 * (1 - sp.p.val)
            : 0;
        const ty = edge === "top" ? -8.64 * (1 - sp.p.val) : 0;
        expandedLayerRef.current.style.opacity = eProgress.toFixed(3);
        expandedLayerRef.current.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${sc.toFixed(3)})`;
        expandedLayerRef.current.style.filter = eBlur > 0.05 ? `blur(${eBlur.toFixed(2)}px)` : "none";
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const sp = springsRef.current;
      const mW = stepSpring(sp.w, dt, 390, 31);
      const mH = stepSpring(sp.h, dt, 390, 31);
      const mE = stepSpring(sp.e, dt, 390, 31);
      const mR = stepSpring(sp.r, dt, 390, 31);
      const mP = stepSpring(sp.p, dt, 390, 31);
      const mB = stepSpring(sp.b, dt, 260, 22);

      applyFrame();

      if (mW || mH || mE || mR || mP || mB) {
        rafId = requestAnimationFrame(tick);
      } else {
        setSettledExpanded(variant === "expanded");
      }
    };

    applyFrame();
    rafId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(rafId);
  }, [variant, hoverNudge, edge, isFlowing]);

  return {
    fillPathRef,
    shadowPathRef,
    clipDivRef,
    compactLayerRef,
    expandedLayerRef,
    settledExpanded,
  };
}
