import * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';
import { PALETTES, toneColors } from '../palettes.ts';
import type { VisualScene } from './types.ts';

/**
 * Neon polygon outlines: one full-screen quad, one draw call. The fragment shader draws up to
 * MAX_RINGS nested regular polygons (or a grid of small ones) as thick anti-aliased tubes with a
 * hot core and a short glow. All musical logic runs on the CPU and arrives as uniforms.
 *
 * Two separate intensities, so the Phase 3 director can crossfade them by tempo confidence:
 * - `beatAmount`: everything locked to the beat clock (scale punch with outward ripple, stepped
 *   rotation eased over the beat, beat flash, centre fill). Arrangement and colour changes follow
 *   the director's `variation` / `colorStep` cues (standalone: every 16 bars / every bar).
 * - `flowAmount`: everything driven by continuous levels (sub/bass size, energy brightness and
 *   drift rotation, mid breathing, high jitter/echo detail).
 */
export interface ShapesScene extends VisualScene {
  beatAmount: number;
  flowAmount: number;
}

const MAX_RINGS = 10;
const TAU = Math.PI * 2;

/** Arrangements. */
const MODE_CONCENTRIC = 0; // same polygon, twist wave
const MODE_COUNTER = 1; // alternating directions + half-sector offset (star lattice)
const MODE_MIXED = 2; // triangle/square/hexagon per ring
const MODE_GRID = 3; // grid of small nested polygons, ripple from centre
/**
 * The looks, one per variation (the manual VJ's keys 1-9; auto steps through them in order). Neighbours
 * differ in arrangement, so an auto step always reads as a change. (Mixed ignores the side count except
 * for the rotation step.)
 */
export const SHAPES_LOOKS: readonly { mode: number; sides: number }[] = [
  { mode: MODE_CONCENTRIC, sides: 6 },
  { mode: MODE_COUNTER, sides: 3 },
  { mode: MODE_MIXED, sides: 4 },
  { mode: MODE_GRID, sides: 6 },
  { mode: MODE_CONCENTRIC, sides: 3 },
  { mode: MODE_COUNTER, sides: 5 },
  { mode: MODE_GRID, sides: 3 },
  { mode: MODE_CONCENTRIC, sides: 4 },
  { mode: MODE_COUNTER, sides: 6 },
];
const MIXED_SIDES = [3, 4, 6];

