import type { BeatState, Feature } from './types.ts';

export type Section = 'calm' | 'build' | 'drop' | 'breakdown';

export interface SectionState {
  section: Section;
  /** 0..1 within a build (never falls during one); 0 outside builds. */
  buildProgress: number;
  /** Audio time the current section started (for a drop: the downbeat it was snapped to). */
  sectionStart: number;
  /** Time of the last drop's downbeat, or -1. */
  dropTime: number;
  /**
   * Beat index of the last drop's downbeat (bar 1 of the phrase), or -1. The tracker's bar count is
   * arbitrary (it starts at the first locked beat); a drop is the best downbeat cue we get, so the
   * director counts bars and phrases from here.
   */
  downbeatIndex: number;
  /**
   * Snare-roll stage of the build, as hits per beat (1, 2, 4, 8 = quarters to 32nds); 0 outside builds
   * and during a pre-drop break. Predicted from the phrase position, not heard: producers lay rolls out
   * in halving stages that end on the drop (8 bars: 4 of quarters, 2 of 8ths, 1 of 16ths, 1 of 32nds).
   * Detecting the hits directly was too noisy on real tracks (vocals, hats, risers).
   */
  rollRate: number;
  /** Predicted drop time in a build (the next 8/16/32-bar phrase line from its start), or -1. */
  expectedDrop: number;
  /** In a build: the sudden energy cut right before a drop (1-4 beats, often with a vocal cue). */
  gap: boolean;
}

// Tuning constants. Times are in seconds; "bars" use the current tempo (128 BPM if none yet).
/**
 * Fast and slow EMAs of the sub band (20-60 Hz): kick fundamentals and sub bass. Not sub + bass:
 * bass lines and snare bodies keep the 60-250 Hz band loud through builds.
 */
const LOW_FAST_SECONDS = 0.15;
const LOW_SLOW_SECONDS = 1;
/** Groove reference: slowly decaying peak of the slow sub level. Halves in this long. */
const LOW_REF_HALF_LIFE = 30;
/**
 * Slow sub level below this fraction of the reference = the kick and sub are gone. Not lower: through
 * a laptop mic (high-pass ~150 Hz plus room noise) the sub only falls ~3x when the kick leaves.
 */
const KICKLESS_RATIO = 0.5;
/** Fast sub level above this fraction of the reference = the kick/sub is back. */
const KICK_BACK_RATIO = 0.6;
/** A drop also needs the fast sub level to jump this far over its average during the build, within a beat of the kick's return. */
const DROP_JUMP = 2;
/** "Excitement" EMAs (high band and full-spectrum flux): risers and snare rolls. */
const EXCITE_SECONDS = 2;
/** log2 rise (~1.7x) of high band or flux over its minimum since the kick left that counts as a build. */
const BUILD_RISE = 0.75;
/** log2 rise that alone means a fully built-up build (8x). */
const BUILD_RISE_FULL = 3;
/** A build is also "full" after this many bars of build. */
const BUILD_FULL_BARS = 16;
/** buildProgress rises at most this fast (full range in this many bars). */
const PROGRESS_CATCHUP_BARS = 2;
/** ...except up to here on the first build frame. */
const PROGRESS_START = 0.3;
/** Kickless this long without a rise = breakdown. Until then the previous label holds. */
const PENDING_BARS = 2;
/** ...unless excitement is creeping up (a slow build's first bars): then wait up to this long. */
const PENDING_RISING_BARS = 4;
const RISING = 0.3;
/** Drops end this many bars in (to calm) if the kick never leaves. */
const DROP_MAX_BARS = 32;
/** Kickless at least this long before a rise counts as a build (a 1-bar snare fill is not one). */
const BUILD_MIN_KICKLESS_BARS = 1;
/** A build must have run this long (kickless) for the kick's return to count as a drop. */
const DROP_MIN_BUILD_BARS = 2;
/** How far back to look for the sub level before a kick-out, and the most lag we correct for. */
const LOW_HISTORY_SECONDS = 1;
const MAX_LAG_SECONDS = 1.5;
/** Build lengths in bars (EDM builds sit on 8/16/32-bar phrases; most run 8 or 16). */
const BUILD_LENGTHS = [8, 16, 32];
/** A drop may land this late after its predicted phrase line before we expect the next one. */
const DROP_GRACE_BARS = 1;
/** Pre-drop break: fast RMS this far below the build's level (-12 dB), for at least GAP_MIN_BEATS. */
const GAP_RATIO = 0.25;
const GAP_END_RATIO = 0.5;
const GAP_MIN_BEATS = 0.25;
/** Only this far into a build (a break needs something to break from). */
const GAP_MIN_BUILD_BARS = 2;
const RMS_FAST_SECONDS = 0.05;
const RMS_SLOW_SECONDS = 1;
/** Below this RMS the input is treated as silence (no section changes). */
const SILENCE_RMS = 1e-5;

