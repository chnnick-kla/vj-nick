// Output-wide flash limiter (PLAN.md Phase 3, WCAG 2.3.1 bullet; Verification: "never more than
// 3 flashes (or 3 red flashes) in any 1 s window" on the final output).
//
// Closed loop, as in the renderer: each frame the source frame is low-passed against the previous
// output with the limiter's blend (out = mix(prevOut, src, blend)); the limiter measures the OUTPUT
// 1-2 frames late (async GPU readback). The output is then judged by an independent WCAG counter
// written here from the spec, not from the limiter's code:
// - general flash: a pair of opposing changes in relative luminance of >= 0.1 where the darker
//   state is < 0.8, over >= 25% of the frame (smaller areas don't count);
// - red flash: a pair of opposing transitions to/from saturated red (R/(R+G+B) >= 0.8 in sRGB),
//   change in (R-G-B)*320 > 20, over >= 25% of the frame;
// - fail if more than 3 flashes of either kind in any 1 s window.

import { describe, expect, it } from 'vitest';
import { FlashLimiter } from '../../src/visuals/flashLimiter.ts';

const W = 16, H = 9, N = W * H;
const FPS = 60;
type Frame = Float32Array; // linear RGB, 3 per pixel, 0..1

// ---------- independent WCAG 2.3.1 counter ----------
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const enc = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
function red(r: number, g: number, b: number) {
  const R = enc(r), G = enc(g), B = enc(b);
  const s = R + G + B;
  return s > 0 && R / s >= 0.8 ? Math.max(0, (R - G - B) * 320) : 0;
}

/**
 * Counts flashes in a frame sequence. For each measure (luminance / red), a transition is when >= 25%
 * of pixels moved the same way past the threshold relative to the state at the last transition.
 * Consecutive same-direction transitions merge (a ramp is not a flash). A flash = two opposing
 * transitions; worst window count = floor(alternating transitions in any 1 s window / 2).
 */
class WcagCounter {
  private ref: { lum: Float32Array; red: Float32Array } | null = null;
  readonly alt: Record<'lum' | 'red', { t: number; dir: number }[]> = { lum: [], red: [] };

  push(f: Frame, t: number) {
    const L = new Float32Array(N), R = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      L[i] = lum(f[3 * i], f[3 * i + 1], f[3 * i + 2]);
      R[i] = red(f[3 * i], f[3 * i + 1], f[3 * i + 2]);
    }
    if (!this.ref) {
      this.ref = { lum: L, red: R };
      return;
    }
    for (const kind of ['lum', 'red'] as const) {
      const ref = this.ref[kind], cur = kind === 'lum' ? L : R;
      let up = 0, down = 0;
      for (let i = 0; i < N; i++) {
        const a = ref[i], b = cur[i];
        if (kind === 'lum') {
          if (b - a >= 0.1 && Math.min(a, b) < 0.8) up++;
          else if (a - b >= 0.1 && Math.min(a, b) < 0.8) down++;
        } else {
          if (b - a > 20) up++;
          else if (a - b > 20) down++;
        }
      }
      let dir = 0;
      if (up >= 0.25 * N && up >= down) dir = 1;
      else if (down >= 0.25 * N) dir = -1;
      if (!dir) continue;
      this.ref[kind] = cur;
      const list = this.alt[kind];
      if (list.length && list[list.length - 1].dir === dir) continue; // same direction: not a new flash edge
      list.push({ t, dir });
    }
  }

  maxFlashesPerSecond(kind: 'lum' | 'red'): number {
    const ts = this.alt[kind].map((x) => x.t);
    let best = 0;
    for (let i = 0; i < ts.length; i++) {
      let n = 0;
      for (let j = i; j < ts.length && ts[j] < ts[i] + 1; j++) n++;
      best = Math.max(best, Math.floor(n / 2));
    }
    return best;
  }
}

// ---------- frame sources ----------
const solid = (r: number, g: number, b: number): Frame => {
  const f = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) f.set([r, g, b], 3 * i);
  return f;
};
/** Square wave between two colors at `hz` (full cycles per second). */
const square = (hz: number, a: Frame, b: Frame) => (t: number) => (Math.floor(t * hz * 2) % 2 === 0 ? a : b);
/** Flicker only in the first `area` fraction of pixels; the rest stays mid gray. */
function partial(hz: number, area: number) {
  const k = Math.round(area * N);
  const make = (v: number) => {
    const f = solid(0.2, 0.2, 0.2);
    for (let i = 0; i < k; i++) f.set([v, v, v], 3 * i);
    return f;
  };
  return square(hz, make(0), make(1));
}

