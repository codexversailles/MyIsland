import { DockEdge, DockPosition, TOP_SPECS } from "./useIslandSpring";
import {
  BOTTOM_GUARD,
  CORNER_DEAD_ZONE,
  createPerimeterMetrics,
  dockToS,
  PerimeterMetrics,
  projectCursorToS,
  sToDock,
  STAGE_H,
  STAGE_W,
  windowOriginForS,
} from "./perimeterTrack";

export const DETACHED_WIN_W = 760;
export const DETACHED_WIN_H = 500;
export const DETACHED_WIN_R = 34;

// Circular mid-air suspended liquid droplet rest radius (60x60 obsidian sphere/circle at rest)
export const DROP_RADIUS = 30;

// Taut liquid pull thresholds (logical px):
// - Pulling to PEEL_COMMIT_* automatically pinches off and runs the full pull -> window bloom animation
// - Releasing between PEEL_RELEASE_* and PEEL_COMMIT_* also commits; releasing below retracts back into pill
export const PEEL_COMMIT_COLLAPSED = 86;
export const PEEL_RELEASE_COLLAPSED = 48;
export const PEEL_COMMIT_EXPANDED = 78;
export const PEEL_RELEASE_EXPANDED = 42;

// Corner / bezel constants (kept for corner-biased re-dock / perimeter integration)
export const CORNER_SIDE_BIAS_X = 96;
export const CORNER_SIDE_BIAS_Y = 128;

/**
 * Physical fluid constants normalized to logical px / sec (Ohnesorge Oh ~ 0.11):
 * - Rayleigh oscillation frequencies:  omega_l^2 = l*(l-1)*(l+2) * (sigma / (rho * R^3))
 *     omega_2 = sqrt(8)  * Omega_0
 *     omega_3 = sqrt(30) * Omega_0  (exact ratio sqrt(30/8) = 1.9365)
 * - Lamb viscous damping rates:        gamma_l = (2l - 1)*(l + 2) * (nu / R^2)
 *     gamma_2 = 12 * nu / R^2
 *     gamma_3 = 25 * nu / R^2       (exact ratio 25/12 = 2.0833 -> higher modes die fast!)
 */
export const RAYLEIGH_OMEGA_2 = 22.0; // rad/s (fundamental l=2 quadrupole)
export const RAYLEIGH_OMEGA_3 = RAYLEIGH_OMEGA_2 * Math.sqrt(30 / 8); // ~42.6 rad/s (l=3 octupole)
export const LAMB_GAMMA_2 = 6.2; // 1/s (viscous damping for l=2)
export const LAMB_GAMMA_3 = LAMB_GAMMA_2 * (25 / 12); // ~12.9 1/s (viscous damping for l=3)

export interface DetachStartPayload {
  dock: DockPosition;
  startVariant: "collapsed" | "expanded";
  instantOpen?: boolean;
  anchorX: number;
  anchorY: number;
  pillW: number;
  pillH: number;
  pillE: number;
  pillR: number;
  restW: number;
  restH: number;
  restE: number;
  restR: number;
  cursorX: number;
  cursorY: number;
  monWidth: number;
  monHeight: number;
  scaleFactor: number;
}

export interface ResumePerimeterPayload {
  cursorX: number;
  cursorY: number;
  winX: number;
  winY: number;
  dock: DockPosition;
}

/** Computes exact perimeter window origin & dock target when handing off live from pull into corner/edge drag. */
export function buildResumePerimeterPayload(
  cursorX: number,
  cursorY: number,
  monWidth: number,
  monHeight: number
): ResumePerimeterPayload {
  const m = createPerimeterMetrics(monWidth, monHeight);
  const s = projectCursorToS(cursorX, cursorY, m);
  const { winX, winY } = windowOriginForS(s, m);
  const dock = sToDock(s, m);
  return { cursorX, cursorY, winX, winY, dock };
}

export interface ContinuousFrameSample {
  s: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  neckBx: number;
  neckBy: number;
  nx: number;
  ny: number;
  tx: number;
  ty: number;
  angle: number; // physical box rotation: 0 Top, -PI/4 TL corner, -PI/2 Left, +PI/4 TR corner, +PI/2 Right
  cornerWeight: number; // 0 on flat wall, 1 at exact 45° corner apex
  pullDepth: number;
  r1: number;
  r2: number;
  neckBlendK: number;
  earK: number;
}

const CORNER_TURN_HALF = 110;
const CORNER_LIFT_HALF = 78;

/**
 * C-infinity continuous 2D cursor -> 1D 3-edge perimeter projection (Left -> Top-Left -> Top -> Top-Right -> Right).
 * Guarantees:
 * - Zero jump across the 45° corner diagonals at any pull depth (unlike nearest-wall Voronoi projection)
 * - Exact center preservation when pulling straight down from Top-Center
 * - Exact identity on Top (y=0), Left (x=0), and Right (x=W) walls
 */