/** Fallback when the director hasn't set a palette (sRGB); neighbours are the two tones of a bar. */
const DEFAULT_PALETTE = toneColors(PALETTES[0], 'drop');

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fragmentShader = /* glsl */ `
#define MAX_RINGS ${MAX_RINGS}
#define TAU 6.28318530718
#define PI 3.14159265359

varying vec2 vUv;

uniform float uAspect;
uniform float uTime;
uniform int   uMode;
uniform int   uCount;
uniform float uRadius[MAX_RINGS];  // circumradius
uniform float uRot[MAX_RINGS];
uniform float uSides[MAX_RINGS];
uniform float uPulse[MAX_RINGS];   // 0..1 per-ring beat punch (thickness)
uniform vec3  uColor[MAX_RINGS];   // already includes brightness
uniform float uThick;              // tube half-width, in screen-height units
uniform float uHigh;               // fine jitter amount
uniform float uEcho;               // thin echo line brightness
uniform float uFill;               // centre fill brightness
uniform vec2  uShake;
uniform float uGridRot;            // grid mode: global drift
uniform float uGridScale;          // grid mode: cell size
uniform float uBeatPhase;
uniform float uBeatAmt;

// Distance to the edges of a regular n-gon with circumradius r (exact along the edges,
// mitred at the corners, which reads as bold neon).
float sdPoly(float ang, float len, float n, float r, float rot) {
  float s = TAU / n;
  float a = mod(ang + rot + 0.5 * s, s) - 0.5 * s;
  return len * cos(a) - r * cos(PI / n);
}

// Neon tube for a signed distance d: returns (tube + glow) intensity.
vec2 tube(float d, float w) {
  float ad = abs(d);
  float aa = fwidth(d) + 1e-5;
  float core = 1.0 - smoothstep(w - aa, w + aa, ad);
  float hot = 1.0 - smoothstep(0.0, w * 0.55 + aa, ad);
  float glow = exp(-ad * 55.0) * 0.22;
  return vec2(core, hot) + vec2(glow, 0.0);
}

void main() {
  vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) + uShake;
  vec3 col = vec3(0.0);

  if (uMode == 3) {
    // Grid of small nested polygons; each cell punches later the farther it is from centre.
    float cr = cos(uGridRot), sr = sin(uGridRot);
    vec2 q = mat2(cr, -sr, sr, cr) * p / uGridScale;
    vec2 id = floor(q + 0.5);
    vec2 lp = (q - id) * uGridScale;
    float parity = mod(id.x + id.y, 2.0);
    float ph = fract(uBeatPhase - length(id) * 0.07 + 1.0);
    float pulse = exp(-ph * 7.0) * uBeatAmt;
    float ang = atan(lp.y, lp.x);
    float len = length(lp);
    float rot = parity > 0.5 ? -uRot[1] : uRot[0];
    vec3 c = parity > 0.5 ? uColor[1] : uColor[0];
    float scale = uGridScale * (0.27 + 0.1 * pulse);
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float r = scale * (1.0 - 0.36 * fk);
      float d = sdPoly(ang, len, uSides[0], r, rot * (1.0 + 0.5 * fk));
      d += uHigh * 0.004 * sin(ang * 36.0 + uTime * 25.0 + fk);
      vec2 t = tube(d, uThick * (1.0 - 0.2 * fk) * (1.0 + 0.6 * pulse));
      col += c * t.x + vec3(0.6) * t.y * (0.3 + 0.7 * pulse);
    }
    float din = sdPoly(ang, len, uSides[0], scale * 0.28, rot * 2.0);
    col += c * uFill * (1.0 - smoothstep(-0.002, 0.002, din)) * pulse;
    vec2 cq = abs(q - id);
    col *= 1.0 - smoothstep(0.4, 0.5, max(cq.x, cq.y)); // hide glow seams at cell edges
  } else {
    float ang = atan(p.y, p.x);
    float len = length(p);
    for (int i = 0; i < MAX_RINGS; i++) {
      if (i >= uCount) break;
      float fi = float(i);
      float d = sdPoly(ang, len, uSides[i], uRadius[i], uRot[i]);
      d += uHigh * 0.0035 * sin(ang * 48.0 + uTime * 30.0 + fi * 1.7);
      float w = uThick * (1.0 + 0.7 * uPulse[i]);
      vec2 t = tube(d, w);
      col += uColor[i] * t.x + vec3(0.6) * t.y * (0.25 + 0.75 * uPulse[i]);
      // high-frequency detail: a thin echo line just outside each tube
      vec2 e = tube(d - w * 2.6, w * 0.22);
      col += uColor[i] * e.x * uEcho;
      if (i == 0) col += uColor[0] * uFill * (1.0 - smoothstep(-0.002, 0.002, d));
    }
  }

  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
  #include <colorspace_fragment>
}
`;

