import type { MusicState } from '../state/musicState.ts';
import { DROP_TIER_HIGH } from '../director/director.ts';

/** Hard photosensitive cap (WCAG 2.3.1): never more than this many flashes in any 1 s window. */
export const MAX_FLASHES_PER_SECOND = 3;
/** A flash is two transitions (up, down), so the 1 s window holds at most this many. */
const MAX_TRANSITIONS = 2 * MAX_FLASHES_PER_SECOND;
/** The strobe fires on a drop at this beat confidence, or when the drop landed where it was predicted. */
export const STROBE_MIN_BEAT_CONFIDENCE = 0.75;
/** One blink per beat for this many beats from the drop's downbeat (one bar). */
export const BURST_BEATS = 4;
/** How long each blink stays on (s): ~3 frames at 60 fps. */
export const FLASH_ON_SECONDS = 0.05;
/** Scene brightness between blinks. Low enough that the scene itself can't make a 10% luminance change. */
export const STROBE_BASE = 0.08;
/** A drop within this many beats of the predicted one counts as predicted. */
const PREDICTED_BEATS = 1.5;
/** Transitions are counted in a window this long, ending at a blink's own "off" transition. */
const WINDOW_SECONDS = 1;
/** Manual trigger: a press this soon after a beat starts the burst on that beat (else on the next one). */
export const MANUAL_LATE = 0.12;

/** What the strobe needs from the flash limiter. */
export interface StrobeGate {
  /** The limiter isn't damping right now (the strobe counts the recent transitions itself). */
  canStart(): boolean;
  /** Times of transitions the output already had (measured), newest last. */
  recent(): readonly number[];
}

export interface Transition {
  time: number;
  dir: 1 | -1;
}

export interface StrobeFrame {
  /** 0 or 1: the blink overlay (in `color`). */
  overlay: number;
  /** Scene brightness multiplier: STROBE_BASE during a burst, else 1. */
  scene: number;
  /** A burst is running (the strobe owns the output: no drop flash, the limiter is on hold). */
  active: boolean;
  /** Set on the frame a burst starts: when it will end. */
  started: number | null;
  /** Set on the frame a burst ends: the transitions it made, for the limiter's window. */
  finished: Transition[] | null;
}

/**
 * Drop-only strobe (PLAN.md Phase 3 + the user's "sparing, drop-only" rule). Off until the user turns it on.
 *
 * On a drop: the scene drops to near-black and blinks on each beat of the first bar (4 blinks) in the
 * palette's brightest colour, then the scene comes back. It fires when beat confidence is >= 75%, or when
 * the drop landed where the detector predicted it (confidence lags right after a drop). It starts only if
 * the flash limiter is quiet, and each blink is skipped if it would make more than 3 flashes (6
 * transitions) in any 1 s, counting what the output already showed. The strobe owns the output during
 * the burst, so this count is exact; the limiter is put on hold and gets the burst's transitions after.
 */
export class Strobe {
  enabled = false;
  /**
   * The 3 flashes/s cap (WCAG 2.3.1, photosensitive safety). The app turns it off by default at the user's
   * request (2026-11-24); `?safe=1` turns it back on. Uncapped, every press flashes and the strobe's own
   * transitions are not handed to the limiter afterwards (so the scene isn't dimmed for it).
   */
  capped = true;
  /**
   * Fire a burst on each drop (auto mode). The manual VJ turns this off and fires bursts with `trigger`
   * instead: the beat-confidence gate doesn't apply (the VJ is the confidence), the flash budget still does.
   */
  onDrop = true;
  private requested = false;
  private held = false;
  /** Manual: the beat a requested burst will start on (bursts are created only when it arrives). */
  private pendingStart = -1;
  private flashRequested = false;
  /** A refused tap retries on the following beats until this time (one bar), re-checking the budget each time. */
  private retryUntil = -1;
  /** Blink onset times (for tests and the debug overlay). */
  readonly flashes: number[] = [];
  /** Own transitions (kept across bursts for the window). */
  private readonly own: Transition[] = [];
  private lastDrop = -1;
  private lastExpected = -1;
  private burst: {
    start: number; end: number; period: number; next: number; prior: readonly number[]; made: Transition[];
    /** The scene has gone dark (after the first blink, so its "off" doubles as the scene going dark). */
    dark: boolean;
    /** Blinks in this burst (BURST_BEATS, or 1 for a live single flash). */
    beats: number;
    /** The scene drops to STROBE_BASE between blinks (bursts); a single flash leaves it alone. */
    darken: boolean;
  } | null = null;
  private onUntil = -Infinity;