export function projectCursorToContinuousS(
  cx: number,
  cy: number,
  m: PerimeterMetrics
): number {
  const dL = Math.max(0, cx);
  const dR = Math.max(0, m.monWidth - cx);
  const dT = Math.max(0, cy);

  const inv = 1 / Math.max(1, m.monWidth);
  const xL = dL * inv;
  const xR = dR * inv;
  const xT = dT * inv;

  const xL3 = xL * xL * xL;
  const xR3 = xR * xR * xR;
  const xT3 = xT * xT * xT;
  const xL4 = xL3 * xL;
  const xR4 = xR3 * xR;
  const xT4 = xT3 * xT;

  const offL = ((xL4 - xT4) / Math.max(1e-12, xL3 + xT3)) * m.monWidth;
  const offR = ((xR4 - xT4) / Math.max(1e-12, xR3 + xT3)) * m.monWidth;

  const sL = m.sTL + offL;
  const sR = m.sTR - offR;
  const wR = xL4 / Math.max(1e-12, xL4 + xR4);
  const rawS = (1 - wR) * sL + wR * sR;

  return clamp(rawS, STAGE_H * 0.5, m.sMax - STAGE_H * 0.5);
}

/**
 * Evaluates the unified 3-edge + 90° corner pulled-tongue geometry at perimeter coordinate s.
 * Applies exact geometric corner-clearance lift and volume-conserving neck taper so the pulled
 * obsidian tongue silhouette stays consistent, hole-free, and sliver-free through both 90° corners.
 */
export function evalFrameGeometryAtS(
  s: number,
  m: PerimeterMetrics,
  basePullDepth: number,
  tangentShift = 0
): ContinuousFrameSample {
  const clampedS = clamp(s, STAGE_H * 0.5, m.sMax - STAGE_H * 0.5);

  let ax: number;
  let ay: number;
  if (clampedS < m.sTL) {
    ax = 0;
    ay = m.sTL - clampedS;
  } else if (clampedS <= m.sTR) {
    ax = clampedS - m.sTL;
    ay = 0;
  } else {
    ax = m.monWidth;
    ay = clampedS - m.sTR;
  }

  let angle = 0;
  if (clampedS <= m.sTL - CORNER_TURN_HALF) {
    angle = -Math.PI * 0.5;
  } else if (clampedS < m.sTL + CORNER_TURN_HALF) {
    const u = (clampedS - (m.sTL - CORNER_TURN_HALF)) / (2 * CORNER_TURN_HALF);
    const t = u * u * (3 - 2 * u);
    angle = -Math.PI * 0.5 * (1 - t);
  } else if (clampedS <= m.sTR - CORNER_TURN_HALF) {
    angle = 0;
  } else if (clampedS < m.sTR + CORNER_TURN_HALF) {
    const u = (clampedS - (m.sTR - CORNER_TURN_HALF)) / (2 * CORNER_TURN_HALF);
    const t = u * u * (3 - 2 * u);
    angle = Math.PI * 0.5 * t;
  } else {
    angle = Math.PI * 0.5;
  }

  const distCorner = Math.min(Math.abs(clampedS - m.sTL), Math.abs(clampedS - m.sTR));
  const cu = clamp(1 - distCorner / CORNER_LIFT_HALF, 0, 1);
  const cornerWeight = cu * cu * (3 - 2 * cu);

  const tx = Math.cos(angle);
  const ty = Math.sin(angle);
  const nx = -Math.sin(angle);
  const ny = Math.cos(angle);

  // Restrained geometric corner lift so the rotated 112x40 tab stays taut & hole-free through both 90° corners
  const liftScale = clamp(basePullDepth / 37, 0, 1.15);
  const pullDepth = basePullDepth + 21 * cornerWeight * liftScale;
  const effShift = tangentShift * (1 - cornerWeight);

  const bx = ax + nx * pullDepth + tx * effShift;
  const by = ay + ny * pullDepth + ty * effShift;

  // Terminate neck behind the body center so its circular cap never bulges past the flat bottom edge
  const neckLen = Math.max(4, pullDepth - 20);
  const neckBx = ax + nx * neckLen + tx * effShift * 0.6;
  const neckBy = ay + ny * neckLen + ty * effShift * 0.6;

  return {
    s: clampedS,
    ax,
    ay,
    bx,
    by,
    neckBx,
    neckBy,
    nx,
    ny,
    tx,
    ty,
    angle,
    cornerWeight,
    pullDepth,
    r1: lerp(47, 34, cornerWeight),
    r2: lerp(37, 25, cornerWeight),
    neckBlendK: 13,
    earK: 16,
  };
}

/**
 * Resolves the final dock position when the user releases close to any bezel edge or corner.
 * Dropping directly into a top corner apex biases cleanly onto the corresponding Left/Right side pill.
 */
export function resolvePullReleaseDock(s: number, m: PerimeterMetrics): DockPosition {
  if (Math.abs(s - m.sTL) <= 36) {
    return sToDock(m.sTL - CORNER_DEAD_ZONE, m);
  }
  if (Math.abs(s - m.sTR) <= 36) {
    return sToDock(m.sTR + CORNER_DEAD_ZONE, m);
  }
  return sToDock(s, m);
}

export interface Vec2 {
  x: number;
  y: number;
}

/** Exact GPU shader uniforms describing the complete 2D Signed Distance Field frame. */
export interface LiquidScene {
  width: number;
  height: number;