interface LoopResult {
  counter: WcagCounter;
  minBlend: number;
  /** Max per-frame |output - source| (0 = output untouched). */
  maxDeviation: number;
  limiter: FlashLimiter;
}

/** Closed loop: limiter blend -> output low-pass -> readback `latency` frames late -> measure. */
function loop(source: (t: number) => Frame, seconds: number, latency: number): LoopResult {
  const limiter = new FlashLimiter();
  const counter = new WcagCounter();
  const dt = 1 / FPS;
  let prev: Frame | null = null;
  const queue: { t: number; bytes: Uint8Array }[] = [];
  let minBlend = 1, maxDeviation = 0;
  for (let i = 0; i < Math.round(seconds * FPS); i++) {
    const t = i * dt;
    // Deliver readbacks that have arrived (rendered `latency` frames ago).
    while (queue.length && queue[0].t <= t - latency * dt + 1e-9) {
      const q = queue.shift()!;
      limiter.measure(q.bytes, q.t);
    }
    const src = source(t);
    const blend = limiter.blend(t, dt);
    expect(blend).toBeGreaterThanOrEqual(0);
    expect(blend).toBeLessThanOrEqual(1);
    minBlend = Math.min(minBlend, blend);
    const out = new Float32Array(3 * N);
    for (let k = 0; k < out.length; k++) {
      out[k] = prev ? prev[k] + (src[k] - prev[k]) * blend : src[k];
      maxDeviation = Math.max(maxDeviation, Math.abs(out[k] - src[k]));
    }
    prev = out;
    counter.push(out, t);
    const bytes = new Uint8Array(4 * N);
    for (let p = 0; p < N; p++) {
      bytes[4 * p] = Math.round(out[3 * p] * 255);
      bytes[4 * p + 1] = Math.round(out[3 * p + 1] * 255);
      bytes[4 * p + 2] = Math.round(out[3 * p + 2] * 255);
      bytes[4 * p + 3] = 255;
    }
    queue.push({ t, bytes });
  }
  return { counter, minBlend, maxDeviation, limiter };
}

const BLACK = solid(0, 0, 0), WHITE = solid(1, 1, 1);
/** Saturated dark red: luminance change from black only ~0.03 (< 0.1), so only the red rule applies. */
const DARK_RED = solid(0.15, 0, 0);
const BRIGHT_RED = solid(1, 0, 0);

describe('FlashLimiter closed loop: output never exceeds 3 flashes / 3 red flashes per second', () => {
  const cases: [string, (t: number) => Frame][] = [
    ['full-screen black/white at 2 Hz', square(2, BLACK, WHITE)],
    ['full-screen black/white at 3 Hz', square(3, BLACK, WHITE)],
    ['full-screen black/white at 5 Hz', square(5, BLACK, WHITE)],
    ['full-screen black/white at 10 Hz', square(10, BLACK, WHITE)],
    ['full-screen black/white at 30 Hz (every frame)', square(30, BLACK, WHITE)],
    ['full-screen black/grey(0.3) at 8 Hz', square(8, BLACK, solid(0.3, 0.3, 0.3))],
    ['half-screen black/white at 10 Hz', partial(10, 0.5)],
    ['saturated red/black at 5 Hz', square(5, BLACK, BRIGHT_RED)],
    ['dark saturated red/black at 5 Hz (red-only flash)', square(5, BLACK, DARK_RED)],
    ['dark saturated red/black at 10 Hz (red-only flash)', square(10, BLACK, DARK_RED)],
    ['a 6-flash strobe burst at 8 Hz, then calm', (t) => (t >= 1 && t < 1.75 ? square(8, BLACK, WHITE)(t - 1) : BLACK)],
  ];
  for (const latency of [1, 2]) {
    for (const [name, src] of cases) {
      it(`${name}, readback ${latency} frame(s) late`, () => {
        const r = loop(src, 5, latency);
        expect(r.counter.maxFlashesPerSecond('lum'), `general flashes: ${r.counter.alt.lum.map((x) => x.t.toFixed(2))}`).toBeLessThanOrEqual(3);
        expect(r.counter.maxFlashesPerSecond('red'), `red flashes: ${r.counter.alt.red.map((x) => x.t.toFixed(2))}`).toBeLessThanOrEqual(3);
      });
    }
  }
});

