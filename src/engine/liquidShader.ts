import { LiquidScene } from "./liquidPhysics";

const VERT_SRC = `#version 300 es
precision highp float;

const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

out vec2 vUv;

void main() {
  vec2 pos = POS[gl_VertexID];
  gl_Position = vec4(pos, 0.0, 1.0);
  // Top-left (0, 0) to bottom-right (1, 1) matching monitor-logical coordinates
  vUv = vec2((pos.x + 1.0) * 0.5, (1.0 - pos.y) * 0.5);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;

uniform float uBodyActive;
uniform vec2 uBodyPos;
uniform vec2 uBodyHalf;
uniform float uBodyRad;
uniform float uBodyRot;
uniform float uBodyAngle;
uniform float uModeA2;
uniform float uModeA3;
uniform float uCollapseFold;
uniform float uCollapsePhase;

uniform float uNeckActive;
uniform vec2 uNeckA;
uniform vec2 uNeckB;
uniform float uNeckR1;
uniform float uNeckR2;
uniform float uNeckBlendK;

uniform float uFrameActive;
uniform float uFrameEarK;

uniform float uTopBridgeActive;
uniform float uTopBridgeX;
uniform float uTopBridgeWaist;
uniform float uTopBridgeFlare;
uniform float uTopBridgeSmooth;
uniform float uTopBridgeEarK;

uniform float uBezelActive;
uniform int uBezelEdge;
uniform float uBezelAnchor;
uniform float uBezelHalfSpan;
uniform float uBezelDepth;
uniform float uBezelEar;
uniform float uBezelRad;

uniform float uWaveAmp;
uniform float uWaveK;
uniform float uWavePhase;
uniform float uWaveSigma;

uniform float uBridgeK;

uniform float uSatActive;
uniform vec2 uSatPos;
uniform float uSatRad;
uniform float uSatBridgeK;

uniform float uRippleAlpha;
uniform float uRippleRadius;

uniform float uSheen;

// Inigo Quilez polynomial smooth minimum (compact-support capillary meniscus)
float smin(float a, float b, float k) {
  if (k <= 0.0001) return min(a, b);
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float sdRoundBox(vec2 p, vec2 b, float r) {
  // G2-continuous superellipse squircle corners (zero curvature jump at straight-edge tangents)
  float rr = clamp(r * 1.16, 0.0, min(b.x, b.y));
  vec2 q = abs(p) - b + vec2(rr);
  if (rr <= 0.001) {
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  }
  if (q.x > 0.0 && q.y > 0.0) {
    float n = 3.4;
    return pow(pow(q.x, n) + pow(q.y, n), 1.0 / n) - rr;
  }
  return max(q.x, q.y) - rr;
}

float sdTaperCapsule(vec2 p, vec2 a, vec2 b, float r1, float r2) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = dot(ba, ba);
  float h = denom > 0.0001 ? clamp(dot(pa, ba) / denom, 0.0, 1.0) : 0.0;
  return length(pa - ba * h) - mix(r1, r2, h);
}

float evalBodySDF(vec2 p) {
  if (uBodyActive < 0.5) return 1e5;
  vec2 rel = p - uBodyPos;
  vec2 boxRel = rel;
  if (abs(uBodyRot) > 0.0001) {
    float ca = cos(uBodyRot);
    float sa = sin(uBodyRot);
    boxRel = vec2(rel.x * ca + rel.y * sa, -rel.x * sa + rel.y * ca);
  }
  float d = sdRoundBox(boxRel, uBodyHalf, uBodyRad);

  float rEff = sqrt(max(1.0, uBodyHalf.x * uBodyHalf.y));
  float lenRel = length(rel);
  if (lenRel > 0.001 && (abs(uModeA2) > 0.0004 || abs(uModeA3) > 0.0004 || uCollapseFold > 0.001)) {
    vec2 dir = rel / lenRel;
    vec2 axis = vec2(cos(uBodyAngle), sin(uBodyAngle));
    float c = clamp(dot(dir, axis), -1.0, 1.0);
    float c2 = c * c;
    // Exact Rayleigh-Lamb Legendre polynomials P2 and P3
    float p2 = 0.5 * (3.0 * c2 - 1.0);
    float p3 = 0.5 * (5.0 * c2 * c - 3.0 * c);
    d -= rEff * (uModeA2 * p2 + uModeA3 * p3);

    // Subtle Young-Laplace rim-retraction tension folds during window-to-dot collapse
    if (uCollapseFold > 0.001) {
      float theta = atan(rel.y, rel.x);
      float fold =
        0.040 * cos(4.0 * theta + uCollapsePhase) +
        0.020 * sin(3.0 * theta - uCollapsePhase * 0.7) +
        0.014 * cos(2.0 * theta + 0.55);
      d -= rEff * uCollapseFold * fold;
    }
  }
  return d;
}

float evalBezelSDF(vec2 p) {
  if (uBezelActive < 0.5 || uBezelDepth <= 0.25 || uBezelHalfSpan <= 1.0) return 1e5;

  float tang;
  float norm;
  if (uBezelEdge == 1) {
    tang = p.y - uBezelAnchor;
    norm = p.x;
  } else if (uBezelEdge == 2) {
    tang = p.y - uBezelAnchor;
    norm = uResolution.x - p.x;
  } else {
    tang = p.x - uBezelAnchor;
    norm = p.y;
  }

  // Traveling damped capillary surface wave along the inner boundary of the bezel pill
  float wave = 0.0;
  if (uWaveAmp > 0.005) {
    float env = exp(-(tang * tang) / max(1.0, 2.0 * uWaveSigma * uWaveSigma));
    wave = uWaveAmp * cos(uWaveK * abs(tang) - uWavePhase) * env;
  }
  float effDepth = max(0.0, uBezelDepth + wave);
  if (effDepth <= 0.2) return 1e5;

  // Pill volume extending behind screen bezel so bezel-side corners stay flush
  float padBack = 28.0;
  float boxCenterN = 0.5 * (effDepth - padBack);
  float boxHalfN = 0.5 * (effDepth + padBack);
  float dPill = sdRoundBox(
    vec2(tang, norm - boxCenterN),
    vec2(uBezelHalfSpan, boxHalfN),
    min(uBezelRad, min(uBezelHalfSpan, effDepth * 0.49))
  );

  // Bounded outside-bezel cap for exact concave Dynamic Island ears without bleeding outside ear span
  float earScale = clamp(effDepth / 6.0, 0.0, 1.0);
  float earK = max(0.0, uBezelEar * 1.35 * earScale);
  float capHalf = uBezelHalfSpan + uBezelEar * 0.92 * earScale;
  float dCap = sdRoundBox(vec2(tang, norm + 20.55), vec2(capHalf, 20.0), 0.0);

  return smin(dPill, dCap, earK);
}

float evalSceneSDF(vec2 p) {
  float dBody = evalBodySDF(p);

  if (uNeckActive > 0.5 && (uNeckR1 > 0.1 || uNeckR2 > 0.1)) {
    float dNeck = sdTaperCapsule(p, uNeckA, uNeckB, uNeckR1, uNeckR2);
    dBody = smin(dBody, dNeck, uNeckBlendK);
  }

  if (uFrameActive > 0.5 && uFrameEarK > 0.05) {
    // Continuous 3-edge bezel wall (Top, Left, Right — never Bottom) for seamless 90° corner turns
    float dWall = min(p.y, min(p.x, uResolution.x - p.x));
    dBody = smin(dBody, dWall + 3.0, uFrameEarK);
  }

  if (uTopBridgeActive > 0.5 && uTopBridgeWaist > 0.05) {
    // Exact vertical catenoid capillary bridge between top bezel (y=0) and horizontal pulled pill
    float topY = -6.0;
    float botY = max(2.0, uBodyPos.y - uBodyHalf.y + 8.0);
    float midY = 0.5 * (topY + botY);
    float halfH = max(2.0, 0.5 * (botY - topY));
    float normY = clamp((p.y - midY) / max(1.0, halfH - 4.0), -1.0, 1.0);
    float halfW = uTopBridgeWaist + uTopBridgeFlare * normY * normY;
    float dx = abs(p.x - uTopBridgeX) - halfW;
    float dy = abs(p.y - midY) - halfH;
    float dCol = length(vec2(max(dx, 0.0), max(dy, 0.0))) + min(max(dx, dy), 0.0);
    dBody = smin(dBody, dCol, uTopBridgeSmooth);
    dBody = smin(dBody, p.y + 2.2, uTopBridgeEarK);
  }

  float dBezel = evalBezelSDF(p);
  float d = smin(dBody, dBezel, uBridgeK);

  if (uSatActive > 0.5 && uSatRad > 0.1) {
    float dSat = length(p - uSatPos) - uSatRad;
    d = smin(d, dSat, uSatBridgeK);
  }
  return d;
}

void main() {
  vec2 p = vUv * uResolution;

  float d = evalSceneSDF(p);
  vec2 grad = vec2(dFdx(d), dFdy(d));
  float gLen = length(grad);
  float aa = max(0.55, (abs(grad.x) + abs(grad.y)) * 0.72);
  float aBody = smoothstep(aa, -aa, d);

  // Exact MyIsland obsidian surface (#0a0a0a) + whisper-subtle liquid curvature rim while in motion
  vec3 obsidian = vec3(10.0 / 255.0);
  vec3 bodyCol = obsidian;
  if (aBody > 0.001 && uSheen > 0.005) {
    vec2 nrm = gLen > 1e-4 ? grad / gLen : vec2(0.0, -1.0);
    float rim = smoothstep(-4.2, -0.35, d) * smoothstep(0.4, -0.35, d);
    float spec = pow(max(0.0, dot(-nrm, normalize(vec2(-0.32, -0.95)))), 2.2);
    bodyCol += vec3(0.052) * uSheen * rim * (0.25 + 0.75 * spec);
  }

  // Whisper-subtle translucent capillary contact ripple ring at bezel impact point
  float aRipple = 0.0;
  if (uRippleAlpha > 0.002 && uBezelActive > 0.5) {
    vec2 center = (uBezelEdge == 1) ? vec2(0.0, uBezelAnchor)
                : (uBezelEdge == 2) ? vec2(uResolution.x, uBezelAnchor)
                : vec2(uBezelAnchor, 0.0);
    float rd = abs(length(p - center) - uRippleRadius);
    aRipple = uRippleAlpha * smoothstep(1.25, 0.0, rd) * (1.0 - aBody);
  }

  // Premultiplied Porter-Duff source-over compositing: obsidian body over faint contact ripple (shadowless)
  vec3 col = vec3(1.0) * aRipple;
  float a = aRipple;

  col = bodyCol * aBody + col * (1.0 - aBody);
  a = aBody + a * (1.0 - aBody);

  fragColor = vec4(col, a);
}
`;