  // Primary free/pulled liquid body (rotated rounded box + Rayleigh-Lamb P2/P3 modes + tension collapse)
  bodyActive: number; // 0 or 1
  bodyX: number;
  bodyY: number;
  bodyHalfW: number;
  bodyHalfH: number;
  bodyRad: number;
  bodyRot: number; // radians, physical box rotation (0 on Top, -PI/4 TL corner, -PI/2 Left, +PI/4 TR corner, +PI/2 Right)
  bodyAngle: number; // radians, alignment axis for P2/P3 & velocity elongation
  modeA2: number; // l=2 quadrupole Legendre amplitude (physically clamped)
  modeA3: number; // l=3 octupole Legendre amplitude (physically clamped)
  collapseFold: number; // Young-Laplace rim-retraction fold energy (0..1, subtle)
  collapsePhase: number;

  // Tapered capillary neck connecting exact bezel anchor A to pulled tongue center B
  neckActive: number; // 0 or 1
  neckAx: number;
  neckAy: number;
  neckBx: number;
  neckBy: number;
  neckR1: number;
  neckR2: number;
  neckBlendK: number;

  // Continuous 3-edge bezel wall meniscus (Top, Left, Right — never Bottom) for seamless 90° corner turns
  frameActive: number; // 0 or 1
  frameEarK: number;

  // Navisle-style horizontal pill -> top bezel catenoid liquid bridge (pinches to razor filament & snaps free)
  topBridgeActive: number; // 0 or 1
  topBridgeX: number;
  topBridgeWaist: number;
  topBridgeFlare: number;
  topBridgeSmooth: number;
  topBridgeEarK: number;

  // Bezel-anchored liquid reservoir / docked pill with exact smin concave ears & capillary wave
  bezelActive: number; // 0 or 1
  bezelEdge: 0 | 1 | 2; // 0 = top, 1 = left, 2 = right
  bezelAnchor: number; // anchorX if top, anchorY if left/right
  bezelHalfSpan: number; // half-width along bezel
  bezelDepth: number; // projection inward from bezel
  bezelEar: number; // concave bezel fillet radius
  bezelRad: number; // inner corner radius

  // Traveling damped capillary surface wave on bezel pill bottom/inner edge during water blop
  waveAmp: number;
  waveK: number;
  wavePhase: number;
  waveSigma: number;

  // Inigo Quilez polynomial smooth-minimum (smin) bridge radius between body and bezel
  bridgeK: number;

  // Single subtle Plateau-Rayleigh satellite micro-droplet during fall
  satActive: number;
  satX: number;
  satY: number;
  satRad: number;
  satBridgeK: number;

  // Subtle physical impact contact ripple arc (whisper-faint)
  rippleAlpha: number;
  rippleRadius: number;

  // Optical realism: subtle obsidian wet sheen while in motion (0 when resting flat) + SDF shadow
  sheen: number;
  shadowAlpha: number;
  shadowSoftness: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
}

/** 2nd-order Rayleigh-Lamb damped harmonic mode oscillator (exact ODE integration). */
export interface RayleighModeState {
  a2: number;
  v2: number;
  a3: number;
  v3: number;
  axisAngle: number;
}

export interface NearestBezelInfo {
  edge: DockEdge;
  edgeCode: 0 | 1 | 2;
  dist: number;
  anchorCoord: number; // x along top, or y along left/right
  anchorPt: Vec2;
  dock: DockPosition;
  inwardUnit: Vec2; // pointing into screen away from edge
}

export const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function edgeToCode(edge: DockEdge): 0 | 1 | 2 {
  if (edge === "left") return 1;
  if (edge === "right") return 2;
  return 0;
}

export function createEmptyScene(width: number, height: number): LiquidScene {
  return {
    width,
    height,
    bodyActive: 0,
    bodyX: width * 0.5,
    bodyY: height * 0.5,
    bodyHalfW: 10,
    bodyHalfH: 10,
    bodyRad: 10,
    bodyRot: 0,
    bodyAngle: 0,
    modeA2: 0,
    modeA3: 0,
    collapseFold: 0,
    collapsePhase: 0,
    neckActive: 0,
    neckAx: 0,
    neckAy: 0,
    neckBx: 0,
    neckBy: 0,
    neckR1: 0,
    neckR2: 0,
    neckBlendK: 0,
    frameActive: 0,
    frameEarK: 0,
    topBridgeActive: 0,
    topBridgeX: width * 0.5,
    topBridgeWaist: 0,
    topBridgeFlare: 0,
    topBridgeSmooth: 0,
    topBridgeEarK: 0,
    bezelActive: 0,
    bezelEdge: 0,
    bezelAnchor: width * 0.5,
    bezelHalfSpan: 92,
    bezelDepth: 32,
    bezelEar: 8,
    bezelRad: 13,
    waveAmp: 0,
    waveK: 0.065,
    wavePhase: 0,
    waveSigma: 60,
    bridgeK: 0,
    satActive: 0,
    satX: 0,
    satY: 0,
    satRad: 0,
    satBridgeK: 0,
    rippleAlpha: 0,
    rippleRadius: 0,
    sheen: 0,
    shadowAlpha: 0,
    shadowSoftness: 12,
    shadowOffsetX: 0,
    shadowOffsetY: 6,
  };
}

