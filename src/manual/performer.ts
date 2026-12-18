import type { MusicState, Section } from '../state/musicState.ts';
import { TapTempo } from './tapTempo.ts';

/**
 * The manual VJ "performer clock" (PLAN.md Phase 7). Space taps set the tempo, a held space is a build,
 * the release is the drop. It writes the same MusicState fields the audio analysis writes, so the director,
 * scenes, strobe and flash limiter run unchanged (the same idea as `demoClock.ts`). Pure: no DOM.
 *
 * Space:
 * - A press shorter than HOLD_SECONDS is a tap, counted at its keydown time (so a hold never adds a tap).
 * - A longer press starts a build at its keydown time. Progress ramps over the expected build length (8 bars,
 *   then the length of the last build you held, snapped to 4/8/16/32). Held past that line plus a bar, the
 *   expected length doubles, like the audio detector's phrase lines. The snare-roll ladder follows it.
 * - The release drops on the beat: within LATE_RELEASE after a beat it drops now, on that beat; otherwise the
 *   output inhales (the pre-drop break) until the next beat and drops there. A hold-and-release under a beat
 *   is a quick "drop now".
 * - Before any taps the clock is a virtual 128 BPM grid at zero beat confidence: builds and drops work, but
 *   beat pulses stay off (the beat gate) until you tap, because pulses on a guessed beat look wrong.
 */
export const HOLD_SECONDS = 0.25;
export const DEFAULT_BPM = 128;
export const LATE_RELEASE = 0.12;
/** A drop lasts this long, then the state eases back to calm (unless you build again). */
export const DROP_BARS = 32;
export const BUILD_BARS = [4, 8, 16, 32] as const;
export const DEFAULT_BUILD_BARS = 8;
/**
 * Live mode: how long one hit's pulse takes to play out (as if it were a beat at ~143 BPM). After that the
 * visuals rest until the next press: nothing repeats on its own.
 */
export const LIVE_PULSE_SECONDS = 0.42;
/** Beat indices start here so they stay positive (the director reads a negative index as "no beat"). */
const BEAT_BASE = 1 << 20;

export class Performer {
  readonly tempo = new TapTempo();
  section: Section = 'calm';
  /** Feed made-up levels (kick, hats, risers) for when no audio input is running. */
  synthLevels = true;
  private liveFlag = false;
  /** Live mode: space presses so far, and the last one's time. */
  private hits = 0;
  private lastHit = -Infinity;
  private sectionStart = 0;
  private downAt: number | null = null;
  private holding = false;
  private buildStart = -1;
  private buildBars = DEFAULT_BUILD_BARS;
  private lastBuildBars = DEFAULT_BUILD_BARS;
  /** Drop scheduled for the beat after a release (the inhale), and the release time it came from. */
  private pendingDrop = -1;
  private pendingBeat = 0;
  private releasedAt = -1;
  private hadGrid = false;
  private dropTime = -1;
  /** Beat (grid index) bars count from: the series' downbeat, or the last drop. */
  private barAnchor = 0;
  private series = -1;
  private virtualAnchor = 0;

  /** A tempo has been tapped. */
  get tapped() {
    return this.tempo.grid !== null;
  }

  /** Space is held long enough to be a build. */
  get building() {
    return this.holding;
  }

  /** 0..1 progress of the current build (for the HUD). */
  buildProgressAt(t: number) {
    if (this.buildStart < 0) return 0;
    return Math.min(1, (t - this.buildStart) / (this.buildBars * this.bar()));
  }

  /**
   * Live mode: no beat clock. Every space press is a hit on its keydown (no waiting for a keyup or a beat),
   * its pulse plays out once and the visuals rest. Hold still builds; the release drops at once.
   */
  get live() {
    return this.liveFlag;
  }

  setLive(on: boolean, t: number) {
    if (on === this.liveFlag) return;
    this.cancel(t);
    this.liveFlag = on;
    if (on) this.barAnchor = this.hits;
    else {
      this.barAnchor = 0;
      this.series = -1; // back on the tapped grid: its own "1"
    }
  }

  spaceDown(t: number) {
    if (this.downAt !== null) return;
    this.downAt = t;
    if (this.liveFlag) {
      this.hits++;
      this.lastHit = t;
    }
  }

  spaceUp(t: number) {
    const at = this.downAt;
    this.downAt = null;
    if (at === null) return;
    if (this.holding) {
      this.holding = false;
      this.release(t);
    } else if (t - at >= HOLD_SECONDS) {
      // update() didn't run between (a hitch): it was still a hold.
      this.startBuild(at, t);
      this.release(t);
    } else if (!this.liveFlag) this.tempo.tap(at);
  }

  /** Window blur / tab hidden: a hold can't be trusted to see its keyup, so drop it back to calm. */
  cancel(t: number) {
    this.downAt = null;
    const inhaling = this.pendingDrop >= 0;
    this.pendingDrop = -1;
    if (!this.holding && !inhaling) return;
    this.holding = false;
    this.buildStart = -1;
    this.setSection('calm', t);
  }

