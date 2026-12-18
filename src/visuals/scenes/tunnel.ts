import * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';
import { PALETTES, toneColors } from '../palettes.ts';
import type { VisualScene } from './types.ts';

/**
 * Shader tunnel: one full-screen quad, one draw call, no loops in the fragment shader.
 *
 * Two separate intensities, so the Phase 3 director can crossfade them by tempo confidence:
 * - `beatAmount`: everything locked to the beat clock (speed surge, ring flash, shock wave).
 * - `flowAmount`: everything driven by continuous energy/bands (cruise speed, sway, spin, glow).
 */
export interface TunnelScene extends VisualScene {
  beatAmount: number;
  flowAmount: number;
}

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fragmentShader = /* glsl */ `
varying vec2 vUv;

uniform float uAspect;
uniform float uTime;
uniform float uTravel;    // integrated depth travelled (wrapped)
uniform float uRot;       // integrated spin, in turns
uniform vec3  uColA;      // palette colour of this bar (sRGB), glides on bar lines
uniform vec3  uColB;      // its neighbour
uniform vec2  uOffset;    // tunnel centre: sway + build shake

uniform float uBeatAmt;   // beat-synced intensity (0 = ignore the beat clock)
uniform float uBeat;      // beatPulse * beatAmt
uniform float uBeatPhase;
uniform float uFlowAmt;   // energy-driven intensity
uniform float uBass;      // smoothed levels * flowAmt
uniform float uHigh;
uniform float uBuild;     // 0..1 buildup
uniform float uSpeed;     // depth units per second (rings passing each pixel per second)
// The look (TUNNEL_LOOKS):
uniform float uSides;     // cross-section: 0 = round, else an N-sided polygon
uniform float uSegments;  // spokes around
uniform float uTwist;     // turns of twist per depth unit
uniform float uRingAmt;   // ring lines
uniform float uSpokeAmt;  // spoke lines
uniform float uPanelAmt;  // checker panels
uniform float uStreak;    // warp-speed streaks along the spokes
uniform float uFold;      // kaleidoscope: mirror the angle into this many wedges (0 = off)

const float TAU = 6.2831853;

// Every pixel sees the depth patterns go by at (pattern frequency in z) * speed. Above ~3 per second that
// is a full-screen flicker (WCAG 2.3.1), so fade each pattern toward its average between 3 and 6 Hz:
// the eye reads it as motion blur, and the flash limiter's budget is left for the drop.
float steady(float perZ) {
  return 1.0 - smoothstep(3.0, 6.0, perZ * uSpeed);
}

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// 1 on an integer line of x, anti-aliased with fw; plus a soft glow.
float lineAt(float x, float fw, float width, float glowK, out float glow) {
  float d = abs(fract(x + 0.5) - 0.5);
  glow = exp(-d * glowK);
  return smoothstep(width + fw, width, d);
}

void main() {
  vec2 uv = (vUv - 0.5) * vec2(uAspect, 1.0) - uOffset;
  float a = atan(uv.y, uv.x) / TAU;         // -0.5..0.5
  // Kaleidoscope: mirror the angle into uFold wedges.
  if (uFold > 0.5) a = abs(fract(a * uFold + 0.5) - 0.5) / uFold;
  float r = max(length(uv), 1e-3);
  // Polygon cross-section: r * cos(angle to the nearest edge normal) is constant along each edge.
  if (uSides > 2.5) {
    float w = TAU / uSides;
    float th = a * TAU + uRot * TAU;
    r = max(r * cos(mod(th, w) - 0.5 * w), 1e-3);
  }
  float SEGMENTS = uSegments;

  float z = 0.32 / r + uTravel;             // depth along the tunnel
  float ang = a + uRot + z * uTwist;        // twist with depth

  float ringId = floor(z);
  float s = ang * SEGMENTS;
  float segId = floor(s);

  // Fade detail where depth gets too dense for the pixel grid (kills centre moire).
  float fwz = fwidth(z);
  float detail = clamp(1.4 - fwz * 3.0, 0.0, 1.0);
  // atan seam: fwidth spikes where the angle wraps; take the smaller of two offset copies.
  float fws = min(fwidth(s), fwidth(fract(ang + 0.5) * SEGMENTS));

  // --- rings (palette colour A) ---
  // Measured in screen units (depth distance / dz/dr) so near rings stay crisp lines, not fat bands.
  float zPerScreen = 0.32 / (r * r);
  float dRing = abs(fract(z + 0.5) - 0.5) / zPerScreen;
  float fwr = fwz / zPerScreen;
  float ringW = (0.002 + 0.006 * r) * (1.0 + 2.5 * uBeat);
  float ring = smoothstep(ringW + fwr, ringW, dRing);
  float ringGlow = exp(-dRing * (55.0 - 30.0 * uBeat) / (0.3 + r));

  // --- spokes (palette colour B) ---
  float segGlow;
  float seg = lineAt(s, fws, 0.022, 12.0, segGlow);

  // --- highs: fine sub-rings + sparkling panels ---
  float fineGlow;
  float fine = lineAt(z * 4.0, fwz * 4.0, 0.04, 30.0, fineGlow) * uHigh * clamp(1.2 - fwz * 12.0, 0.0, 1.0) * steady(4.0);
  // Twinkling panels: each panel's own smooth 0.7-1.9 Hz twinkle (an 18 Hz random sparkle on the big
  // outer panels was a flicker hazard, and it peaked in builds where risers push the highs up).
  float h = hash(vec2(ringId, segId));
  float tw = 0.5 + 0.5 * sin(TAU * (uTime * (0.7 + 1.2 * h) + h * 7.0));
  float spark = smoothstep(1.0 - 0.3 * uHigh, 1.0, tw * step(0.6, h)) * uHigh * uPanelAmt * uPanelAmt;

  // --- warp streaks: dashes racing out along random spokes (a dash per 2 depth units; steady() guards it) ---
  float hs = hash(vec2(segId, 3.7));
  float dash = smoothstep(0.55, 1.0, fract(z * 0.5 + hs * 7.0)) * step(0.3, hs);
  float streak = dash * seg * uStreak * mix(0.5, 1.0, steady(0.5));

  // --- colour ---
  vec3 cRing = mix(uColA, uColB, 0.15 + 0.15 * sin(ringId * 1.7));
  vec3 cSeg = uColB;
  vec3 cPanel = mix(uColA, uColB, 0.35 * mod(ringId + segId, 2.0));

  // Checker panels: dim saturated fill, lit harder by bass.
  float checker = mix(0.5, mod(ringId + segId, 2.0), steady(0.5));
  float panel = checker * (0.025 + 0.11 * uBass) * uPanelAmt;
  ring *= uRingAmt;
  ringGlow *= uRingAmt;
  float segBase = seg * uSpokeAmt;
  segGlow *= max(uSpokeAmt, 0.6 * uStreak);

  vec3 col = vec3(0.0);
  col += cPanel * panel;
  // Ring glow is wide enough to flicker the whole screen at speed; the crisp line itself is thin.
  float ringSteady = steady(1.0);
  col += cRing * (ring * (1.1 + 0.6 * uBeat) * mix(0.5, 1.0, ringSteady) + ringGlow * (0.18 + 0.35 * uBeat + 0.25 * uBass) * mix(0.35, 1.0, ringSteady));
  col += cSeg * (segBase * 0.9 + segGlow * 0.18 * (1.0 - 0.7 * uStreak));
  col += mix(cSeg, vec3(1.0), 0.4) * streak * 2.0 + cSeg * dash * segGlow * 0.5 * uStreak;
  col += mix(cRing, vec3(1.0), 0.5) * fine * 0.6;
  col += mix(cPanel, vec3(1.0), 0.6) * spark * 0.9;
  col *= detail;

  // Beat shock wave: a bright band racing out from the vanishing point each beat.
  float wavePos = mix(0.02, 1.4, sqrt(uBeatPhase));
  float wave = exp(-abs(r - wavePos) * 18.0) * (1.0 - uBeatPhase) * uBeatAmt;
  col += mix(cRing, vec3(1.0), 0.35) * wave * 0.9;

  // Depth: black far end, plus a small core glow that breathes with bass.
  col *= smoothstep(0.015, 0.35, r);
  col += cSeg * exp(-r * 22.0) * (0.15 + 0.8 * uBass) * uFlowAmt;

  // Build: wash toward white.
  // Desaturate to the peak channel (not luminance) so it goes white, never grey.
  float peak = max(col.r, max(col.g, col.b));
  // Only bright lines whiten; dim fills stay coloured (or go dark) instead of turning grey.
  col *= mix(1.0 - 0.6 * uBuild, 1.0 + 0.5 * uBuild, smoothstep(0.25, 0.8, peak));
  col = mix(col, vec3(max(col.r, max(col.g, col.b))), uBuild * 0.85 * smoothstep(0.3, 0.9, peak));

  // The shader works in display (sRGB) values; the render target is linear.
  gl_FragColor = vec4(srgbToLinear(min(col, vec3(1.0))), 1.0);
}
`;

