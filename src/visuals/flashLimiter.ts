// Output-wide photosensitive flash limiter (WCAG 2.3.1, general flash and red flash thresholds).
// https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html
//
// Pure: it takes downsampled copies of the final output frame (linear RGB, 0..1) and says how hard
// the renderer must damp the next frames. The renderer does the GPU side (see post.ts).
//
// - A transition: at least AREA_MIN of the pixels changed by >= LUM_DELTA relative luminance since
//   the frame of the last transition, with the darker state below DARK_MAX (general flash), or by
//   more than RED_DELTA in WCAG's red value (R-G-B)*320 on saturated red pixels (red flash).
// - A flash is a pair of opposing transitions. More than 3 flashes in any 1 s window fails.
// - On a projector the whole output is the field of view, so AREA_MIN is 25% of the frame.

export const LUM_DELTA = 0.1;
export const DARK_MAX = 0.8;
export const RED_DELTA = 20;
export const RED_SATURATION = 0.8;
export const AREA_MIN = 0.25;
export const MAX_FLASHES = 3;
const WINDOW_SECONDS = 1;
/**
 * Damping comes in tiers, by the alternating transitions already in the last second (6 = 3 flashes;
 * the GPU readback arrives a couple of frames late, so each tier starts early):
 * - SOFTEN_AT: beat pulses in scenes are scaled down (`pulseScale`), deliberate flashes are refused.
 * - DAMP_AT: the whole output is low-passed against the previous frame (`blend`), the hard backstop.
 */
const SOFTEN_AT = 3;
const DAMP_AT = 6;
/** Let a deliberate flash (strobe, drop hit; 2 transitions) through only at or below this many. */
const FLASH_HEADROOM_AT = 2;
/** Time constant of the output low-pass (s): a full-screen 5 Hz black/white flicker comes out at ~6%, under the 10% threshold. */
const DAMP_TAU = 0.8;
const RELEASE_SECONDS = 0.6;
/** Readback delay to plan for (s): transitions expected in this time count toward the load early. */
const LATENCY_SECONDS = 0.06;
/** Beat pulses while softened, and how fast they come back (s). */
const SOFT_PULSE = 0.3;
const PULSE_RECOVER_SECONDS = 1;

export type Direction = 1 | -1;
export interface Transition {
  time: number;
  dir: Direction;
  kind: 'lum' | 'red';
}