function clamp01(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Ease-out with a small overshoot: snaps into the new angle, settles before the next beat. */
function easeOutBack(t: number) {
  const c = 1.6;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

export function createShapesScene(): ShapesScene {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const radius = new Float32Array(MAX_RINGS);
  const rot = new Float32Array(MAX_RINGS);
  const sides = new Float32Array(MAX_RINGS);
  const pulse = new Float32Array(MAX_RINGS);
  const color = new Float32Array(MAX_RINGS * 3);

  const uniforms = {
    uAspect: { value: 16 / 9 },
    uTime: { value: 0 },
    uMode: { value: 0 },
    uCount: { value: 8 },
    uRadius: { value: radius },
    uRot: { value: rot },
    uSides: { value: sides },
    uPulse: { value: pulse },
    uColor: { value: color },
    uThick: { value: 0.006 },
    uHigh: { value: 0 },
    uEcho: { value: 0 },
    uFill: { value: 0 },
    uShake: { value: new THREE.Vector2() },
    uGridRot: { value: 0 },
    uGridScale: { value: 0.3 },
    uBeatPhase: { value: 0 },
    uBeatAmt: { value: 0 },
  };

  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  // Persistent motion state (no allocations in update).
  let stepFrom = 0; // stepped rotation: easing from stepFrom to stepTo over the current step
  let stepTo = 0;
  let lastStepIdx = Number.NaN;
  let flowRot = 0; // continuous drift rotation
  let spinRot = 0; // the mix's Spin: one direction for every ring
  let smSub = 0; // smoothed levels
  let smBass = 0;
  let smMid = 0;
  let smHigh = 0;
  let smEnergy = 0;
  const colA = new THREE.Color();
  const colB = new THREE.Color();
  const tmp = new THREE.Color();
  const white = new THREE.Color(1, 1, 1);

  const self: ShapesScene = {
    name: 'shapes',
    scene,
    camera,
    beatAmount: 1,
    flowAmount: 1,

    update(state: Readonly<MusicState>, dt: number) {
      const t = state.time;
      const build = clamp01(state.buildProgress);
      const hasBeat = state.bpm > 0 && state.beatIndex >= 0;
      const beatAmount = hasBeat ? clamp01(self.beatAmount) : 0;
      const flowAmount = clamp01(self.flowAmount);
      const inhale = clamp01(self.inhale ?? 0);
      // Build: the snare roll's grid steps the rotation even though beatAmount is muted (no kick).
      const roll = hasBeat && (self.subdivision ?? 0) > 0 ? self.subdivision! : 0;
      const stepAmount = roll ? Math.max(beatAmount, 0.8) : beatAmount;

      // Smooth levels a little so flow motion doesn't flicker.
      const k = 1 - Math.exp(-dt * 18);
      const lv = state.levels;
      smSub += (lv.sub - smSub) * k;
      smBass += (lv.bass - smBass) * k;
      smMid += (lv.mid - smMid) * k;
      smHigh += (lv.high - smHigh) * (1 - Math.exp(-dt * 30));
      smEnergy += (state.energy - smEnergy) * k;

      // ---- beat / bar clock ------------------------------------------------------------
      // beatIndex is the last detected beat; extrapolate whole beats since then.
      let beatCount = 0;
      let phase = 0;
      if (hasBeat) {
        const period = 60 / state.bpm;
        beatCount = state.beatIndex + Math.floor(Math.max(0, t - state.lastBeatTime) / period);
        phase = state.beatPhase;
      }
      // Without a tempo, arrangements still change on a slow wall clock.
      const bar = hasBeat ? Math.floor(beatCount / 4) : Math.floor(t / 7.5);
      // Look changes come from the director's cues (drops and long phrases), not from our bar count:
      // a per-bar polygon change and 4-bar layout change made calm sections restless.
      const variation = self.variation ?? Math.floor(bar / 16);
      const look = Math.floor(variation);
      const { mode, sides: barSides } = SHAPES_LOOKS[((look % SHAPES_LOOKS.length) + SHAPES_LOOKS.length) % SHAPES_LOOKS.length];
      const colorIdx = self.colorStep ?? bar;

      // ---- stepped rotation (beatAmount) -----------------------------------------------
      // One step per beat; in a build, one per snare-roll hit (1, 2, 4, 8 per beat: the roll doubles
      // in stages toward the drop). Each step turns half a sector, flipping vertex-up <-> edge-up,
      // and eases in over the first ~half of the step. Smaller steps at 8 per beat so it reads as a spin-up.
      const subdiv = roll || 1;
      const stepSize = roll >= 8 ? 0.5 : 1;
      const stepPos = (beatCount + phase) * subdiv;
      const stepIdx = Math.floor(stepPos);
      const stepPhase = hasBeat ? stepPos - stepIdx : 1;
      if (hasBeat && stepIdx !== lastStepIdx) {
        stepFrom = stepTo;
        const jump = stepIdx - lastStepIdx;
        if (jump > 0 && jump < 16) stepTo += (Math.PI / barSides) * stepAmount * stepSize;
        lastStepIdx = stepIdx;
        if (stepTo > TAU * 60) {
          stepTo -= TAU * 60;
          stepFrom -= TAU * 60;
        }
      }

      // ---- continuous drift (flowAmount) -----------------------------------------------
      // (held still through the pre-drop break)
      flowRot = (flowRot + dt * (1 - inhale) * flowAmount * (0.08 + 0.45 * smEnergy) * (1 + 2 * build)) % (TAU * 60);
      spinRot = (spinRot + dt * TAU * (self.spin ?? 0)) % (TAU * 60);

      // ---- colours: two tones per bar, toward white with the build -----------------------
      const pal = self.palette?.length ? self.palette : DEFAULT_PALETTE;
      const pi = ((colorIdx % pal.length) + pal.length) % pal.length;
      const a = pal[pi], b = pal[(pi + 1) % pal.length];
      colA.setRGB(a[0], a[1], a[2], THREE.SRGBColorSpace).lerp(white, build * 0.75);
      colB.setRGB(b[0], b[1], b[2], THREE.SRGBColorSpace).lerp(white, build * 0.75);

      // ---- per-ring parameters -----------------------------------------------------------
      const count = Math.min(MAX_RINGS, 7 + Math.round(build * 3));
      const gap = 0.072 * (1 - 0.4 * build);
      // The inhale pulls every ring toward the centre, so the drop can burst back out.
      const zoom = (1 + flowAmount * (0.1 * smSub + 0.06 * smBass)) * (1 - 0.45 * inhale);
      for (let i = 0; i < MAX_RINGS; i++) {
        const even = (i & 1) === 0;
        // Outward ripple: ring i punches ~i*25 ms later.
        const ph = (phase - i * 0.03 + 1) % 1;
        const p = hasBeat ? Math.exp(-ph * 7) * beatAmount : 0;
        pulse[i] = p;

        let n = barSides;
        let dir = 1;
        let offset = 0;
        let lag = i * 0.045; // twist wave: outer rings follow the inner ones
        if (mode === MODE_COUNTER) {
          dir = even ? 1 : -1;
          offset = even ? 0 : Math.PI / n;
          lag = 0;
        } else if (mode === MODE_MIXED) {
          n = MIXED_SIDES[(i + look) % 3];
          dir = even ? 1 : -1;
          lag = i * 0.02;
        } else if (mode === MODE_GRID) {
          lag = i * 0.12;
        }
        sides[i] = n;

        const e = easeOutBack(clamp01((stepPhase - lag) / 0.45));
        const stepped = stepFrom + (stepTo - stepFrom) * e;
        rot[i] = dir * stepped + offset + (even ? 1 : -1) * flowRot * (1 + 0.12 * i) + spinRot;

        const breathe = flowAmount * 0.012 * smMid * Math.sin(t * 1.7 + i * 0.9);
        radius[i] = (0.06 + i * gap) * zoom * (1 + 0.13 * p) + breathe;

        const bright = Math.min(1.15, 0.4 + 0.3 * p + flowAmount * 0.35 * smEnergy + 0.2 * build);
        tmp.copy(even ? colA : colB).multiplyScalar(bright);
        color[i * 3] = tmp.r;
        color[i * 3 + 1] = tmp.g;
        color[i * 3 + 2] = tmp.b;
      }

      // ---- globals -------------------------------------------------------------------
      const u = uniforms;
      u.uTime.value = t;
      u.uMode.value = mode;
      u.uCount.value = count;
      u.uThick.value = 0.0055 * (1 + flowAmount * 0.35 * smBass) * (1 - 0.25 * build);
      u.uHigh.value = flowAmount * smHigh * smHigh;
      u.uEcho.value = flowAmount * (0.15 + 0.85 * smHigh) * 0.9;
      u.uFill.value = beatAmount * 0.25; // centre fill flash: kept soft, it reads as a strobe
      u.uBeatPhase.value = phase;
      u.uBeatAmt.value = beatAmount;
      u.uGridRot.value = flowRot * 0.25 + spinRot;
      u.uGridScale.value = 0.32 * (1 - 0.3 * build) * zoom;
      // Build shake: jittery offset that grows with the build, kicked harder on each beat.
      const shake = build * build * (0.012 + 0.012 * pulse[0]) * (1 - inhale);
      u.uShake.value.set(
        shake * (Math.sin(t * 61.3) + 0.5 * Math.sin(t * 97.1 + 1.3)),
        shake * (Math.sin(t * 53.7 + 2.1) + 0.5 * Math.sin(t * 89.9 + 0.4)),
      );
    },

    resize(width: number, height: number) {
      uniforms.uAspect.value = width / Math.max(1, height);
    },

    dispose() {
      scene.remove(quad);
      geometry.dispose();
      material.dispose();
    },
  };
  return self;
}