interface UniformMap {
  uResolution: WebGLUniformLocation | null;
  uBodyActive: WebGLUniformLocation | null;
  uBodyPos: WebGLUniformLocation | null;
  uBodyHalf: WebGLUniformLocation | null;
  uBodyRad: WebGLUniformLocation | null;
  uBodyRot: WebGLUniformLocation | null;
  uBodyAngle: WebGLUniformLocation | null;
  uModeA2: WebGLUniformLocation | null;
  uModeA3: WebGLUniformLocation | null;
  uCollapseFold: WebGLUniformLocation | null;
  uCollapsePhase: WebGLUniformLocation | null;
  uNeckActive: WebGLUniformLocation | null;
  uNeckA: WebGLUniformLocation | null;
  uNeckB: WebGLUniformLocation | null;
  uNeckR1: WebGLUniformLocation | null;
  uNeckR2: WebGLUniformLocation | null;
  uNeckBlendK: WebGLUniformLocation | null;
  uFrameActive: WebGLUniformLocation | null;
  uFrameEarK: WebGLUniformLocation | null;
  uTopBridgeActive: WebGLUniformLocation | null;
  uTopBridgeX: WebGLUniformLocation | null;
  uTopBridgeWaist: WebGLUniformLocation | null;
  uTopBridgeFlare: WebGLUniformLocation | null;
  uTopBridgeSmooth: WebGLUniformLocation | null;
  uTopBridgeEarK: WebGLUniformLocation | null;
  uBezelActive: WebGLUniformLocation | null;
  uBezelEdge: WebGLUniformLocation | null;
  uBezelAnchor: WebGLUniformLocation | null;
  uBezelHalfSpan: WebGLUniformLocation | null;
  uBezelDepth: WebGLUniformLocation | null;
  uBezelEar: WebGLUniformLocation | null;
  uBezelRad: WebGLUniformLocation | null;
  uWaveAmp: WebGLUniformLocation | null;
  uWaveK: WebGLUniformLocation | null;
  uWavePhase: WebGLUniformLocation | null;
  uWaveSigma: WebGLUniformLocation | null;
  uBridgeK: WebGLUniformLocation | null;
  uSatActive: WebGLUniformLocation | null;
  uSatPos: WebGLUniformLocation | null;
  uSatRad: WebGLUniformLocation | null;
  uSatBridgeK: WebGLUniformLocation | null;
  uRippleAlpha: WebGLUniformLocation | null;
  uRippleRadius: WebGLUniformLocation | null;
  uSheen: WebGLUniformLocation | null;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to allocate WebGL shader");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || "unknown compile error";
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${info}`);
  }
  return shader;
}

export class LiquidRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject | null;
  private u: UniformMap;
  private canvas: HTMLCanvasElement;
  private lastPixelW = 0;
  private lastPixelH = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("WebGL2 context unavailable");
    }
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) throw new Error("Failed to allocate WebGL program");
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog) || "unknown link error";
      gl.deleteProgram(prog);
      throw new Error(`Program link error: ${info}`);
    }
    this.program = prog;
    this.vao = gl.createVertexArray();

    const loc = (name: string) => gl.getUniformLocation(prog, name);
    this.u = {
      uResolution: loc("uResolution"),
      uBodyActive: loc("uBodyActive"),
      uBodyPos: loc("uBodyPos"),
      uBodyHalf: loc("uBodyHalf"),
      uBodyRad: loc("uBodyRad"),
      uBodyRot: loc("uBodyRot"),
      uBodyAngle: loc("uBodyAngle"),
      uModeA2: loc("uModeA2"),
      uModeA3: loc("uModeA3"),
      uCollapseFold: loc("uCollapseFold"),
      uCollapsePhase: loc("uCollapsePhase"),
      uNeckActive: loc("uNeckActive"),
      uNeckA: loc("uNeckA"),
      uNeckB: loc("uNeckB"),
      uNeckR1: loc("uNeckR1"),
      uNeckR2: loc("uNeckR2"),
      uNeckBlendK: loc("uNeckBlendK"),
      uFrameActive: loc("uFrameActive"),
      uFrameEarK: loc("uFrameEarK"),
      uTopBridgeActive: loc("uTopBridgeActive"),
      uTopBridgeX: loc("uTopBridgeX"),
      uTopBridgeWaist: loc("uTopBridgeWaist"),
      uTopBridgeFlare: loc("uTopBridgeFlare"),
      uTopBridgeSmooth: loc("uTopBridgeSmooth"),
      uTopBridgeEarK: loc("uTopBridgeEarK"),
      uBezelActive: loc("uBezelActive"),
      uBezelEdge: loc("uBezelEdge"),
      uBezelAnchor: loc("uBezelAnchor"),
      uBezelHalfSpan: loc("uBezelHalfSpan"),
      uBezelDepth: loc("uBezelDepth"),
      uBezelEar: loc("uBezelEar"),
      uBezelRad: loc("uBezelRad"),
      uWaveAmp: loc("uWaveAmp"),
      uWaveK: loc("uWaveK"),
      uWavePhase: loc("uWavePhase"),
      uWaveSigma: loc("uWaveSigma"),
      uBridgeK: loc("uBridgeK"),
      uSatActive: loc("uSatActive"),
      uSatPos: loc("uSatPos"),
      uSatRad: loc("uSatRad"),
      uSatBridgeK: loc("uSatBridgeK"),
      uRippleAlpha: loc("uRippleAlpha"),
      uRippleRadius: loc("uRippleRadius"),
      uSheen: loc("uSheen"),
    };

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
  }

  public syncSize(logicalW: number, logicalH: number, dpr = window.devicePixelRatio || 1): void {
    const pw = Math.max(1, Math.round(logicalW * dpr));
    const ph = Math.max(1, Math.round(logicalH * dpr));
    if (pw !== this.lastPixelW || ph !== this.lastPixelH) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.lastPixelW = pw;
      this.lastPixelH = ph;
    }
    this.gl.viewport(0, 0, this.lastPixelW, this.lastPixelH);
  }

  public clear(): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.flush();
  }

  public render(scene: LiquidScene): void {
    const gl = this.gl;
    const u = this.u;
    this.syncSize(scene.width, scene.height);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniform2f(u.uResolution, scene.width, scene.height);

    gl.uniform1f(u.uBodyActive, scene.bodyActive);
    gl.uniform2f(u.uBodyPos, scene.bodyX, scene.bodyY);
    gl.uniform2f(u.uBodyHalf, scene.bodyHalfW, scene.bodyHalfH);
    gl.uniform1f(u.uBodyRad, scene.bodyRad);
    gl.uniform1f(u.uBodyRot, scene.bodyRot);
    gl.uniform1f(u.uBodyAngle, scene.bodyAngle);
    gl.uniform1f(u.uModeA2, scene.modeA2);
    gl.uniform1f(u.uModeA3, scene.modeA3);
    gl.uniform1f(u.uCollapseFold, scene.collapseFold);
    gl.uniform1f(u.uCollapsePhase, scene.collapsePhase);

    gl.uniform1f(u.uNeckActive, scene.neckActive);
    gl.uniform2f(u.uNeckA, scene.neckAx, scene.neckAy);
    gl.uniform2f(u.uNeckB, scene.neckBx, scene.neckBy);
    gl.uniform1f(u.uNeckR1, scene.neckR1);
    gl.uniform1f(u.uNeckR2, scene.neckR2);
    gl.uniform1f(u.uNeckBlendK, scene.neckBlendK);

    gl.uniform1f(u.uFrameActive, scene.frameActive);
    gl.uniform1f(u.uFrameEarK, scene.frameEarK);

    gl.uniform1f(u.uTopBridgeActive, scene.topBridgeActive);
    gl.uniform1f(u.uTopBridgeX, scene.topBridgeX);
    gl.uniform1f(u.uTopBridgeWaist, scene.topBridgeWaist);
    gl.uniform1f(u.uTopBridgeFlare, scene.topBridgeFlare);
    gl.uniform1f(u.uTopBridgeSmooth, scene.topBridgeSmooth);
    gl.uniform1f(u.uTopBridgeEarK, scene.topBridgeEarK);

    gl.uniform1f(u.uBezelActive, scene.bezelActive);
    gl.uniform1i(u.uBezelEdge, scene.bezelEdge);
    gl.uniform1f(u.uBezelAnchor, scene.bezelAnchor);
    gl.uniform1f(u.uBezelHalfSpan, scene.bezelHalfSpan);
    gl.uniform1f(u.uBezelDepth, scene.bezelDepth);
    gl.uniform1f(u.uBezelEar, scene.bezelEar);
    gl.uniform1f(u.uBezelRad, scene.bezelRad);

    gl.uniform1f(u.uWaveAmp, scene.waveAmp);
    gl.uniform1f(u.uWaveK, scene.waveK);
    gl.uniform1f(u.uWavePhase, scene.wavePhase);
    gl.uniform1f(u.uWaveSigma, scene.waveSigma);

    gl.uniform1f(u.uBridgeK, scene.bridgeK);

    gl.uniform1f(u.uSatActive, scene.satActive);
    gl.uniform2f(u.uSatPos, scene.satX, scene.satY);
    gl.uniform1f(u.uSatRad, scene.satRad);
    gl.uniform1f(u.uSatBridgeK, scene.satBridgeK);

    gl.uniform1f(u.uRippleAlpha, scene.rippleAlpha);
    gl.uniform1f(u.uRippleRadius, scene.rippleRadius);

    gl.uniform1f(u.uSheen, scene.sheen);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  public dispose(): void {
    const gl = this.gl;
    if (this.vao) gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