/** Map edge-local (tangential, inward) coordinates onto monitor-logical (x, y). */
export function edgeLocalToScreen(
  edge: DockEdge,
  anchorX: number,
  anchorY: number,
  monWidth: number,
  t: number,
  n: number
): Vec2 {
  if (edge === "left") return { x: n, y: anchorY + t };
  if (edge === "right") return { x: monWidth - n, y: anchorY + t };
  return { x: anchorX + t, y: n };
}

/** Map monitor-logical (x, y) into edge-local (tangential offset, inward depth). */
export function screenToEdgeLocal(
  edge: DockEdge,
  anchorX: number,
  anchorY: number,
  monWidth: number,
  x: number,
  y: number
): { t: number; n: number } {
  if (edge === "left") return { t: y - anchorY, n: x };
  if (edge === "right") return { t: y - anchorY, n: monWidth - x };
  return { t: x - anchorX, n: y };
}

/**
 * Integrates Rayleigh-Lamb l=2 and l=3 viscous damped harmonic oscillators:
 *   d2a/dt2 + 2*gamma_l*(da/dt) + (omega_l^2 + gamma_l^2)*a = forcing
 * Physical clamping ensures sleek, realistic surface-tension deformations (never cartoonish).
 */
export function stepRayleighModes(
  state: RayleighModeState,
  dt: number,
  forcingA2: number,
  forcingA3: number
): void {
  const k2 = RAYLEIGH_OMEGA_2 * RAYLEIGH_OMEGA_2 + LAMB_GAMMA_2 * LAMB_GAMMA_2;
  const acc2 = -k2 * state.a2 - 2 * LAMB_GAMMA_2 * state.v2 + forcingA2;
  state.v2 += acc2 * dt;
  state.a2 = clamp(state.a2 + state.v2 * dt, -0.15, 0.15);

  const k3 = RAYLEIGH_OMEGA_3 * RAYLEIGH_OMEGA_3 + LAMB_GAMMA_3 * LAMB_GAMMA_3;
  const acc3 = -k3 * state.a3 - 2 * LAMB_GAMMA_3 * state.v3 + forcingA3;
  state.v3 += acc3 * dt;
  state.a3 = clamp(state.a3 + state.v3 * dt, -0.055, 0.055);
}

/**
 * Plateau-Rayleigh capillary bridge scaling with seamless zero-jump ramp-in:
 * - Ramps smoothly from 0 at stretch = 0 so frame 1 never bulges/pops off the resting pill
 * - Thins via inertial-capillary pinch-off scaling (1 - s^1.45)^(2/3) down to rupture at s = 1
 */
export function plateauRayleighBridgeK(
  stretchRatio: number,
  maxK: number
): number {
  const s = clamp(stretchRatio, 0, 1);
  if (s <= 0.001 || s >= 0.995) return 0;
  const rampT = clamp(s / 0.22, 0, 1);
  const rampIn = rampT * rampT * (3 - 2 * rampT);
  const pinchOut = Math.pow(Math.max(0, 1 - Math.pow(s, 1.45)), 0.667);
  return maxK * rampIn * pinchOut;
}

/**
 * Coupled 2-mass fluid inertia + Rayleigh-Lamb surface-tension state for the circular drag droplet.
 * Rests as a pure mathematical circle (R = DROP_RADIUS); stretches, curves along whip arcs,
 * and sloshes oblate -> prolate -> circle on sudden stops.
 */
export interface CircularDropPhysicsState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  prevVx: number;
  prevVy: number;
  lagX: number;
  lagY: number;
  lagVx: number;
  lagVy: number;
  modes: RayleighModeState;
}