const TRAVEL_WRAP = 256; // even, so ring parity/checker survives the wrap

export interface TunnelLook {
  name: string;
  sides: number;
  segments: number;
  twist: number;
  rings: number;
  spokes: number;
  panels: number;
  streak: number;
  fold: number;
}
const LOOK = { sides: 0, segments: 12, twist: 0.035, rings: 1, spokes: 1, panels: 1, streak: 0, fold: 0 };
/** The looks, one per variation (manual keys 1-9; auto steps through them on the director's cue). */
export const TUNNEL_LOOKS: readonly TunnelLook[] = [
  { ...LOOK, name: 'classic' },
  { ...LOOK, name: 'square', sides: 4, segments: 8, twist: 0 },
  { ...LOOK, name: 'hex', sides: 6, segments: 6, twist: 0.02 },
  { ...LOOK, name: 'spiral', segments: 6, twist: 0.25 },
  { ...LOOK, name: 'rings', spokes: 0, panels: 0.5, rings: 2.2 },
  { ...LOOK, name: 'triangle', sides: 3, segments: 6, twist: 0.06 },
  { ...LOOK, name: 'wire', segments: 24, panels: 0 },
  { ...LOOK, name: 'warp', segments: 40, twist: 0, rings: 0.12, spokes: 0, panels: 0, streak: 1 },
  { ...LOOK, name: 'kaleido', fold: 6, twist: 0.1 },
];
/** Fallback when the director hasn't set a palette (sRGB). */
const DEFAULT_PALETTE = toneColors(PALETTES[0], 'drop');

