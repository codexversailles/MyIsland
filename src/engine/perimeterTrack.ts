import { DockEdge, DockPosition } from "./useIslandSpring";

export const STAGE_W = 460;
export const STAGE_H = 280;
export const BOTTOM_GUARD = 56;
export const CORNER_DEAD_ZONE = 115;

export interface PerimeterMetrics {
  monWidth: number;
  monHeight: number;
  usableH: number;
  sTL: number;
  sTR: number;
  sMax: number;
  sCenter: number;
}

export function createPerimeterMetrics(monWidth: number, monHeight: number): PerimeterMetrics {
  const w = Math.max(STAGE_W + 40, monWidth);
  const h = Math.max(STAGE_H + BOTTOM_GUARD + 40, monHeight);
  const usableH = h - BOTTOM_GUARD;
  const sTL = usableH;
  const sTR = sTL + w;
  const sMax = sTR + usableH;
  const sCenter = sTL + w / 2;
  return { monWidth: w, monHeight: h, usableH, sTL, sTR, sMax, sCenter };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const f = (n: number) => Number(n.toFixed(2));

/** Convert saved DockPosition into 1D perimeter coordinate s. */
export function dockToS(dock: DockPosition, m: PerimeterMetrics): number {
  const ratio = clamp((dock.offsetRatio ?? 500) / 1000, 0, 1);
  if (dock.edge === "left") {
    const winY = (m.monHeight - STAGE_H - BOTTOM_GUARD) * ratio;
    const ay = winY + STAGE_H / 2;
    return clamp(m.sTL - ay, STAGE_H / 2, m.sTL - 40);
  }
  if (dock.edge === "right") {
    const winY = (m.monHeight - STAGE_H - BOTTOM_GUARD) * ratio;
    const ay = winY + STAGE_H / 2;
    return clamp(m.sTR + ay, m.sTR + 40, m.sMax - STAGE_H / 2);
  }
  const winX = (m.monWidth - STAGE_W) * ratio;
  const ax = winX + STAGE_W / 2;
  return clamp(m.sTL + ax, m.sTL + 40, m.sTR - 40);
}

/** Repel rest positions away from sharp top corners onto whichever side s leans toward. */
export function repelCornerTarget(s: number, m: PerimeterMetrics): number {
  const minS = STAGE_H / 2;
  const maxS = m.sMax - STAGE_H / 2;
  let out = clamp(s, minS, maxS);

  if (Math.abs(out - m.sTL) < CORNER_DEAD_ZONE) {
    out = out < m.sTL ? m.sTL - CORNER_DEAD_ZONE : m.sTL + 140;
  }
  if (Math.abs(out - m.sTR) < CORNER_DEAD_ZONE) {
    out = out <= m.sTR ? m.sTR - 140 : m.sTR + CORNER_DEAD_ZONE;
  }
  return clamp(out, minS, maxS);
}

/** Convert a settled perimeter coordinate s back into a DockPosition. */
export function sToDock(s: number, m: PerimeterMetrics): DockPosition {
  const settled = repelCornerTarget(s, m);
  let edge: DockEdge = "top";
  let offsetRatio = 500;

  if (settled < m.sTL) {
    edge = "left";
    const ay = m.sTL - settled;
    const usable = Math.max(1, m.monHeight - STAGE_H - BOTTOM_GUARD);
    const winY = clamp(ay - STAGE_H / 2, 0, usable);
    offsetRatio = Math.round((winY / usable) * 1000);
  } else if (settled > m.sTR) {
    edge = "right";
    const ay = settled - m.sTR;
    const usable = Math.max(1, m.monHeight - STAGE_H - BOTTOM_GUARD);
    const winY = clamp(ay - STAGE_H / 2, 0, usable);
    offsetRatio = Math.round((winY / usable) * 1000);
  } else {
    edge = "top";
    const ax = settled - m.sTL;
    const usable = Math.max(1, m.monWidth - STAGE_W);
    const winX = clamp(ax - STAGE_W / 2, 0, usable);
    offsetRatio = Math.round((winX / usable) * 1000);
  }

  return { edge, offsetRatio: clamp(offsetRatio, 0, 1000), cornerBend: 0 };
}

/** Quantize a target s to the exact pixel-aligned s of its final DockPosition so handoff has 0px shift. */
export function snapSToExactDock(s: number, m: PerimeterMetrics): { dock: DockPosition; exactS: number } {
  const dock = sToDock(s, m);
  return { dock, exactS: dockToS(dock, m) };
}

/** Project global monitor-relative logical cursor (mx, my) onto the 3-edge perimeter (never bottom). */
export function projectCursorToS(mx: number, my: number, m: PerimeterMetrics): number {
  const yMax = m.usableH - STAGE_H / 2;
  const yClamped = clamp(my, 0, yMax);
  const xClamped = clamp(mx, 0, m.monWidth);

  const dTop = Math.max(0, my);
  const dLeft = Math.max(0, mx);
  const dRight = Math.max(0, m.monWidth - mx);

  if (dTop <= dLeft && dTop <= dRight) {
    return m.sTL + xClamped;
  }
  if (dLeft <= dRight) {
    return clamp(m.sTL - yClamped, STAGE_H / 2, m.sTL);
  }
  return clamp(m.sTR + yClamped, m.sTR, m.sMax - STAGE_H / 2);
}

/** Compute clamped 460x280 logical window origin (winX, winY) that keeps perimeter point s inside viewport. */
export function windowOriginForS(s: number, m: PerimeterMetrics): { winX: number; winY: number } {
  let ax = 0;
  let ay = 0;
  if (s < m.sTL) {
    ax = 0;
    ay = m.sTL - s;
  } else if (s <= m.sTR) {
    ax = s - m.sTL;
    ay = 0;
  } else {
    ax = m.monWidth;
    ay = s - m.sTR;
  }
  return {
    winX: clamp(ax - STAGE_W / 2, 0, Math.max(0, m.monWidth - STAGE_W)),
    winY: clamp(ay - STAGE_H / 2, 0, Math.max(0, m.monHeight - STAGE_H)),
  };
}

export interface BlobFrameGeometry {
  path: string;
  width: number;
  height: number;
  ear: number;
  radius: number;
}

/**
 * Builds a crisp, self-intersection-free SVG path for the pill/blob at perimeter coordinate s.
 * Keeps thickness sleek (32-34px), elongation subtle, and bends cleanly around 90° top corners.
 */
export function buildFlowingBlobPath(
  sCenter: number,
  velS: number,
  winX: number,
  winY: number,
  m: PerimeterMetrics,
  bleed: boolean,
  lengthOverride?: number
): BlobFrameGeometry {
  const speed = Math.abs(velS);
  const vNorm = clamp(velS / 1400, -1, 1);
  const mag = Math.abs(vNorm);

  // Subtle, controlled elongation (98px..136px) or spring-interpolated lengthOverride for seamless entry
  const length = lengthOverride ?? (98 + Math.min(38, speed * 0.024));
  const halfL = length / 2;
  const s1 = clamp(sCenter - halfL, 18, m.sMax - 18);
  const s2 = clamp(sCenter + halfL, 18, m.sMax - 18);

  // Sleek capsule thickness matching the real Dynamic Island pill (32-34px)
  const tLead = 33.5 + mag * 1.8;
  const tTail = 31.5 - mag * 4.0;
  const ear = 9.5 + mag * 2.0;

  // Case A: Straddling Top-Left corner (s1 < sTL < s2)
  if (s1 < m.sTL && s2 > m.sTL) {
    const a = clamp(m.sTL - s1 - winY, 1, STAGE_H - ear - 8);
    const b = clamp(s2 - m.sTL - winX, 1, STAGE_W - ear - 8);
    const tTop = velS >= 0 ? tLead : tTail;
    const tLeft = velS >= 0 ? tTail : tLead;
    const eT = Math.min(ear, STAGE_W - b - 2);
    const eL = Math.min(ear, STAGE_H - a - 2);
    const eInT = Math.min(eT, tTop * 0.42);
    const eInL = Math.min(eL, tLeft * 0.42);

    const outer = bleed
      ? `M -4 ${f(a + eL)} L -4 -4 L ${f(b + eT)} -4 L ${f(b + eT)} 0`
      : `M 0 ${f(a + eL)} L 0 0 L ${f(b + eT)} 0`;

    // Strictly monotone inner profile: never lets control points cross or fold backward
    const capT = Math.min(13, tTop * 0.44, Math.max(2, (b - tLeft) * 0.45));
    const capL = Math.min(13, tLeft * 0.44, Math.max(2, (a - tTop) * 0.45));

    let inner: string[];
    if (b > tLeft + 10 && a > tTop + 10) {
      // Full clean 90° L-band: both arms extend clearly past the corner thickness
      const segTop = Math.max(0, b - capT - tLeft);
      const segLeft = Math.max(0, a - capL - tTop);
      const rIn = Math.min(segTop, segLeft, 14);

      inner = [
        `C ${f(b + eT * 0.33)} 0 ${f(b)} ${f(eInT * 0.35)} ${f(b)} ${f(eInT)}`,
        `L ${f(b)} ${f(tTop - capT)}`,
        `C ${f(b)} ${f(tTop - capT * 0.38)} ${f(b - capT * 0.38)} ${f(tTop)} ${f(b - capT)} ${f(tTop)}`,
        `L ${f(tLeft + rIn)} ${f(tTop)}`,
        `C ${f(tLeft + rIn * 0.36)} ${f(tTop)} ${f(tLeft)} ${f(tTop + rIn * 0.36)} ${f(tLeft)} ${f(tTop + rIn)}`,
        `L ${f(tLeft)} ${f(a - capL)}`,
        `C ${f(tLeft)} ${f(a - capL * 0.38)} ${f(tLeft - capL * 0.38)} ${f(a)} ${f(Math.max(eInL, tLeft - capL))} ${f(a)}`,
        `L ${f(eInL)} ${f(a)}`,
        `C ${f(eInL * 0.35)} ${f(a)} 0 ${f(a + eL * 0.33)} 0 ${f(a + eL)}`,
      ];
    } else if (b >= a) {
      // Entering/leaving corner mostly on the Top edge -> smooth rounded bend into Left bezel
      const endX = Math.max(tLeft, b);
      const cT = Math.min(13, tTop * 0.44, endX * 0.35);
      const kneeX = Math.min(endX - cT, Math.max(8, tLeft * 0.72));
      const kneeY = Math.max(tTop, a);
      inner = [
        `C ${f(endX + eT * 0.33)} 0 ${f(endX)} ${f(eInT * 0.35)} ${f(endX)} ${f(eInT)}`,
        `L ${f(endX)} ${f(tTop - cT)}`,
        `C ${f(endX)} ${f(tTop - cT * 0.38)} ${f(endX - cT * 0.38)} ${f(tTop)} ${f(endX - cT)} ${f(tTop)}`,
        `L ${f(kneeX)} ${f(tTop)}`,
        `C ${f(kneeX * 0.35)} ${f(tTop)} 0 ${f(Math.min(a + eL, kneeY * 0.85))} 0 ${f(a + eL)}`,
      ];
    } else {
      // Entering/leaving corner mostly on the Left edge -> smooth rounded bend from Top bezel
      const endY = Math.max(tTop, a);
      const cL = Math.min(13, tLeft * 0.44, endY * 0.35);
      const kneeY = Math.min(endY - cL, Math.max(8, tTop * 0.72));
      inner = [
        `C ${f(Math.min(b + eT, tLeft * 0.85))} 0 ${f(tLeft)} ${f(kneeY * 0.35)} ${f(tLeft)} ${f(kneeY)}`,
        `L ${f(tLeft)} ${f(endY - cL)}`,
        `C ${f(tLeft)} ${f(endY - cL * 0.38)} ${f(tLeft - cL * 0.38)} ${f(endY)} ${f(Math.max(eInL, tLeft - cL))} ${f(endY)}`,
        `L ${f(eInL)} ${f(endY)}`,
        `C ${f(eInL * 0.35)} ${f(endY)} 0 ${f(endY + eL * 0.33)} 0 ${f(endY + eL)}`,
      ];
    }

    return {
      path: [outer, ...inner, "Z"].join(" "),
      width: b,
      height: a,
      ear,
      radius: 13,
    };
  }

  // Case B: Straddling Top-Right corner (s1 < sTR < s2)
  if (s1 < m.sTR && s2 > m.sTR) {
    const b = clamp(m.sTR - s1, 1, STAGE_W - ear - 8);
    const a = clamp(s2 - m.sTR - winY, 1, STAGE_H - ear - 8);
    const tRight = velS >= 0 ? tLead : tTail;
    const tTop = velS >= 0 ? tTail : tLead;
    const eT = Math.min(ear, STAGE_W - b - 2);
    const eR = Math.min(ear, STAGE_H - a - 2);
    const eInT = Math.min(eT, tTop * 0.42);
    const eInR = Math.min(eR, tRight * 0.42);
    const x0 = STAGE_W;
    const xStart = clamp(x0 - b, eT + 2, x0 - 1);

    const outer = bleed
      ? `M ${f(xStart - eT)} -4 L ${f(x0 + 4)} -4 L ${f(x0 + 4)} ${f(a + eR)} L ${f(x0)} ${f(a + eR)}`
      : `M ${f(xStart - eT)} 0 L ${f(x0)} 0 L ${f(x0)} ${f(a + eR)}`;

    const capT = Math.min(13, tTop * 0.44, Math.max(2, (b - tRight) * 0.45));
    const capR = Math.min(13, tRight * 0.44, Math.max(2, (a - tTop) * 0.45));

    let inner: string[];
    if (b > tRight + 10 && a > tTop + 10) {
      const segTop = Math.max(0, b - capT - tRight);
      const segRight = Math.max(0, a - capR - tTop);
      const rIn = Math.min(segTop, segRight, 14);
      const xIn = x0 - tRight;

      inner = [
        `C ${f(x0)} ${f(a + eR * 0.33)} ${f(x0 - eInR * 0.35)} ${f(a)} ${f(x0 - eInR)} ${f(a)}`,
        `L ${f(Math.min(x0 - eInR, xIn + capR))} ${f(a)}`,
        `C ${f(xIn + capR * 0.38)} ${f(a)} ${f(xIn)} ${f(a - capR * 0.38)} ${f(xIn)} ${f(a - capR)}`,
        `L ${f(xIn)} ${f(tTop + rIn)}`,
        `C ${f(xIn)} ${f(tTop + rIn * 0.36)} ${f(xIn - rIn * 0.36)} ${f(tTop)} ${f(xIn - rIn)} ${f(tTop)}`,
        `L ${f(xStart + capT)} ${f(tTop)}`,
        `C ${f(xStart + capT * 0.38)} ${f(tTop)} ${f(xStart)} ${f(tTop - capT * 0.38)} ${f(xStart)} ${f(tTop - capT)}`,
        `L ${f(xStart)} ${f(eInT)}`,
        `C ${f(xStart)} ${f(eInT * 0.35)} ${f(xStart - eT * 0.33)} 0 ${f(xStart - eT)} 0`,
      ];
    } else if (b >= a) {
      const cT = Math.min(13, tTop * 0.44, b * 0.35);
      const kneeX = Math.max(xStart + cT, x0 - Math.max(8, tRight * 0.72));
      const kneeY = Math.max(tTop, a);
      inner = [
        `C ${f(x0)} ${f(Math.min(a + eR, kneeY * 0.85))} ${f(x0 - (x0 - kneeX) * 0.35)} ${f(tTop)} ${f(kneeX)} ${f(tTop)}`,
        `L ${f(xStart + cT)} ${f(tTop)}`,
        `C ${f(xStart + cT * 0.38)} ${f(tTop)} ${f(xStart)} ${f(tTop - cT * 0.38)} ${f(xStart)} ${f(tTop - cT)}`,
        `L ${f(xStart)} ${f(eInT)}`,
        `C ${f(xStart)} ${f(eInT * 0.35)} ${f(xStart - eT * 0.33)} 0 ${f(xStart - eT)} 0`,
      ];
    } else {
      const endY = Math.max(tTop, a);
      const cR = Math.min(13, tRight * 0.44, endY * 0.35);
      const xIn = x0 - tRight;
      const kneeY = Math.min(endY - cR, Math.max(8, tTop * 0.72));
      inner = [
        `C ${f(x0)} ${f(endY + eR * 0.33)} ${f(x0 - eInR * 0.35)} ${f(endY)} ${f(x0 - eInR)} ${f(endY)}`,
        `L ${f(Math.min(x0 - eInR, xIn + cR))} ${f(endY)}`,
        `C ${f(xIn + cR * 0.38)} ${f(endY)} ${f(xIn)} ${f(endY - cR * 0.38)} ${f(xIn)} ${f(endY - cR)}`,
        `L ${f(xIn)} ${f(kneeY)}`,
        `C ${f(xIn)} ${f(kneeY * 0.35)} ${f(Math.max(xStart - eT, x0 - tRight * 0.85))} 0 ${f(xStart - eT)} 0`,
      ];
    }

    return {
      path: [outer, ...inner, "Z"].join(" "),
      width: b,
      height: a,
      ear,
      radius: 13,
    };
  }

  // Case C: Pure Top Edge
  if (s1 >= m.sTL && s2 <= m.sTR) {
    const xL = clamp(s1 - m.sTL - winX, ear + 2, STAGE_W - 24);
    const xR = clamp(s2 - m.sTL - winX, xL + 24, STAGE_W - ear - 2);
    const hL = velS < 0 ? tLead : tTail;
    const hR = velS >= 0 ? tLead : tTail;
    const rL = Math.min(13.5, hL * 0.45, (xR - xL) * 0.32);
    const rR = Math.min(13.5, hR * 0.45, (xR - xL) * 0.32);

    const head = bleed
      ? `M ${f(xL - ear)} -4 L ${f(xR + ear)} -4 L ${f(xR + ear)} 0`
      : `M ${f(xL - ear)} 0 L ${f(xR + ear)} 0`;

    const path = [
      head,
      `C ${f(xR + ear * 0.33)} 0 ${f(xR)} ${f(ear * 0.33)} ${f(xR)} ${f(Math.min(ear, hR * 0.42))}`,
      `L ${f(xR)} ${f(hR - rR)}`,
      `C ${f(xR)} ${f(hR - rR * 0.42)} ${f(xR - rR * 0.42)} ${f(hR)} ${f(xR - rR)} ${f(hR)}`,
      `C ${f((xL + xR) * 0.5 + (xR - xL) * 0.16)} ${f(hR)} ${f((xL + xR) * 0.5 - (xR - xL) * 0.16)} ${f(hL)} ${f(xL + rL)} ${f(hL)}`,
      `C ${f(xL + rL * 0.42)} ${f(hL)} ${f(xL)} ${f(hL - rL * 0.42)} ${f(xL)} ${f(hL - rL)}`,
      `L ${f(xL)} ${f(Math.min(ear, hL * 0.42))}`,
      `C ${f(xL)} ${f(ear * 0.33)} ${f(xL - ear * 0.33)} 0 ${f(xL - ear)} 0`,
      `Z`,
    ].join(" ");

    return {
      path,
      width: xR - xL,
      height: (hL + hR) * 0.5,
      ear,
      radius: (rL + rR) * 0.5,
    };
  }

  // Case D: Pure Left Edge
  if (s2 <= m.sTL) {
    const yT = clamp(m.sTL - s2 - winY, ear + 2, STAGE_H - 24);
    const yB = clamp(m.sTL - s1 - winY, yT + 24, STAGE_H - ear - 2);
    const wT = velS >= 0 ? tLead : tTail;
    const wB = velS < 0 ? tLead : tTail;
    const rT = Math.min(14, wT * 0.45, (yB - yT) * 0.32);
    const rB = Math.min(14, wB * 0.45, (yB - yT) * 0.32);

    const head = bleed ? `M -4 ${f(yT - ear)} L 0 ${f(yT - ear)}` : `M 0 ${f(yT - ear)}`;
    const path = [
      head,
      `C 0 ${f(yT - ear * 0.33)} ${f(ear * 0.33)} ${f(yT)} ${f(Math.min(ear, wT * 0.42))} ${f(yT)}`,
      `L ${f(wT - rT)} ${f(yT)}`,
      `C ${f(wT - rT * 0.42)} ${f(yT)} ${f(wT)} ${f(yT + rT * 0.42)} ${f(wT)} ${f(yT + rT)}`,
      `C ${f(wT)} ${f((yT + yB) * 0.5 - (yB - yT) * 0.16)} ${f(wB)} ${f((yT + yB) * 0.5 + (yB - yT) * 0.16)} ${f(wB)} ${f(yB - rB)}`,
      `C ${f(wB)} ${f(yB - rB * 0.42)} ${f(wB - rB * 0.42)} ${f(yB)} ${f(wB - rB)} ${f(yB)}`,
      `L ${f(Math.min(ear, wB * 0.42))} ${f(yB)}`,
      `C ${f(ear * 0.33)} ${f(yB)} 0 ${f(yB + ear * 0.33)} 0 ${f(yB + ear)}`,
      bleed ? `L -4 ${f(yB + ear)} Z` : `Z`,
    ].join(" ");

    return {
      path,
      width: (wT + wB) * 0.5,
      height: yB - yT,
      ear,
      radius: (rT + rB) * 0.5,
    };
  }

  // Case E: Pure Right Edge
  const yT = clamp(s1 - m.sTR - winY, ear + 2, STAGE_H - 24);
  const yB = clamp(s2 - m.sTR - winY, yT + 24, STAGE_H - ear - 2);
  const wT = velS < 0 ? tLead : tTail;
  const wB = velS >= 0 ? tLead : tTail;
  const rT = Math.min(14, wT * 0.45, (yB - yT) * 0.32);
  const rB = Math.min(14, wB * 0.45, (yB - yT) * 0.32);
  const x0 = STAGE_W;

  const head = bleed ? `M ${x0 + 4} ${f(yT - ear)} L ${x0} ${f(yT - ear)}` : `M ${x0} ${f(yT - ear)}`;
  const path = [
    head,
    `C ${x0} ${f(yT - ear * 0.33)} ${f(x0 - ear * 0.33)} ${f(yT)} ${f(x0 - Math.min(ear, wT * 0.42))} ${f(yT)}`,
    `L ${f(x0 - wT + rT)} ${f(yT)}`,
    `C ${f(x0 - wT + rT * 0.42)} ${f(yT)} ${f(x0 - wT)} ${f(yT + rT * 0.42)} ${f(x0 - wT)} ${f(yT + rT)}`,
    `C ${f(x0 - wT)} ${f((yT + yB) * 0.5 - (yB - yT) * 0.16)} ${f(x0 - wB)} ${f((yT + yB) * 0.5 + (yB - yT) * 0.16)} ${f(x0 - wB)} ${f(yB - rB)}`,
    `C ${f(x0 - wB)} ${f(yB - rB * 0.42)} ${f(x0 - wB + rB * 0.42)} ${f(yB)} ${f(x0 - wB + rB)} ${f(yB)}`,
    `L ${f(x0 - Math.min(ear, wB * 0.42))} ${f(yB)}`,
    `C ${f(x0 - ear * 0.33)} ${f(yB)} ${x0} ${f(yB + ear * 0.33)} ${x0} ${f(yB + ear)}`,
    bleed ? `L ${x0 + 4} ${f(yB + ear)} Z` : `Z`,
  ].join(" ");

  return {
    path,
    width: (wT + wB) * 0.5,
    height: yB - yT,
    ear,
    radius: (rT + rB) * 0.5,
  };
}