/** Relative luminance from linear RGB. */
export function relativeLuminance(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function linearToSrgb(c: number) {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** WCAG red value of a pixel: (R-G-B)*320 on gamma-encoded sRGB, if the pixel is saturated red. */
export function redValue(r: number, g: number, b: number) {
  const R = linearToSrgb(r), G = linearToSrgb(g), B = linearToSrgb(b);
  const sum = R + G + B;
  if (sum <= 0 || R / sum < RED_SATURATION) return 0;
  return Math.max(0, (R - G - B) * 320);
}

/** Tracks transitions of one measure (luminance or red) against the frame of the last transition. */
class TransitionTracker {
  private ref: Float32Array | null = null;
  lastDir: Direction | 0 = 0;

  constructor(private readonly kind: 'lum' | 'red') {}

  /** Take this frame as the reference without counting anything (output owned by the strobe). */
  rebase(values: Float32Array) {
    if (!this.ref || this.ref.length !== values.length) this.ref = values.slice();
    else this.ref.set(values);
  }

  /** Returns a transition if this frame completes one. */
  push(values: Float32Array, time: number): Transition | null {
    if (!this.ref || this.ref.length !== values.length) {
      this.ref = values.slice();
      return null;
    }
    let up = 0, down = 0;
    const ref = this.ref;
    for (let i = 0; i < values.length; i++) {
      const a = ref[i], b = values[i];
      if (this.kind === 'lum') {
        if (b - a >= LUM_DELTA && a < DARK_MAX) up++;
        else if (a - b >= LUM_DELTA && b < DARK_MAX) down++;
      } else {
        if (b - a > RED_DELTA) up++;
        else if (a - b > RED_DELTA) down++;
      }
    }
    const n = values.length;
    if (up / n < AREA_MIN && down / n < AREA_MIN) return null;
    let dir: Direction = up >= down ? 1 : -1;
    // A cut that brightens one big region and darkens another is a reversal either way.
    if (up / n >= AREA_MIN && down / n >= AREA_MIN && this.lastDir !== 0) dir = (-this.lastDir) as Direction;
    this.ref.set(values);
    this.lastDir = dir;
    return { time, dir, kind: this.kind };
  }
}

export interface LimiterStats {
  /** Flashes (opposing transition pairs) in the last second, general / red. */
  flashes: number;
  redFlashes: number;
  /** 0 = pass-through, 1 = fully damped. */
  damping: number;
  /** Scale on scenes' beat pulses (1 = full). */
  pulseScale: number;
}

/**
 * Counts flashes on the measured output and decides the damping. Feed `measure` with each
 * downsampled output frame (RGBA, linear 0..1 or 0..255 bytes), in time order.
 */
export class FlashLimiter {
  private readonly lum = new TransitionTracker('lum');
  private readonly red = new TransitionTracker('red');
  /** Alternating transitions (a direction change from the previous one) within the window, per kind. */
  private readonly reversals: Record<'lum' | 'red', number[]> = { lum: [], red: [] };
  /** All transitions within the window (for tests and the debug overlay). */
  readonly transitions: Transition[] = [];
  private lumBuf = new Float32Array(0);
  private redBuf = new Float32Array(0);
  private damping = 0;
  private pulse = 1;
  private dampedUntil = -Infinity;
  /** While the strobe owns the output: frames only rebase the trackers (see hold). */
  private heldUntil = -Infinity;
  private now = 0;
  /** Times of deliberate full-screen cuts in the window (blackout / whiteout on and off; see cut). */
  private readonly cuts: number[] = [];

  /** `rgba` is width*height*4 values; bytes (0..255) when `scale` is 255. */
  measure(rgba: ArrayLike<number>, time: number, scale = 255) {
    this.now = Math.max(this.now, time);
    const n = rgba.length >> 2;
    if (this.lumBuf.length !== n) {
      this.lumBuf = new Float32Array(n);
      this.redBuf = new Float32Array(n);
    }
    for (let i = 0; i < n; i++) {
      const r = rgba[4 * i] / scale, g = rgba[4 * i + 1] / scale, b = rgba[4 * i + 2] / scale;
      this.lumBuf[i] = relativeLuminance(r, g, b);
      this.redBuf[i] = redValue(r, g, b);
    }
    if (time < this.heldUntil) {
      this.lum.rebase(this.lumBuf);
      this.red.rebase(this.redBuf);
      this.prune();
      return;
    }
    for (const [tracker, buf] of [[this.lum, this.lumBuf], [this.red, this.redBuf]] as const) {
      const prevDir = tracker.lastDir;
      const t = tracker.push(buf, time);
      if (!t) continue;
      this.transitions.push(t);
      if (prevDir !== 0 && t.dir !== prevDir) this.reversals[t.kind].push(time);
    }
    this.prune();
    if (this.load() + this.expected() >= DAMP_AT) this.dampedUntil = time + WINDOW_SECONDS;
  }

  /**
   * Per-frame blend factor for the output low-pass (1 = show the new frame as is). Call once per
   * rendered frame with that frame's time.
   */
  blend(now: number, dt: number): number {
    this.now = Math.max(this.now, now);
    this.prune();
    if (now < this.heldUntil) {
      // The strobe owns the output and counts its own flashes exactly; a low-pass would smear the blinks.
      this.damping = 0;
      return 1;
    }
    const load = this.load();
    const target = now < this.dampedUntil || load + this.expected() >= DAMP_AT ? 1 : 0;
    // Engage at once; release slowly so the catch-up isn't itself a flash.
    this.damping = target >= this.damping ? target : Math.max(target, this.damping - dt / RELEASE_SECONDS);
    const pulseTarget = load >= DAMP_AT ? 0 : load >= SOFTEN_AT ? SOFT_PULSE : 1;
    this.pulse = pulseTarget < this.pulse ? pulseTarget : Math.min(pulseTarget, this.pulse + dt / PULSE_RECOVER_SECONDS);
    const tau = DAMP_TAU * this.damping;
    return tau <= 1e-4 ? 1 : 1 - Math.exp(-dt / tau);
  }

  /**
   * The strobe takes over the output until `until`: measured frames only move the reference, and no
   * damping is applied. Frames requested before the hold are still counted. Pair with `inject`.
   */
  hold(until: number) {
    this.heldUntil = Math.max(this.heldUntil, until);
  }

  /** Add transitions the output showed while held (the strobe's blinks), so the 1 s window stays honest. */
  inject(list: readonly { time: number; dir: 1 | -1 }[]) {
    for (const t of list) {
      const prev = this.lum.lastDir;
      this.transitions.push({ time: t.time, dir: t.dir, kind: 'lum' });
      if (prev !== 0 && t.dir !== prev) this.reversals.lum.push(t.time);
      this.lum.lastDir = t.dir;
    }
    this.transitions.sort((a, b) => a.time - b.time);
    this.reversals.lum.sort((a, b) => a - b);
    this.prune();
  }

  /**
   * A deliberate full-screen cut at `time` (blackout or whiteout on or off), told before that frame's
   * `blend`. Cuts are not counted as flashes: the measured output counts what was really shown. But a VJ who
   * keeps cutting faster than 3 flashes a second keeps the damping on from the cuts themselves. The measured
   * output alone can't: once the low-pass hides the flicker it looks calm, the damping lets go, and the full
   * flicker comes back every second (worse on a slow GPU, where each frame is a bigger step).
   */
  cut(time: number) {
    this.now = Math.max(this.now, time);
    this.cuts.push(time);
    this.prune();
    if (this.cuts.length >= DAMP_AT) this.dampedUntil = Math.max(this.dampedUntil, time + WINDOW_SECONDS);
  }

  /** Times of the transitions in the window (for the strobe's exact count). */
  recentTimes(): number[] {
    this.prune();
    return this.transitions.map((t) => t.time);
  }

  /** 0..1 scale for scenes' beat-locked pulses (multiply into beatAmount). Updated by `blend`. */
  pulseScale(): number {
    return this.pulse;
  }

  /** Whether a deliberate full-screen flash (strobe, drop hit) fits in the budget right now. */
  canFlash(): boolean {
    this.prune();
    return this.damping === 0 && this.pulse === 1 && this.load() <= FLASH_HEADROOM_AT;
  }

  /** Mean relative luminance of the last measured frame (tests and the debug overlay: is anything showing?). */
  get meanLuminance() {
    let sum = 0;
    for (let i = 0; i < this.lumBuf.length; i++) sum += this.lumBuf[i];
    return this.lumBuf.length ? sum / this.lumBuf.length : 0;
  }

  stats(): LimiterStats {
    this.prune();
    return { flashes: this.flashesIn('lum'), redFlashes: this.flashesIn('red'), damping: this.damping, pulseScale: this.pulse };
  }

  /** Opposing-transition pairs in the window. Transitions alternate, so pairs = ceil(reversals / 2). */
  private flashesIn(kind: 'lum' | 'red') {
    return Math.ceil(this.reversals[kind].length / 2);
  }

  /** Worst kind: alternating transitions in the window (+1 for the transition the first reversal pairs with). */
  private load() {
    const k = (kind: 'lum' | 'red') => (this.reversals[kind].length ? this.reversals[kind].length + 1 : this.lastWithin(kind));
    return Math.max(k('lum'), k('red'));
  }

  /**
   * Transitions likely to land during the readback delay: only for a sustained fast flicker (the last
   * two gaps of one kind both short) that is still going. Per kind: a red-palette change trips the lum
   * and red trackers on the same frame, and that zero gap once predicted ~60 transitions (a second of
   * damping after one change).
   */
  private expected() {
    let n = 0;
    for (const kind of ['lum', 'red'] as const) {
      const t = this.transitions.filter((x) => x.kind === kind);
      if (t.length < 3) continue;
      const last = t[t.length - 1].time;
      if (this.now - last > 2 * LATENCY_SECONDS) continue;
      const gap = Math.max(last - t[t.length - 2].time, t[t.length - 2].time - t[t.length - 3].time, 1e-3);
      if (gap < LATENCY_SECONDS) n = Math.max(n, Math.min(DAMP_AT, Math.ceil(LATENCY_SECONDS / gap)));
    }
    return n;
  }

  private lastWithin(kind: 'lum' | 'red') {
    return this.transitions.some((t) => t.kind === kind) ? 1 : 0;
  }

  private prune() {
    const cutoff = this.now - WINDOW_SECONDS;
    for (const list of Object.values(this.reversals)) while (list.length && list[0] <= cutoff) list.shift();
    while (this.transitions.length && this.transitions[0].time <= cutoff) this.transitions.shift();
    while (this.cuts.length && this.cuts[0] <= cutoff) this.cuts.shift();
  }
}