describe('FlashLimiter damps when the limit would be hit', () => {
  for (const [name, src] of [
    ['black/white 5 Hz', square(5, BLACK, WHITE)],
    ['black/white 10 Hz', square(10, BLACK, WHITE)],
    ['dark red/black 5 Hz', square(5, BLACK, DARK_RED)],
  ] as const) {
    it(`${name}: blend drops below 1`, () => {
      const r = loop(src, 3, 2);
      expect(r.minBlend).toBeLessThan(1);
    });
  }

  it('deliberate cuts (blackout / whiteout toggles): 6 in a second damp at once and hold it; 5 or slow ones do not', () => {
    const fast = new FlashLimiter();
    for (let i = 0; i < 5; i++) fast.cut(i * 0.15);
    expect(fast.blend(0.7, 1 / 60)).toBe(1); // 5 cuts: still under 3 flashes
    fast.cut(0.75);
    expect(fast.blend(0.75, 1 / 60)).toBeLessThan(1); // the 6th: damped on its own frame, no readback needed
    expect(fast.blend(1.7, 1 / 60)).toBeLessThan(1); // held for the window
    expect(fast.stats().flashes).toBe(0); // cuts are not counted as flashes
    const slow = new FlashLimiter();
    for (let i = 0; i < 10; i++) slow.cut(i * 0.4); // 2.5 cuts a second
    expect(slow.blend(4, 1 / 60)).toBe(1);
  });

  it('canFlash() is true on a quiet output and false while a fast flicker is being damped', () => {
    const quiet = loop(() => BLACK, 1, 2);
    expect(quiet.limiter.canFlash()).toBe(true);
    const busy = loop(square(10, BLACK, WHITE), 2, 2);
    expect(busy.limiter.canFlash()).toBe(false);
  });

  it('stats(): reports flashes in the last second and damping in 0..1', () => {
    const r = loop(square(2, BLACK, WHITE), 3, 1);
    const s = r.limiter.stats();
    expect(s.flashes).toBeGreaterThanOrEqual(1);
    expect(s.flashes).toBeLessThanOrEqual(3);
    expect(s.redFlashes).toBe(0);
    expect(s.damping).toBeGreaterThanOrEqual(0);
    expect(s.damping).toBeLessThanOrEqual(1);
  });
});

describe('FlashLimiter leaves safe content alone (blend stays 1, output = source)', () => {
  const cases: [string, (t: number) => Frame][] = [
    ['full-screen black/white at 2 Hz (2 flashes/s)', square(2, BLACK, WHITE)],
    ['10%-area black/white flicker at 10 Hz', partial(10, 0.1)],
    ['20%-area black/white flicker at 10 Hz', partial(10, 0.2)],
    ['flicker between bright greys 0.85 and 1.0 at 10 Hz (darker state >= 0.8)', square(10, solid(0.85, 0.85, 0.85), WHITE)],
    ['small luminance flicker 0.40/0.45 at 10 Hz (< 10% change)', square(10, solid(0.4, 0.4, 0.4), solid(0.45, 0.45, 0.45))],
    ['slow black->white->black triangle ramp, 4 s period', (t) => {
      const p = (t % 4) / 4;
      const v = p < 0.5 ? 2 * p : 2 - 2 * p;
      return solid(v, v, v);
    }],
    ['1 Hz sine full swing', (t) => {
      const v = 0.5 + 0.5 * Math.sin(2 * Math.PI * t);
      return solid(v, v, v);
    }],
    ['static white', () => WHITE],
  ];
  for (const latency of [1, 2]) {
    for (const [name, src] of cases) {
      it(`${name}, readback ${latency} frame(s) late`, () => {
        const r = loop(src, 6, latency);
        expect(r.minBlend, 'blend').toBe(1);
        expect(r.maxDeviation, 'output deviates from source').toBeLessThan(1e-6);
      });
    }
  }
});