  update(t: number) {
    if (this.downAt !== null && !this.holding && t - this.downAt >= HOLD_SECONDS) {
      this.holding = true;
      this.startBuild(this.downAt, t);
    }
    this.followGrid(t);
    if (this.pendingDrop >= 0 && t >= this.pendingDrop) this.fireDrop(this.pendingDrop, this.pendingBeat);
    if (this.section === 'build' && this.holding) {
      const elapsedBars = (t - this.buildStart) / this.bar();
      while (elapsedBars > this.buildBars + 1 && this.buildBars < BUILD_BARS[BUILD_BARS.length - 1]) this.buildBars *= 2;
    }
    if (this.section === 'drop' && t >= this.dropTime + DROP_BARS * this.bar()) this.setSection('calm', t);
  }

  /** Write the clock and section into `s` for time t (call after update). */
  write(s: MusicState, t: number) {
    if (this.liveFlag) return this.writeLive(s, t);
    const g = this.grid();
    const period = 60 / g.bpm;
    if (this.tempo.grid && this.tempo.seriesId !== this.series) {
      // A new tap series (or a resync tap) sets a new "1".
      this.series = this.tempo.seriesId;
      this.barAnchor = 0;
    }
    const pos = (t - g.anchor) / period;
    const beat = Math.floor(pos + 1e-9);
    const phase = Math.max(0, pos - beat);
    const conf = this.tapped ? 1 : 0;
    s.time = t;
    s.bpm = g.bpm;
    s.confidence = conf;
    s.beatConfidence = conf;
    s.beatIndex = BEAT_BASE + beat;
    s.lastBeatTime = g.anchor + beat * period;
    s.beatPhase = phase;
    s.downbeatIndex = BEAT_BASE + this.barAnchor;
    s.barPhase = (((((beat - this.barAnchor) % 4) + 4) % 4) + phase) / 4;
    s.beatPulse = Math.exp(-phase * 6);
    s.section = this.section;
    s.sectionStart = this.sectionStart;
    s.dropTime = this.dropTime;
    s.dropConfidence = 1; // the VJ's drop is always a full hit (audio may have written its own)
    const building = this.section === 'build';
    const progress = building ? this.buildProgressAt(t) : 0;
    s.buildProgress = this.pendingDrop >= 0 ? 1 : progress;
    s.gap = building && this.pendingDrop >= 0;
    s.expectedDrop = building ? (this.pendingDrop >= 0 ? this.pendingDrop : this.buildStart + this.buildBars * this.bar()) : -1;
    const left = 1 - progress;
    s.rollRate = !building || s.gap ? 0 : left > 1 / 2 ? 1 : left > 1 / 4 ? 2 : left > 1 / 8 ? 4 : 8;
    s.kickPresence = building ? 0 : 1;
    if (this.synthLevels) synthesize(s, t);
  }

  /**
   * Live: the "beat" is the last press. Its phase runs over LIVE_PULSE_SECONDS and then holds just short of
   * 1, and lastBeatTime moves with it, so nothing downstream extrapolates another beat: one press, one pulse.
   */
  private writeLive(s: MusicState, t: number) {
    const P = LIVE_PULSE_SECONDS;
    const phase = this.hits > 0 ? Math.min(Math.max(0, t - this.lastHit) / P, 0.999) : 0.999;
    s.time = t;
    s.bpm = 60 / P;
    s.confidence = 1;
    s.beatConfidence = 1; // the VJ is the beat: no gate fade-in after a drop or a pause
    s.beatIndex = BEAT_BASE + this.hits;
    s.lastBeatTime = t - phase * P;
    s.beatPhase = phase;
    s.downbeatIndex = BEAT_BASE + this.barAnchor;
    s.barPhase = (((((this.hits - this.barAnchor) % 4) + 4) % 4) + phase) / 4;
    s.beatPulse = this.hits > 0 ? Math.exp(-phase * 6) : 0;
    s.section = this.section;
    s.sectionStart = this.sectionStart;
    s.dropTime = this.dropTime;
    s.dropConfidence = 1; // the VJ's drop is always a full hit (audio may have written its own)
    const building = this.section === 'build';
    s.buildProgress = building ? this.buildProgressAt(t) : 0;
    s.gap = false;
    s.expectedDrop = building ? this.buildStart + this.buildBars * this.bar() : -1;
    // No snare-roll ladder: it would run on a clock the VJ isn't playing. The build is the rising tension.
    s.rollRate = 0;
    s.kickPresence = building ? 0 : 1;
    if (this.synthLevels) synthesize(s, t);
  }

  private grid() {
    return (!this.liveFlag && this.tempo.grid) || { bpm: DEFAULT_BPM, anchor: this.virtualAnchor };
  }

  private bar() {
    return (4 * 60) / this.grid().bpm;
  }

  private setSection(section: Section, t: number) {
    this.section = section;
    this.sectionStart = t;
  }