/**
 * Buildup / drop / breakdown detector (PLAN.md "How buildups and drops are detected"). Pure and
 * frame-driven like BeatTracker; feed it each feature frame with the tracker state after that frame.
 *
 * - Kickless: the sub band falls far below its recent groove level.
 * - Build: kickless AND high-band energy or spectral flux rising (risers, snare rolls).
 * - Breakdown: kickless for PENDING_BARS with no rise.
 * - Drop: in a build, the sub comes back with a jump. Snapped to the nearest predicted beat.
 */
export class SectionDetector {
  private lowFast = 0;
  private lowSlow = 0;
  private lowRef = 0;
  private hi = 0;
  private flux = 0;
  private hiMin = Infinity;
  private fluxMin = Infinity;
  /** Mean fast sub level since the kick left (the "recent average" a drop must jump over). */
  private lowKicklessMean = 0;
  private kicklessFrames = 0;
  private kicklessSince = -1;
  /** Recent slow sub levels (ring, 1 s) and the estimated true kick-out time of this kickless run. */
  private lowHist: Float32Array;
  private lowHistPos = 0;
  private kickOutAt = -1;
  /** The kick came back after a build: wait up to a beat for the drop's jump. Beat state at that moment. */
  private kickBackAt = -1;
  private kickBackBeat: BeatState | null = null;
  private rmsFast = 0;
  private rmsSlow = 0;
  private quietSince = -1;
  /** Phrase-aligned start of the current build, and its expected length in bars. */
  private buildStart = -1;
  private buildBars = BUILD_LENGTHS[0];
  /** Length of the last build that dropped (songs repeat their structure). */
  private lastBuildBars = BUILD_LENGTHS[0];
  private frames = 0;
  private now = 0;
  private readonly st: SectionState = {
    section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, downbeatIndex: -1, rollRate: 0, expectedDrop: -1, gap: false,
  };

  constructor(private readonly frameRate: number) {
    this.lowHist = new Float32Array(Math.ceil(LOW_HISTORY_SECONDS * frameRate));
  }