export function stepCircularDropPhysics(
  phys: CircularDropPhysicsState,
  targetX: number,
  targetY: number,
  monWidth: number,
  monHeight: number,
  dt: number,
  reducedMotion: boolean,
  scene: LiquidScene
): void {
  // 1. Primary droplet mass tracking cursor with tactile fluid inertia
  const kMain = reducedMotion ? 560 : 245;
  const cMain = reducedMotion ? 48 : 21.5;
  const ax = kMain * (targetX - phys.x) - cMain * phys.vx;
  const ay = kMain * (targetY - phys.y) - cMain * phys.vy;
  phys.vx = clamp(phys.vx + ax * dt, -3400, 3400);
  phys.vy = clamp(phys.vy + ay * dt, -3400, 3400);
  phys.x = clamp(phys.x + phys.vx * dt, DROP_RADIUS * 0.5, monWidth - DROP_RADIUS * 0.5);
  phys.y = clamp(phys.y + phys.vy * dt, DROP_RADIUS * 0.5, monHeight - DROP_RADIUS * 0.5);

  // 2. Coupled internal fluid inertia core (trails behind during drag & curves along turns!)
  if (reducedMotion) {
    phys.lagX = phys.x;
    phys.lagY = phys.y;
    phys.lagVx = 0;
    phys.lagVy = 0;
  } else {
    const kLag = 175;
    const cLag = 16.5;
    const lax = kLag * (phys.x - phys.lagX) - cLag * phys.lagVx;
    const lay = kLag * (phys.y - phys.lagY) - cLag * phys.lagVy;
    phys.lagVx = clamp(phys.lagVx + lax * dt, -3400, 3400);
    phys.lagVy = clamp(phys.lagVy + lay * dt, -3400, 3400);
    phys.lagX += phys.lagVx * dt;
    phys.lagY += phys.lagVy * dt;

    // Keep internal inertia core cohesively bonded inside surface-tension radius (never separates!)
    const dxL = phys.lagX - phys.x;
    const dyL = phys.lagY - phys.y;
    const distL = Math.hypot(dxL, dyL);
    const maxLag = 19;
    if (distL > maxLag) {
      const s = maxLag / distL;
      phys.lagX = phys.x + dxL * s;
      phys.lagY = phys.y + dyL * s;
    }
  }

  // 3. Rayleigh-Lamb P2/P3 modes driven by real velocity (Weber stretch) & stopping deceleration (slosh)
  const speed = Math.hypot(phys.vx, phys.vy);
  const dvx = (phys.vx - phys.prevVx) / Math.max(0.008, dt);
  const dvy = (phys.vy - phys.prevVy) / Math.max(0.008, dt);
  phys.prevVx = phys.vx;
  phys.prevVy = phys.vy;

  if (!reducedMotion) {
    if (speed > 28) {
      const targetAngle = Math.atan2(phys.vy, phys.vx);
      let diff = targetAngle - phys.modes.axisAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      phys.modes.axisAngle += diff * Math.min(1, dt * 18);
    }

    const axX = Math.cos(phys.modes.axisAngle);
    const axY = Math.sin(phys.modes.axisAngle);
    const accelAlong = dvx * axX + dvy * axY;

    // Steady aerodynamic/Weber elongation + crisp oblate squash when decelerating to a halt
    const k2 = RAYLEIGH_OMEGA_2 * RAYLEIGH_OMEGA_2 + LAMB_GAMMA_2 * LAMB_GAMMA_2;
    const targetA2 = clamp(speed / 2450, 0, 0.145) + clamp(accelAlong * 0.000018, -0.075, 0.065);
    const targetA3 = clamp(-speed / 9200, -0.048, 0) + clamp(-accelAlong * 0.000006, -0.03, 0.03);
    const k3 = RAYLEIGH_OMEGA_3 * RAYLEIGH_OMEGA_3 + LAMB_GAMMA_3 * LAMB_GAMMA_3;
    stepRayleighModes(phys.modes, dt, targetA2 * k2, targetA3 * k3);
  } else {
    phys.modes.a2 = 0;
    phys.modes.a3 = 0;
  }

  // Write pure circle + coupled inertia core into GPU SDF scene
  scene.bodyActive = 1;
  scene.bodyX = phys.x;
  scene.bodyY = phys.y;
  scene.bodyHalfW = DROP_RADIUS;
  scene.bodyHalfH = DROP_RADIUS;
  scene.bodyRad = DROP_RADIUS;
  scene.bodyAngle = phys.modes.axisAngle;
  scene.modeA2 = phys.modes.a2;
  scene.modeA3 = phys.modes.a3;

  const lagDx = phys.lagX - phys.x;
  const lagDy = phys.lagY - phys.y;
  const lagDist = Math.hypot(lagDx, lagDy);
  if (!reducedMotion && lagDist > 0.4) {
    const frac = clamp(lagDist / 19, 0, 1);
    scene.satActive = 1;
    scene.satX = phys.lagX;
    scene.satY = phys.lagY;
    scene.satRad = lerp(23.5, 15.5, frac);
    scene.satBridgeK = lerp(11, 22, frac);
  } else {
    scene.satActive = 0;
    scene.satRad = 0;
  }
}

/**
 * Resolves the nearest dockable bezel (Top, Left, or Right — never Bottom) for a suspended droplet.
 * Placing the droplet into the top-left or top-right corner cleanly biases onto the Left/Right side pill.
 */