  /**
   * Manual: a one-bar burst on the beat grid, starting on the beat just gone (within MANUAL_LATE) or the
   * next one. While `held`, a new burst follows each one that ends. Refused (dropped) if the flash budget
   * has no room for the first blink, so mashing the key can't beat the 3 flashes/s cap.
   */
  trigger(held = false) {
    this.held = held;
    // A tap during a running burst doesn't queue another (no surprise bar later); a hold keeps it going.
    if (!this.burst) this.requested = true;
  }

  /** Live mode: one flash on the next frame (if the 3 flashes/s budget has room), then the scene as it was. */
  flash() {
    this.flashRequested = true;
  }

  /** Manual: the key was let go. A tap still fires its one burst (keyup often lands before the next frame). */
  untrigger() {
    this.held = false;
  }

  /**
   * Forget everything (mode switch): the clock changes between manual (performance time) and auto
   * (AudioContext time), so a burst or transition history from one is meaningless on the other.
   */
  reset() {
    this.flashRequested = false;
    this.held = false;
    this.requested = false;
    this.pendingStart = -1;
    this.retryUntil = -1;
    this.burst = null;
    this.onUntil = -Infinity;
    this.own.length = 0;
    this.flashes.length = 0;
    this.lastDrop = -1;
    this.lastExpected = -1;
  }