  process(f: Feature, beat: BeatState): SectionState {
    this.now = f.time;
    this.frames++;
    const ema = (v: number, x: number, tau: number) => v + (x - v) * Math.max(1 / this.frames, 1 - Math.exp(-1 / (tau * this.frameRate)));
    this.lowFast = ema(this.lowFast, f.bands.sub, LOW_FAST_SECONDS);
    this.lowSlow = ema(this.lowSlow, f.bands.sub, LOW_SLOW_SECONDS);
    this.hi = ema(this.hi, f.bands.high, EXCITE_SECONDS);
    this.flux = ema(this.flux, f.flux, EXCITE_SECONDS);
    this.lowHist[this.lowHistPos++ % this.lowHist.length] = this.lowSlow;
    this.lowRef = Math.max(this.lowSlow, this.lowRef * Math.pow(0.5, 1 / (LOW_REF_HALF_LIFE * this.frameRate)));
    this.rmsFast = ema(this.rmsFast, f.rms, RMS_FAST_SECONDS);
    if (!this.st.gap) this.rmsSlow = ema(this.rmsSlow, f.rms, RMS_SLOW_SECONDS); // held through a break

    const bar = 4 * (60 / (beat.bpm || 128));
    if (f.rms < SILENCE_RMS || this.frames < this.frameRate) {
      // Digital silence inside a build is the pre-drop break at its purest.
      const s = this.st;
      if (s.section === 'build' && this.buildStart >= 0 && this.now - this.buildStart >= GAP_MIN_BUILD_BARS * bar) {
        s.gap = true;
        s.rollRate = 0;
      }
      return s; // silence / warm-up
    }

    const kickBack = this.lowFast > KICK_BACK_RATIO * this.lowRef;
    const kickless = this.lowSlow < KICKLESS_RATIO * this.lowRef && !kickBack;

    if (kickless && this.kicklessSince < 0 && this.kickBackAt < 0) {
      this.kicklessSince = this.now;
      // The slow EMA crosses KICKLESS_RATIO late: after a clean cut from level L it takes
      // tau * ln(L / level now). L = the highest slow level of the last 1 s (longer windows over-correct when the sub fades out gradually).
      const before = this.lowHist.reduce((a, b) => Math.max(a, b), 0);
      this.kickOutAt = this.now - Math.min(MAX_LAG_SECONDS, LOW_SLOW_SECONDS * Math.log(Math.max(1, before / (this.lowSlow + 1e-12))));
      this.kicklessFrames = 0;
      this.lowKicklessMean = 0;
      this.hiMin = this.fluxMin = Infinity;
    }
    if (this.kicklessSince >= 0) {
      this.kicklessFrames++;
      this.lowKicklessMean += (this.lowFast - this.lowKicklessMean) / this.kicklessFrames;
      this.hiMin = Math.min(this.hiMin, this.hi);
      this.fluxMin = Math.min(this.fluxMin, this.flux);
    }

    const s = this.st;
    const inSection = this.now - s.sectionStart;
    if (this.kicklessSince >= 0 && kickBack) {
      const builtUp = this.now - this.kicklessSince >= DROP_MIN_BUILD_BARS * bar;
      if (s.section === 'build' && builtUp) {
        // Probably the drop: confirm the jump below (within a beat), timed from this moment.
        this.kickBackAt = this.now;
        this.kickBackBeat = { ...beat };
      } else if (s.section === 'breakdown' || s.section === 'build') this.enter('calm', this.now);
      this.kicklessSince = -1;
    } else if (this.kicklessSince >= 0) {
      const rise = Math.max(Math.log2(this.hi / (this.hiMin + 1e-12)), Math.log2(this.flux / (this.fluxMin + 1e-12)));
      const kicklessFor = this.now - this.kicklessSince;
      if (s.section !== 'build' && rise >= BUILD_RISE && kicklessFor >= BUILD_MIN_KICKLESS_BARS * bar) this.enter('build', this.kicklessSince);
      else if (s.section !== 'build' && s.section !== 'breakdown' &&
        kicklessFor >= (rise >= RISING ? PENDING_RISING_BARS : PENDING_BARS) * bar) this.enter('breakdown', this.kicklessSince);
      if (s.section === 'build') {
        this.phrase(beat, bar);
        const elapsed = this.now - this.buildStart;
        const p = Math.max(elapsed / (BUILD_FULL_BARS * bar), elapsed / (this.buildBars * bar), rise / BUILD_RISE_FULL);
        // Rate-limited past PROGRESS_START: a build labelled late catches up over ~2 bars instead of
        // jumping (a jump is a brightness step in the scenes).
        const cap = Math.max(PROGRESS_START, s.buildProgress + 1 / (PROGRESS_CATCHUP_BARS * bar * this.frameRate));
        s.buildProgress = Math.max(s.buildProgress, Math.min(1, p, cap));
        this.detectGap(beat, bar);
      }
    } else if (s.section === 'drop' && inSection >= DROP_MAX_BARS * bar) {
      this.enter('calm', this.now);
    }

    if (this.kickBackAt >= 0) {
      if (this.lowFast > DROP_JUMP * this.lowKicklessMean) {
        this.drop(this.kickBackBeat!, this.kickBackAt);
        this.kickBackAt = -1;
      } else if (this.now - this.kickBackAt > bar / 4) {
        this.enter('calm', this.kickBackAt); // the kick came back without a hit
        this.kickBackAt = -1;
      }
    }
    return s;
  }

  state(): SectionState {
    return this.st;
  }