  private startBuild(at: number, t: number) {
    if (!this.tapped) this.virtualAnchor = at;
    this.pendingDrop = -1;
    this.buildStart = at;
    this.buildBars = this.lastBuildBars;
    // Already held past the expected line (a hitch): extend it now.
    while ((t - at) / this.bar() > this.buildBars + 1 && this.buildBars < 32) this.buildBars *= 2;
    this.setSection('build', at);
  }

  private release(t: number) {
    const bars = (t - this.buildStart) / this.bar();
    // Remember real builds (2+ bars) so the next one ramps over the same length; a quick drop-now doesn't count.
    if (bars >= 2) this.lastBuildBars = nearestBuildBars(bars);
    if (this.liveFlag) {
      // No grid to land on: the release is the drop, and the next 4 hits are its bar.
      this.fireDrop(t, this.hits);
      return;
    }
    if (!this.tapped) {
      // No grid to land on: drop now, and make this the "1" of the virtual grid.
      this.virtualAnchor = t;
      this.fireDrop(t, 0);
      return;
    }
    this.releasedAt = t;
    this.schedule(t);
  }

  /** Drop on the beat just gone (within LATE_RELEASE of the release) or schedule it for the next one. */
  private schedule(now: number) {
    const b = this.tempo.beatAt(this.releasedAt)!;
    if (this.releasedAt - b.beatTime <= LATE_RELEASE) this.fireDrop(b.beatTime, b.beat);
    else {
      this.pendingDrop = b.beatTime + this.tempo.period;
      this.pendingBeat = b.beat + 1;
      if (now >= this.pendingDrop) this.fireDrop(this.pendingDrop, this.pendingBeat);
    }
  }

  /**
   * The grid changed under us (a resync tap, a nudge, Backspace): re-place a pending drop on the new grid,
   * and after Backspace start the virtual grid's bars here (old beat indices mean nothing on it).
   */
  private followGrid(t: number) {
    const has = this.tempo.grid !== null;
    if (this.hadGrid && !has) {
      this.virtualAnchor = t;
      this.barAnchor = 0;
      this.series = -1;
      if (this.pendingDrop >= 0) this.fireDrop(t, 0);
    }
    this.hadGrid = has;
    if (this.pendingDrop >= 0 && has) {
      const b = this.tempo.beatAt(this.releasedAt)!;
      const late = this.releasedAt - b.beatTime <= LATE_RELEASE;
      const at = late ? b.beatTime : b.beatTime + this.tempo.period;
      if (Math.abs(at - this.pendingDrop) > 1e-6) {
        this.pendingDrop = -1;
        this.schedule(t);
      }
    }
  }

  private fireDrop(time: number, beat: number) {
    this.pendingDrop = -1;
    this.buildStart = -1;
    this.dropTime = time;
    this.barAnchor = beat;
    this.setSection('drop', time);
  }
}

/** The BUILD_BARS length closest to `bars` (on a log scale: 6 bars is nearer 8 than 4). */
export function nearestBuildBars(bars: number) {
  let best: number = BUILD_BARS[0];
  for (const b of BUILD_BARS) if (Math.abs(Math.log2(bars / b)) < Math.abs(Math.log2(bars / best))) best = b;
  return best;
}

/**
 * Made-up band levels for a set with no audio input: a kick on the beat (calm and drop), a build that
 * loses the kick while hats/risers climb with the roll, and a heavier drop. Scenes only see `levels`/`energy`.
 */
function synthesize(s: MusicState, t: number) {
  const phase = s.beatPhase;
  const tapped = s.beatConfidence > 0;
  // Untapped, there is no beat to put a kick on: a slow swell instead.
  const kick = tapped ? Math.exp(-phase * 10) : 0.45 + 0.15 * Math.sin(t * 1.3);
  const hat = tapped ? Math.exp(-((phase + 0.5) % 1) * 25) : 0.3;
  let sub: number, bass: number, mid: number, high: number, energy: number;
  if (s.section === 'build') {
    const p = s.buildProgress;
    const roll = s.rollRate ? Math.exp(-((phase * s.rollRate) % 1) * 12) : 0;
    sub = 0.05;
    bass = 0.1 * (1 - p);
    mid = 0.4 + 0.3 * p;
    high = s.gap ? 0.05 : 0.3 + 0.5 * p + 0.2 * roll;
    energy = s.gap ? 0.1 : 0.35 + 0.45 * p;
  } else {
    const heavy = s.section === 'drop' ? 1 : 0.7;
    sub = kick * heavy;
    bass = (0.25 + 0.75 * kick) * heavy;
    mid = 0.45 + 0.15 * Math.sin(t * 0.9);
    high = 0.25 + 0.6 * hat * heavy;
    energy = (0.5 + 0.3 * kick) * heavy + (s.section === 'drop' ? 0.1 : 0);
  }
  s.levels = { sub, bass, mid, high };
  s.bands = { sub: 0.4 * sub, bass: 0.3 * bass, mid: 0.05 * mid, high: 0.05 * high };
  s.energy = Math.min(1, energy);
}