  update(state: Readonly<MusicState>, gate: StrobeGate): StrobeFrame {
    const now = state.time;
    const out: StrobeFrame = { overlay: 0, scene: 1, active: false, started: null, finished: null };
    while (this.own.length && this.own[0].time <= now - 2 * WINDOW_SECONDS) this.own.shift();
    while (this.flashes.length && this.flashes[0] <= now - WINDOW_SECONDS) this.flashes.shift();
    if (state.section === 'build' && state.expectedDrop >= 0) this.lastExpected = state.expectedDrop;

    if (state.dropTime >= 0 && state.dropTime !== this.lastDrop) {
      this.lastDrop = state.dropTime;
      const period = state.bpm > 0 ? 60 / state.bpm : 0;
      const predicted = period > 0 && this.lastExpected >= 0 && Math.abs(state.dropTime - this.lastExpected) <= PREDICTED_BEATS * period;
      this.lastExpected = -1;
      const prior = this.enabled ? gate.recent().slice() : [];
      // Start only if the first blink fits the budget: then the strobe owns the output from this frame
      // (the limiter goes on hold), so the scene is never shown unwatched.
      if (this.enabled && this.onDrop && period > 0 && state.section === 'drop' && state.dropConfidence >= DROP_TIER_HIGH && !this.burst &&
        (state.beatConfidence >= STROBE_MIN_BEAT_CONFIDENCE || predicted) && this.room(gate, now, prior)) {
        const start = state.dropTime;
        this.burst = { start, end: start + BURST_BEATS * period, period, next: 0, prior, made: [], dark: false, beats: BURST_BEATS, darken: true };
        out.started = this.burst.end;
      }
    }

    if ((this.requested || this.held) && !this.burst && this.pendingStart < 0 && this.enabled && state.bpm > 0) {
      const period = 60 / state.bpm;
      const since = Math.max(0, now - state.lastBeatTime) % period;
      this.pendingStart = since <= MANUAL_LATE ? now - since : now - since + period;
      this.retryUntil = this.pendingStart + BURST_BEATS * period;
      this.requested = false;
    }
    if (this.pendingStart >= 0 && !this.burst && now >= this.pendingStart - 1e-6) {
      // Created only now, on its beat: until then the limiter keeps watching the scene (the burst puts it on hold).
      const start = this.pendingStart;
      this.pendingStart = -1;
      const period = state.bpm > 0 ? 60 / state.bpm : 0;
      const prior = gate.recent().slice();
      if (this.enabled && period > 0 && this.room(gate, now, prior)) {
        this.burst = { start, end: start + BURST_BEATS * period, period, next: 0, prior, made: [], dark: false, beats: BURST_BEATS, darken: true };
        out.started = this.burst.end;
      } else if (period > 0 && start + period < this.retryUntil) {
        this.pendingStart = start + period; // no room yet (e.g. the limiter is still damping a drop): next beat
      }
    }

    if (this.flashRequested) {
      // Live: one blink right now, on top of the scene, then straight back. No room in the budget = no flash.
      this.flashRequested = false;
      const prior = gate.recent().slice();
      // Uncapped, a press during the last flash restarts it, so every press shows.
      if (!this.capped && this.burst?.beats === 1) this.burst = null;
      if (this.enabled && !this.burst && this.room(gate, now, prior)) {
        this.burst = { start: now, end: now + FLASH_ON_SECONDS + 0.02, period: 1, next: 0, prior, made: [], dark: false, beats: 1, darken: false };
        out.started = this.burst.end;
      }
    }

    const b = this.burst;
    if (b && (!this.enabled || now >= b.end)) {
      // Done (or switched off): the scene comes back. Hand the burst's transitions to the limiter.
      this.burst = null;
      this.onUntil = -Infinity;
      out.finished = this.capped ? b.made : [];
      return out;
    }
    if (!b) return out;

    out.active = true;
    const beat = Math.floor((now - b.start) / b.period + 1e-6);
    if (beat >= b.next && beat < b.beats) {
      b.next = beat + 1;
      if (!this.capped || this.fits(now, b.prior, 2)) {
        this.flashes.push(now);
        this.onUntil = now + FLASH_ON_SECONDS;
        this.push({ time: now, dir: 1 });
        this.push({ time: this.onUntil, dir: -1 });
      }
    }
    if (b.darken && !b.dark && !b.made.length && beat >= 1 && (!this.capped || this.fits(now, b.prior, 1))) {
      // The first blink had no room: the scene just goes dark (a transition of its own) once that fits.
      b.dark = true;
      this.push({ time: now, dir: -1 });
    }
    out.overlay = now < this.onUntil ? 1 : 0;
    // The scene goes dark when the first blink ends: that blink's "off" is the scene going dark, so the
    // burst costs no extra transition (and all 4 blinks fit in the 3-flashes/s budget at 120-174 BPM).
    if (b.darken && !out.overlay && b.made.length) b.dark = true;
    out.scene = b.dark ? STROBE_BASE : 1;
    return out;
  }

  /**
   * Would `count` more transitions keep every 1 s window at <= 6? A blink (2) ends at now + on-time; a
   * single transition (the scene going dark) is at now. The window that matters ends at the last one.
   */
  private fits(now: number, prior: readonly number[], count: number) {
    const from = now + (count === 2 ? FLASH_ON_SECONDS : 0) - WINDOW_SECONDS;
    const n = prior.filter((t) => t > from).length + this.own.filter((t) => t.time > from).length;
    return n + count <= MAX_TRANSITIONS;
  }

  /** May a burst start now: always when uncapped, else only with the limiter quiet and the first blink in budget. */
  private room(gate: StrobeGate, now: number, prior: readonly number[]) {
    return !this.capped || (gate.canStart() && this.fits(now, prior, 2));
  }

  private push(t: Transition) {
    this.own.push(t);
    this.burst?.made.push(t);
  }
}