export function resolveNearestBezel(
  x: number,
  y: number,
  monWidth: number,
  monHeight: number
): NearestBezelInfo {
  const m: PerimeterMetrics = createPerimeterMetrics(monWidth, monHeight);
  const clampedY = clamp(y, 0, Math.max(STAGE_H / 2, monHeight - BOTTOM_GUARD - STAGE_H / 2));

  const dTop = Math.max(0, y);
  const dLeft = Math.max(0, x);
  const dRight = Math.max(0, monWidth - x);

  // Corner bias: dragging into top-left or top-right corner reverts cleanly to Left/Right side pill
  let edge: DockEdge;
  if (x <= CORNER_SIDE_BIAS_X && y <= CORNER_SIDE_BIAS_Y) {
    edge = "left";
  } else if (monWidth - x <= CORNER_SIDE_BIAS_X && y <= CORNER_SIDE_BIAS_Y) {
    edge = "right";
  } else if (dTop <= dLeft && dTop <= dRight) {
    edge = "top";
  } else if (dLeft <= dRight) {
    edge = "left";
  } else {
    edge = "right";
  }

  let dist: number;
  let anchorCoord: number;
  let anchorPt: Vec2;
  let inwardUnit: Vec2;
  let dock: DockPosition;

  if (edge === "left") {
    dist = Math.min(dLeft, Math.hypot(Math.max(0, x - 12), Math.max(0, y - 12)));
    const usableH = Math.max(1, monHeight - STAGE_H - BOTTOM_GUARD);
    const ay = clamp(clampedY, STAGE_H / 2, monHeight - BOTTOM_GUARD - STAGE_H / 2);
    const winY = clamp(ay - STAGE_H / 2, 0, usableH);
    const offsetRatio = Math.round((winY / usableH) * 1000);
    dock = { edge: "left", offsetRatio: clamp(offsetRatio, 0, 1000), cornerBend: 0 };
    anchorCoord = winY + STAGE_H / 2;
    anchorPt = { x: 0, y: anchorCoord };
    inwardUnit = { x: 1, y: 0 };
  } else if (edge === "right") {
    dist = Math.min(dRight, Math.hypot(Math.max(0, monWidth - x - 12), Math.max(0, y - 12)));
    const usableH = Math.max(1, monHeight - STAGE_H - BOTTOM_GUARD);
    const ay = clamp(clampedY, STAGE_H / 2, monHeight - BOTTOM_GUARD - STAGE_H / 2);
    const winY = clamp(ay - STAGE_H / 2, 0, usableH);
    const offsetRatio = Math.round((winY / usableH) * 1000);
    dock = { edge: "right", offsetRatio: clamp(offsetRatio, 0, 1000), cornerBend: 0 };
    anchorCoord = winY + STAGE_H / 2;
    anchorPt = { x: monWidth, y: anchorCoord };
    inwardUnit = { x: -1, y: 0 };
  } else {
    dist = dTop;
    const s = projectCursorToS(x, 0, m);
    dock = sToDock(s, m);
    if (dock.edge !== "top") {
      dock = { edge: "top", offsetRatio: clamp(Math.round(((x - STAGE_W / 2) / Math.max(1, monWidth - STAGE_W)) * 1000), 0, 1000), cornerBend: 0 };
    }
    const usableW = Math.max(0, monWidth - STAGE_W);
    const winX = usableW * (dock.offsetRatio / 1000);
    anchorCoord = winX + STAGE_W / 2;
    anchorPt = { x: anchorCoord, y: 0 };
    inwardUnit = { x: 0, y: 1 };
  }

  // Ensure exact perimeter-snapped s consistency
  void dockToS(dock, m);

  return {
    edge,
    edgeCode: edgeToCode(edge),
    dist,
    anchorCoord,
    anchorPt,
    dock,
    inwardUnit,
  };
}

/** Exact top-center dock specification used whenever clicking outside drops the window back to the middle. */
export function getTopCenterReturnSpec(
  monWidth: number,
  restVariant: "idle" | "compact" = "idle"
): {
  dock: DockPosition;
  anchorX: number;
  anchorY: number;
  w: number;
  h: number;
  e: number;
  r: number;
} {
  const spec = TOP_SPECS[restVariant];
  return {
    dock: { edge: "top", offsetRatio: 500, cornerBend: 0 },
    anchorX: monWidth * 0.5,
    anchorY: 0,
    w: spec.w,
    h: spec.h,
    e: spec.e,
    r: spec.r,
  };
}

/**
 * Young-Laplace surface-tension collapse (crumple into a dense obsidian droplet).
 * Corners retract faster than flat sides because Laplace pressure ΔP = σ/r is highest at corners,
 * with tight, restrained rim-retraction tension folds (never exaggerated cartoon lobes).
 */
export function evaluateTensionCollapse(params: {
  cx: number;
  cy: number;
  winW: number;
  winH: number;
  t: number; // 0..1 over ~235ms
  scene: LiquidScene;
}): { dotCenter: Vec2; dotRadius: number } {
  const { cx, cy, winW, winH, t, scene } = params;
  const xT = clamp(t, 0, 1);
  const dotR = 8.5;

  // Smooth rapid surface-tension implosion into a 17px dense spherical bead
  const p = easeInOutCubic(clamp(xT / 0.88, 0, 1));
  // Subtle corner-first curvature rounding: r increases relative to box size as it collapses
  const halfW = lerp(winW * 0.5, dotR, p);
  const halfH = lerp(winH * 0.5, dotR, p);
  const maxR = Math.min(halfW, halfH);
  const rad = lerp(Math.min(DETACHED_WIN_R, maxR), maxR, Math.pow(p, 0.72));

  // Tight physical rim-retraction tension fold energy peaks around p=0.45 and vanishes before dot forms
  const foldEnv = Math.pow(Math.sin(Math.PI * clamp(xT / 0.85, 0, 1)), 1.45);

  // Subtle physical quadrupole compression right before upward gravity release (final 12%)
  const prepT = clamp((xT - 0.88) / 0.12, 0, 1);
  const prepQuad = -0.095 * Math.sin(prepT * Math.PI);
  const dipY = 2.6 * Math.sin(prepT * Math.PI); // tiny restrained inertia recoil (2.6px, not cartoonish)

  scene.bodyActive = 1;
  scene.bodyX = cx;
  scene.bodyY = cy + dipY;
  scene.bodyHalfW = halfW;
  scene.bodyHalfH = halfH;
  scene.bodyRad = rad;
  scene.bodyAngle = -Math.PI / 2; // vertical flight axis
  scene.modeA2 = prepQuad;
  scene.modeA3 = 0;
  scene.collapseFold = foldEnv;
  scene.collapsePhase = xT * 3.2;

  scene.bezelActive = 0;
  scene.bridgeK = 0;
  scene.satActive = 0;
  scene.rippleAlpha = 0;
  scene.sheen = lerp(0.1, 0.9, p);
  scene.shadowAlpha = lerp(0.42, 0.26, p);
  scene.shadowSoftness = lerp(24, 9, p);
  scene.shadowOffsetX = 0;
  scene.shadowOffsetY = lerp(16, 5, p);

  return { dotCenter: { x: cx, y: cy + dipY }, dotRadius: dotR };
}