export function createTunnelScene(): TunnelScene {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    uAspect: { value: 16 / 9 },
    uTime: { value: 0 },
    uTravel: { value: 0 },
    uRot: { value: 0 },
    uColA: { value: new THREE.Vector3(1, 0.1, 0.66) },
    uColB: { value: new THREE.Vector3(0, 0.9, 1) },
    uOffset: { value: new THREE.Vector2() },
    uBeatAmt: { value: 1 },
    uBeat: { value: 0 },
    uBeatPhase: { value: 0 },
    uFlowAmt: { value: 1 },
    uBass: { value: 0 },
    uHigh: { value: 0 },
    uBuild: { value: 0 },
    uSpeed: { value: 0 },
    uSides: { value: 0 },
    uSegments: { value: 12 },
    uTwist: { value: 0.035 },
    uRingAmt: { value: 1 },
    uSpokeAmt: { value: 1 },
    uPanelAmt: { value: 1 },
    uStreak: { value: 0 },
    uFold: { value: 0 },
  };

  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  // Integrated / smoothed state (no allocations per frame).
  let clock = 0;
  let travel = 0;
  let rot = 0;
  let bar = 0;
  let barClock = 0;
  let prevBarPhase = 0;
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  let energy = 0;
  let speedHold = 0;
  let bass = 0;
  let mid = 0;
  let high = 0;

  const self: TunnelScene = {
    name: 'tunnel',
    scene,
    camera,
    beatAmount: 1,
    flowAmount: 1,

    update(state: Readonly<MusicState>, dt: number) {
      clock += dt;
      const beatAmt = state.bpm > 0 ? clamp01(self.beatAmount) : 0;
      const flowAmt = clamp01(self.flowAmount);
      const build = clamp01(state.buildProgress);
      const inhale = clamp01(self.inhale ?? 0);
      const roll = state.bpm > 0 ? (self.subdivision ?? 0) : 0;

      // Smooth the auto-gained levels so speed doesn't jitter frame to frame.
      const kSlow = 1 - Math.exp(-dt * 6);
      const kFast = 1 - Math.exp(-dt * 18);
      energy += (state.energy - energy) * kSlow;
      bass += (state.levels.bass - bass) * kFast;
      mid += (state.levels.mid - mid) * kSlow;
      high += (state.levels.high - high) * kFast;

      // Speed: base + energy-driven cruise + beat surge, all scaled up by the build.
      const flowSpeed = 2.2 * energy + 1.4 * bass;
      const beatSurge = 3.0 * state.beatPulse;
      // Build: a speed surge on every snare-roll step (motion only: a brightness pulse at 8 per beat would
      // be an ~18 Hz flicker), smaller as the roll doubles. At 32nds the roll is a continuous rush: no
      // surges, just the build's acceleration (surges there cost flash budget the drop needs).
      const rollPhase = roll ? (state.beatPhase * roll) % 1 : 1;
      const rollSurge = roll && roll < 8 ? (1.6 / Math.sqrt(roll)) * Math.exp(-rollPhase * 5) : 0;
      // The inhale (pre-drop break): the tunnel coasts almost to a stop.
      const speed = (0.3 + flowSpeed * flowAmt + beatSurge * beatAmt + rollSurge) * (1 + 2.5 * build) * (1 - 0.9 * inhale);
      travel = (travel + speed * dt) % TRAVEL_WRAP;
      // Peak-hold (instant attack, ~0.6 s release): pattern contrast must not pump with the surges.
      speedHold = speed > speedHold ? speed : speedHold + (speed - speedHold) * (1 - Math.exp(-dt / 0.6));
      uniforms.uSpeed.value = speedHold;
      rot = (rot + dt * (0.01 + 0.06 * mid * flowAmt) * (1 + build) * (1 - inhale) + dt * (self.spin ?? 0)) % 1;

      // Colour: step to the next palette colour on the director's colour cue and glide to it. Standalone
      // (no director), fall back to each new bar (every 7.5 s with no clock).
      barClock += dt;
      if ((state.bpm > 0 && state.barPhase < prevBarPhase - 0.5) || (state.bpm <= 0 && barClock > 7.5)) {
        bar = (bar + 1) % 1024;
        barClock = 0;
      }
      prevBarPhase = state.barPhase;
      const step = self.colorStep ?? bar;
      const pal = self.palette?.length ? self.palette : DEFAULT_PALETTE;
      const a = pal[step % pal.length], b = pal[(step + 1) % pal.length];
      const kCol = 1 - Math.exp(-dt * 5);
      uniforms.uColA.value.lerp(tmpA.set(a[0], a[1], a[2]), kCol);
      uniforms.uColB.value.lerp(tmpB.set(b[0], b[1], b[2]), kCol);

      // Centre: slow energy-driven sway + buildup shake.
      const shake = 0.018 * build * build * (1 - inhale);
      uniforms.uOffset.value.set(
        0.07 * flowAmt * Math.sin(clock * 0.31) + shake * (Math.sin(clock * 47.3) + Math.sin(clock * 31.1)),
        0.045 * flowAmt * Math.sin(clock * 0.23 + 1.3) + shake * (Math.sin(clock * 41.7) + Math.sin(clock * 27.9)),
      );

      uniforms.uTime.value = clock % 1000;
      uniforms.uTravel.value = travel;
      uniforms.uRot.value = rot;
      uniforms.uBeatAmt.value = beatAmt;
      uniforms.uBeat.value = state.beatPulse * beatAmt;
      uniforms.uBeatPhase.value = state.beatPhase;
      uniforms.uFlowAmt.value = flowAmt;
      uniforms.uBass.value = bass * flowAmt;
      uniforms.uHigh.value = clamp01(high) * flowAmt;
      uniforms.uBuild.value = build;

      const n = TUNNEL_LOOKS.length;
      const look = TUNNEL_LOOKS[((Math.floor(self.variation ?? 0) % n) + n) % n];
      uniforms.uSides.value = look.sides;
      uniforms.uSegments.value = look.segments;
      uniforms.uTwist.value = look.twist;
      uniforms.uRingAmt.value = look.rings;
      uniforms.uSpokeAmt.value = look.spokes;
      uniforms.uPanelAmt.value = look.panels;
      uniforms.uStreak.value = look.streak;
      uniforms.uFold.value = look.fold;
    },

    resize(width: number, height: number) {
      uniforms.uAspect.value = width / Math.max(1, height);
    },

    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
  return self;
}

function clamp01(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
