/**
 * MIDI clock in (PLAN.md Phase 9): a DJ app, drum machine or DAW sends 0xF8 24 times per beat, 0xFA at Start
 * and 0xFC at Stop. Pure: times in seconds, no Web MIDI.
 *
 * - The tempo is a least-squares line through the last FIT_TICKS ticks (time vs tick number), so a few ms of
 *   timestamp jitter per tick averages out.
 * - After a Start the first tick is beat 1 of a bar: the grid's anchor is known. Without one (clock already
 *   running, Continue, or after Stop) only the BPM comes from the clock and the phase stays the VJ's.
 */
import { lsq } from '../manual/tapTempo.ts';

export const PPQN = 24;
/** Ticks in the fit: 4 beats. */
export const FIT_TICKS = 96;
/** Ticks before the first tempo: half a beat. */
const MIN_TICKS = 12;
/** No tick for this long: the clock has gone away (s). */
const LOST_SECONDS = 0.5;

export interface ClockGrid {
  bpm: number;
  /** Time of a downbeat (beat 0 of a bar), or null when the clock doesn't say where the "1" is. */
  anchor: number | null;
}

export class MidiClock {
  private times: number[] = [];
  private index: number[] = [];
  /** Ticks since the Start (or since the first tick seen). */
  private count = 0;
  /** The tick count is the song position from a Start, so tick 0 was the downbeat. */
  private fromStart = false;
  private lastTick = -Infinity;

  /** 0xFA: the next tick is the downbeat. */
  start() {
    this.reset();
    this.fromStart = true;
  }

  /** 0xFC: the phase is no longer the clock's (some devices keep ticking while stopped). */
  stop() {
    this.fromStart = false;
  }

  /** 0xF8 at time t. Returns the tempo (and the downbeat, after a Start) once there are enough ticks. */
  tick(t: number): ClockGrid | null {
    // A long silence starts a new run (a tempo from before it would bend the fit).
    if (t - this.lastTick > LOST_SECONDS && this.times.length) this.reset();
    this.lastTick = t;
    this.times.push(t);
    this.index.push(this.count++);
    if (this.times.length > FIT_TICKS) {
      this.times.shift();
      this.index.shift();
    }
    if (this.times.length < MIN_TICKS) return null;
    const { slope, intercept } = lsq(this.index, this.times);
    if (!(slope > 0)) return null;
    return { bpm: 60 / (slope * PPQN), anchor: this.fromStart ? intercept : null };
  }

  /** Ticks are arriving (for the HUD). */
  running(t: number) {
    return t - this.lastTick <= LOST_SECONDS && this.times.length >= MIN_TICKS;
  }

  private reset() {
    this.times = [];
    this.index = [];
    this.count = 0;
    this.fromStart = false;
  }
}