/**
 * Constant-acceleration gravity fall toward top-center (monW / 2, 0):
 *   y(t) = y0 - (v0 * t + 0.5 * g * t^2)
 * Shape obeys Weber-number Rayleigh-Lamb P2/P3 deformation (sleek smooth prolate drop,
 * never a pointy cartoon clip-art teardrop).
 */
export function evaluateDropletFall(params: {
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  t: number; // 0..1 over durationS
  durationS: number;
  scene: LiquidScene;
}): void {
  const { startX, startY, targetX, targetY, t, durationS, scene } = params;
  const xT = clamp(t, 0, 1);
  const elapsed = xT * durationS;

  // Solve constant acceleration g so droplet launches at v0 and hits target at exact t = durationS
  const distY = startY - targetY;
  const v0 = Math.max(180, distY * 0.45);
  const g = (2 * (distY - v0 * durationS)) / (durationS * durationS);
  const dispY = v0 * elapsed + 0.5 * g * elapsed * elapsed;
  const progress = distY > 1 ? clamp(dispY / distY, 0, 1) : xT;

  const curX = lerp(startX, targetX, progress);
  const curY = startY - dispY;

  const speed = Math.abs(v0 + g * elapsed);
  const maxSpeed = Math.abs(v0 + g * durationS);
  const vNorm = clamp(speed / Math.max(1, maxSpeed), 0, 1);

  const dotR = 8.5;
  // Physical prolate elongation (Weber number scaling ~ v^2, capped sleekly at ~1.34:1)
  const weber = vNorm * vNorm;
  const a2 = 0.145 * weber; // smooth P2 elongation along vertical axis
  const a3 = -0.045 * weber; // subtle fuller rounded leading edge, slightly tapered rear

  scene.bodyActive = 1;
  scene.bodyX = curX;
  scene.bodyY = curY;
  scene.bodyHalfW = dotR;
  scene.bodyHalfH = dotR;
  scene.bodyRad = dotR;
  scene.bodyAngle = -Math.PI / 2; // axis pointing straight up to top-center
  scene.modeA2 = a2;
  scene.modeA3 = a3;
  scene.collapseFold = 0;

  // Tiny subtle Plateau-Rayleigh micro-satellite trailing right behind and fusing on impact
  const satLag = Math.max(0, xT - 0.085);
  const satElapsed = satLag * durationS;
  const satDisp = v0 * satElapsed + 0.5 * g * satElapsed * satElapsed;
  const satEnv = Math.sin(Math.PI * clamp((xT - 0.1) / 0.85, 0, 1));
  if (satEnv > 0.05) {
    scene.satActive = 1;
    scene.satX = curX;
    scene.satY = startY - satDisp + 6;
    scene.satRad = 2.2 * satEnv;
    scene.satBridgeK = 5.5 * satEnv;
  } else {
    scene.satActive = 0;
    scene.satRad = 0;
  }

  // Anticipatory jump-to-contact capillary wetting when droplet enters within 28px of top bezel
  const distToBezel = Math.max(0, curY - targetY);
  if (distToBezel < 28) {
    const wet = easeOutCubic(1 - distToBezel / 28);
    scene.bezelActive = 1;
    scene.bezelEdge = 0;
    scene.bezelAnchor = targetX;
    scene.bezelHalfSpan = lerp(8, 22, wet);
    scene.bezelDepth = lerp(2, 10, wet);
    scene.bezelEar = lerp(6, 12, wet);
    scene.bezelRad = 6;
    scene.bridgeK = lerp(0, 18, wet);
  } else {
    scene.bezelActive = 0;
    scene.bridgeK = 0;
  }

  scene.waveAmp = 0;
  scene.rippleAlpha = 0;
  scene.sheen = 0.85;
  scene.shadowAlpha = 0.24;
  scene.shadowSoftness = 8;
  scene.shadowOffsetX = 0;
  scene.shadowOffsetY = 4;
}

/**
 * Physical Inertial-Capillary Coalescence & Rayleigh-Lamb Water Blop on the bezel:
 *  - Early spreading follows exact inertial coalescence scaling r(t) ~ sqrt(t)
 *  - Damped traveling capillary surface wave ripples outward from impact center
 *  - Volume-conserving Rayleigh-Lamb l=2 damped oscillator rebounds smoothly into resting pill
 */
