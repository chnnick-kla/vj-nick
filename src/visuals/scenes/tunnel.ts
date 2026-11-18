import * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';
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
uniform float uHue;       // base hue, steps per bar
uniform vec2  uOffset;    // tunnel centre: sway + build shake

uniform float uBeatAmt;   // beat-synced intensity (0 = ignore the beat clock)
uniform float uBeat;      // beatPulse * beatAmt
uniform float uBeatPhase;
uniform float uFlowAmt;   // energy-driven intensity
uniform float uBass;      // smoothed levels * flowAmt
uniform float uHigh;
uniform float uBuild;     // 0..1 buildup

const float TAU = 6.2831853;
const float SEGMENTS = 12.0;

vec3 hue2rgb(float h) {
  return clamp(abs(fract(h + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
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
  float r = max(length(uv), 1e-3);
  float a = atan(uv.y, uv.x) / TAU;         // -0.5..0.5

  float z = 0.32 / r + uTravel;             // depth along the tunnel
  float ang = a + uRot + z * 0.035;         // twist with depth

  float ringId = floor(z);
  float s = ang * SEGMENTS;
  float segId = floor(s);

  // Fade detail where depth gets too dense for the pixel grid (kills centre moire).
  float fwz = fwidth(z);
  float detail = clamp(1.4 - fwz * 3.0, 0.0, 1.0);
  // atan seam: fwidth spikes where the angle wraps; take the smaller of two offset copies.
  float fws = min(fwidth(s), fwidth(fract(ang + 0.5) * SEGMENTS));

  // --- rings (primary hue) ---
  // Measured in screen units (depth distance / dz/dr) so near rings stay crisp lines, not fat bands.
  float zPerScreen = 0.32 / (r * r);
  float dRing = abs(fract(z + 0.5) - 0.5) / zPerScreen;
  float fwr = fwz / zPerScreen;
  float ringW = (0.002 + 0.006 * r) * (1.0 + 2.5 * uBeat);
  float ring = smoothstep(ringW + fwr, ringW, dRing);
  float ringGlow = exp(-dRing * (55.0 - 30.0 * uBeat) / (0.3 + r));

  // --- spokes (complementary hue) ---
  float segGlow;
  float seg = lineAt(s, fws, 0.022, 12.0, segGlow);

  // --- highs: fine sub-rings + sparkling panels ---
  float fineGlow;
  float fine = lineAt(z * 4.0, fwz * 4.0, 0.04, 30.0, fineGlow) * uHigh * clamp(1.2 - fwz * 12.0, 0.0, 1.0);
  float spark = hash(vec2(ringId, segId) + floor(uTime * 18.0));
  spark = step(1.0 - 0.22 * uHigh, spark) * uHigh;

  // --- colour ---
  float h1 = uHue + 0.04 * sin(ringId * 1.7);
  vec3 cRing = hue2rgb(h1);
  vec3 cSeg = hue2rgb(h1 + 0.5);
  vec3 cPanel = hue2rgb(h1 + 0.12 * mod(ringId + segId, 2.0));

  // Checker panels: dim saturated fill, lit harder by bass.
  float checker = mod(ringId + segId, 2.0);
  float panel = checker * (0.025 + 0.11 * uBass);

  vec3 col = vec3(0.0);
  col += cPanel * panel;
  col += cRing * (ring * (1.1 + 0.6 * uBeat) + ringGlow * (0.18 + 0.35 * uBeat + 0.25 * uBass));
  col += cSeg * (seg * 0.9 + segGlow * 0.18);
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

  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
}
`;

const TRAVEL_WRAP = 256; // even, so ring parity/checker survives the wrap
const HUE_STEP_PER_BAR = 0.17;

export function createTunnelScene(): TunnelScene {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    uAspect: { value: 16 / 9 },
    uTime: { value: 0 },
    uTravel: { value: 0 },
    uRot: { value: 0 },
    uHue: { value: 0.83 },
    uOffset: { value: new THREE.Vector2() },
    uBeatAmt: { value: 1 },
    uBeat: { value: 0 },
    uBeatPhase: { value: 0 },
    uFlowAmt: { value: 1 },
    uBass: { value: 0 },
    uHigh: { value: 0 },
    uBuild: { value: 0 },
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
  let hue = 0.83;
  let hueTarget = 0.83;
  let prevBarPhase = 0;
  let energy = 0;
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
      const speed = (0.3 + flowSpeed * flowAmt + beatSurge * beatAmt) * (1 + 2.5 * build);
      travel = (travel + speed * dt) % TRAVEL_WRAP;
      rot = (rot + dt * (0.01 + 0.06 * mid * flowAmt) * (1 + build)) % 1;

      // Colour: step the hue on each new bar, glide to it; slow drift if there's no clock.
      if (state.bpm > 0 && state.barPhase < prevBarPhase - 0.5) hueTarget += HUE_STEP_PER_BAR;
      prevBarPhase = state.barPhase;
      hueTarget += dt * 0.006;
      hue += (hueTarget - hue) * (1 - Math.exp(-dt * 5));
      if (hue > 64) {
        hue -= 64;
        hueTarget -= 64;
      }

      // Centre: slow energy-driven sway + buildup shake.
      const shake = 0.018 * build * build;
      uniforms.uOffset.value.set(
        0.07 * flowAmt * Math.sin(clock * 0.31) + shake * (Math.sin(clock * 47.3) + Math.sin(clock * 31.1)),
        0.045 * flowAmt * Math.sin(clock * 0.23 + 1.3) + shake * (Math.sin(clock * 41.7) + Math.sin(clock * 27.9)),
      );

      uniforms.uTime.value = clock % 1000;
      uniforms.uTravel.value = travel;
      uniforms.uRot.value = rot;
      uniforms.uHue.value = hue + 0.04 * state.barPhase;
      uniforms.uBeatAmt.value = beatAmt;
      uniforms.uBeat.value = state.beatPulse * beatAmt;
      uniforms.uBeatPhase.value = state.beatPhase;
      uniforms.uFlowAmt.value = flowAmt;
      uniforms.uBass.value = bass * flowAmt;
      uniforms.uHigh.value = clamp01(high) * flowAmt;
      uniforms.uBuild.value = build;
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