  /** Expected drop and roll stage from the build's position in its phrase. */
  private phrase(beat: BeatState, bar: number) {
    const s = this.st;
    if (this.buildStart < 0) {
      // Builds start on a phrase line: the estimated kick-out time, snapped to the beat grid. Can be a
      // beat early: some tracks drop the kick on beat 4 before the phrase line (Same LA does), and with no
      // trusted downbeat we can't tell. (Dating it from the last kick hit instead failed: bass notes
      // leak into the sub band, filtered kicks fall short.)
      const from = this.kickOutAt >= 0 ? this.kickOutAt : s.sectionStart;
      this.buildStart = from;
      if (beat.bpm > 0) {
        const period = 60 / beat.bpm;
        this.buildStart = beat.lastBeatTime + Math.round((from - beat.lastBeatTime) / period) * period;
      }
      this.buildBars = this.lastBuildBars;
    }
    // Past the predicted line (plus grace) and still building: it is a longer build.
    while (this.now > this.buildStart + (this.buildBars + DROP_GRACE_BARS) * bar && this.buildBars < BUILD_LENGTHS[BUILD_LENGTHS.length - 1]) {
      this.buildBars = BUILD_LENGTHS.find((n) => n > this.buildBars)!;
    }
    s.expectedDrop = this.buildStart + this.buildBars * bar;
    // Halving stages toward the drop: > 1/2 of the build left = quarters, > 1/4 = 8ths, > 1/8 = 16ths, then 32nds.
    const left = (s.expectedDrop - this.now) / (this.buildBars * bar);
    s.rollRate = s.gap ? 0 : left > 1 / 2 ? 1 : left > 1 / 4 ? 2 : left > 1 / 8 ? 4 : 8;
  }

  /** The break before a drop: energy falls off a cliff late in a build. A fake drop just ends it. */
  private detectGap(beat: BeatState, bar: number) {
    const s = this.st;
    const beatLen = bar / 4;
    if (this.now - this.buildStart < GAP_MIN_BUILD_BARS * bar) return;
    if (!s.gap) {
      if (this.rmsFast < GAP_RATIO * this.rmsSlow) {
        if (this.quietSince < 0) this.quietSince = this.now;
        if (this.now - this.quietSince >= GAP_MIN_BEATS * beatLen) {
          s.gap = true;
          s.rollRate = 0;
          // The drop lands on the next bar line after the break starts (breaks run 1-4 beats).
          if (beat.bpm > 0 && this.now < s.expectedDrop - bar) s.expectedDrop = this.quietSince + bar;
        }
      } else this.quietSince = -1;
    } else if (this.rmsFast > GAP_END_RATIO * this.rmsSlow) {
      s.gap = false; // sound is back: the drop (kick) or a fake-out (build goes on)
      this.quietSince = -1;
    }
  }

  private enter(section: Section, start: number) {
    if (this.st.section === section) return;
    const st = this.st;
    st.section = section;
    st.sectionStart = start;
    st.buildProgress = 0;
    if (section !== 'build') {
      st.rollRate = 0;
      st.expectedDrop = -1;
      st.gap = false;
      this.buildStart = -1;
      this.quietSince = -1;
    }
  }

  /** Snap the drop at time `at` to the nearest predicted beat (the one just passed, or the next). */
  private drop(beat: BeatState, at: number) {
    let time = at;
    let index = -1;
    if (beat.bpm > 0) {
      const period = 60 / beat.bpm;
      const next = beat.lastBeatTime + period;
      const useNext = next - at < at - beat.lastBeatTime;
      time = useNext ? next : beat.lastBeatTime;
      index = beat.beatIndex + (useNext ? 1 : 0);
    }
    if (this.buildStart >= 0) {
      // Remember the length (snapped to a phrase length) for the next build's prediction.
      const bars = (time - this.buildStart) / (4 * (60 / (beat.bpm || 128)));
      this.lastBuildBars = BUILD_LENGTHS.reduce((a, b) => (Math.abs(b - bars) < Math.abs(a - bars) ? b : a));
    }
    this.enter('drop', time);
    this.st.dropTime = time;
    this.st.downbeatIndex = index;
  }
}