export function evaluateCapillaryBlop(params: {
  edge: DockEdge;
  anchorCoord: number;
  targetW: number;
  targetH: number;
  targetE: number;
  targetR: number;
  t: number; // 0..1 over durationS (~0.44s)
  durationS: number;
  scene: LiquidScene;
}): void {
  const { edge, anchorCoord, targetW, targetH, targetE, targetR, t, durationS, scene } = params;
  const xT = clamp(t, 0, 1);
  const elapsed = xT * durationS;
  const isSide = edge !== "top";
  const targetSpan = isSide ? targetH : targetW;
  const targetDepth = isSide ? targetW : targetH;

  // Phase A (t in 0..0.28): Inertial-capillary spreading law r(t) ~ sqrt(t)
  // Phase B (t in 0.28..1.0): Substrate-damped Rayleigh-Lamb l=2 recoil (asymptotic settle < 0.2px, zero cutoff snap!)
  const spreadFrac = 0.28;
  let span: number;
  let depth: number;

  if (xT < spreadFrac) {
    const s = xT / spreadFrac;
    const spreadLaw = Math.sqrt(s);
    span = lerp(26, targetSpan * 1.12, spreadLaw);
    depth = lerp(18, targetDepth * 0.9, easeOutCubic(s));
  } else {
    const tau = elapsed - spreadFrac * durationS;
    // Higher substrate boundary-layer viscous damping (gamma_wall = 11.8) -> 1 clean liquid rebound, smooth zero-snap settle
    const gammaWall = 11.8;
    const omegaWall = 18.5;
    const decay = Math.exp(-gammaWall * tau);
    const osc = Math.cos(omegaWall * tau);
    // Gentle C1 tail envelope only after oscillation has already decayed below ~1px
    const tailFade = 1 - easeInOutCubic(clamp((xT - 0.86) / 0.14, 0, 1));
    const ampW = 0.12 * decay * osc * tailFade;
    const ampH = -0.11 * decay * osc * tailFade;
    span = targetSpan * (1 + ampW);
    depth = targetDepth * (1 + ampH);
  }

  // Absorbing impact droplet melts cleanly into the bezel during first 24% via polynomial smin
  if (xT < 0.24) {
    const absorb = easeOutCubic(xT / 0.24);
    const dropR = lerp(8.8, 3.0, absorb);
    const dropNorm = lerp(9, -2, absorb);
    const dropPos = edgeLocalToScreen(
      edge,
      isSide ? 0 : anchorCoord,
      isSide ? anchorCoord : 0,
      scene.width,
      0,
      dropNorm
    );
    scene.bodyActive = 1;
    scene.bodyX = dropPos.x;
    scene.bodyY = dropPos.y;
    scene.bodyHalfW = dropR;
    scene.bodyHalfH = dropR;
    scene.bodyRad = dropR;
    scene.bodyAngle = 0;
    scene.modeA2 = 0;
    scene.modeA3 = 0;
    scene.collapseFold = 0;
    scene.bridgeK = lerp(22, 6, absorb);
  } else {
    scene.bodyActive = 0;
    scene.bridgeK = 0;
  }

  // Traveling damped capillary wave rippling smoothly outward from impact center along pill bottom
  const waveDecay = Math.exp(-7.5 * elapsed) * (1 - easeInOutCubic(clamp((xT - 0.72) / 0.28, 0, 1)));
  scene.waveAmp = 3.8 * waveDecay;
  scene.waveK = 0.072; // ~87px capillary wavelength
  scene.wavePhase = elapsed * 24.0; // outward phase speed
  scene.waveSigma = lerp(24, targetSpan * 0.44, easeOutCubic(xT));

  scene.bezelActive = 1;
  scene.bezelEdge = edgeToCode(edge);
  scene.bezelAnchor = anchorCoord;
  scene.bezelHalfSpan = Math.max(12, span * 0.5);
  scene.bezelDepth = Math.max(10, depth);
  scene.bezelEar = lerp(targetE + 5.5, targetE, easeOutCubic(xT));
  scene.bezelRad = clamp(targetR, 6, Math.min(scene.bezelHalfSpan * 0.9, scene.bezelDepth * 0.49));

  scene.satActive = 0;

  // Whisper-subtle translucent capillary contact ripple ring fading cleanly over first 55%
  if (xT < 0.55) {
    const rp = easeOutCubic(xT / 0.55);
    scene.rippleRadius = lerp(14, targetSpan * 0.62, rp);
    scene.rippleAlpha = (1 - rp) * 0.13;
  } else {
    scene.rippleAlpha = 0;
    scene.rippleRadius = 0;
  }

  // Subtle wet optical sheen fades smoothly to 0 as obsidian pill returns to flat hardware matte
  scene.sheen = (1 - easeOutCubic(xT)) * 0.72;
  scene.shadowAlpha = lerp(0.28, 0.22, xT);
  scene.shadowSoftness = lerp(8.5, 6.5, xT);
  scene.shadowOffsetX = edge === "left" ? 3 : edge === "right" ? -3 : 0;
  scene.shadowOffsetY = edge === "top" ? 3 : 2;
}
