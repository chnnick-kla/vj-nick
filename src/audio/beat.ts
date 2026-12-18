import type { BeatEvent, BeatState, BeatTrackerOptions, Feature } from './types.ts';

// Tuning constants.
const ENVELOPE_SECONDS = 8; // tempo analysis window
const TEMPO_UPDATE_SECONDS = 0.25;
const PHASE_CHECK_SECONDS = 2;
const PHASE_WINDOW_SECONDS = 4;
const NORM_SECONDS = 3; // slow mean used to normalize each flux stream
const FULL_FLUX_WEIGHT = 0.5;
const ONSET_THRESHOLD = 1.5; // x local mean of the envelope
const LOCK_CONFIDENCE = 0.3;
const TEMPO_JUMP_BPM = 1.5;
const TEMPO_JUMP_UPDATES = 6; // consecutive updates (1.5 s) before a new tempo takes over
/** A new tempo must score this much better than the current one (stops 16th rolls stealing it). */
const TEMPO_JUMP_MARGIN = 1.15;
/** Re-phase only if the comb's best phase beats the current phase's score by this factor. */
const PHASE_JUMP_MARGIN = 1.3;
/**
 * While coasting (kickPresence low), a re-phase also needs the kick on the comb's phase: the 20-120 Hz flux
 * on the proposed beats must beat that on our beats by COAST_KICK_RATIO, and reach COAST_KICK_LEVEL of the
 * recent kick level. kickPresence is measured on our predicted beat, so a wrong phase reads as "no kick",
 * and plain coasting would keep the wrong phase through a whole drop. In a breakdown the comb may prefer
 * off-beat hats, but they have no kick under them.
 */
const COAST_KICK_RATIO = 2;
const COAST_KICK_LEVEL = 0.3;
/** A kick this strong (vs the recent kick level) on our own beats means we're not in a build. */
const KICK_ON_BEATS_LEVEL = 0.5;
/**
 * Kick presence: per beat, log2 of the 20-120 Hz flux on the beat vs the mean at the three 16th
 * positions before it, clipped to [0, 3] (a syncopated kick between beats shouldn't count against),
 * then an EMA over beats. Four-on-the-floor gives ~3, half-time/DnB ~0.75+ (one kick per bar on the
 * grid), rolls, noise and off-beat hats ~0.2. Below KICK_PRESENCE_MIN we're in a build/breakdown: coast.
 */
const KICK_PRESENCE_MIN = 0.5;
const KICK_PRESENCE_BEATS = 4; // EMA length
const KICK_WINDOW = 0.1; // fraction of a beat searched around the beat and the off-beat
/** Ratio floor as a fraction of the recent kick level, so near-silence in 20-120 Hz reads as no kick. */
const KICK_FLOOR = 0.05;
const KICK_LEVEL_HALF_LIFE_BEATS = 128; // ~1 min: spans a long breakdown
/**
 * Beat confidence: per beat, log2 of the onset envelope on the predicted beat vs the mean at the
 * 8th and 16th positions on both sides of it (symmetric, so a crescendo roll doesn't read as on-beat;
 * the off-beats are included, so being half a beat out reads low), mapped [0, BEAT_RATIO_FULL] ->
 * [0, 1], then an EMA over beats. Evaluated 0.6 beat after each beat, once its neighbours are in.
 * Unlike the tempo confidence (8 s autocorrelation, slow to recover) this reacts within a few
 * beats: it rises right after a drop and falls in a 16th-note roll or when the phase is wrong.
 */
const BEAT_RATIO_FULL = 1.5;
const BEAT_CONFIDENCE_BEATS = 3; // EMA length
const PLL_PHASE_GAIN = 0.2;
const PLL_PERIOD_GAIN = 0.02; // integral term: lets the loop trim the tempo so it doesn't lag
/** How far (BPM) the PLL may trim the tempo away from the autocorrelation estimate. */
const PLL_MAX_TRIM_BPM = 1;
const PLL_WINDOW = 0.2; // fraction of a beat an onset may be off and still pull the phase
/**
 * The flux peak of a kick shows up a little after its true onset because the attack has to
 * travel into the Hann window. This shifts detected onsets back to the attack.
 */
const ONSET_LATENCY_SECONDS = 0.013;

/** Onset detection + autocorrelation tempo + phase-locked beat prediction. Pure, frame-driven. */
export class BeatTracker {
  private readonly fr: number;
  private readonly minBpm: number;
  private readonly maxBpm: number;
  private readonly env: Float32Array; // circular onset envelope (tempo + comb phase)
  private readonly kickRaw: Float32Array; // same indexing; raw 20-120 Hz flux (kick presence)
  private readonly envTimes: Float64Array;
  private envPos = 0;
  private envCount = 0;
  private lowMean = 0;
  /** EMA over beats of log2(kick flux on beat / off beat). Starts "present" so the first lock works. */
  private kickPresence = 3;
  private kickLevel = 0; // slowly decaying peak of the on-beat kick flux
  private fullMean = 0;
  private framesSinceTempo = 0;
  private framesSincePhase = 0;
  private now = 0;
  private frames = 0;

  private bpm = 0;
  private acfBpm = 0;
  private confidence = 0;
  private beatConfidence = 0;
  private confidencePending = false;
  private pendingBpm = 0;
  private pendingCount = 0;
  private nextBeat = 0;
  private lastBeat = 0;
  private beatIndex = -1;
  private phaseDisagree = 0;
  /** Phase (0..1 of a beat, relative to nextBeat) the comb proposed at the last disagreeing check. */
  private lastProposal = 0;
  private onsets: { time: number; strength: number }[] = [];
  /** Whether the PLL already used the onsets around lastBeat. */
  private corrected = true;

  constructor(opts: BeatTrackerOptions) {
    this.fr = opts.frameRate;
    this.minBpm = opts.minBpm ?? 110;
    this.maxBpm = opts.maxBpm ?? 180;
    const len = Math.ceil(ENVELOPE_SECONDS * this.fr);
    this.env = new Float32Array(len);
    this.kickRaw = new Float32Array(len);
    this.envTimes = new Float64Array(len);
  }

  /** Feed one feature frame (in time order). Returns beats whose predicted time has been reached. */
  process(f: Feature): BeatEvent[] {
    this.now = f.time;
    // Cumulative mean while warming up, then an EMA over NORM_SECONDS.
    this.frames++;
    const a = Math.max(1 / this.frames, 1 / (NORM_SECONDS * this.fr));
    this.lowMean += a * (f.lowFlux - this.lowMean);
    this.fullMean += a * (f.flux - this.fullMean);
    const o =
      f.lowFlux / (this.lowMean + 1e-9) + (FULL_FLUX_WEIGHT * f.flux) / (this.fullMean + 1e-9);
    const value = this.lowMean > 1e-6 || this.fullMean > 1e-6 ? o : 0;
    this.env[this.envPos] = value;
    this.kickRaw[this.envPos] = f.kickFlux;
    this.envTimes[this.envPos] = f.time;
    this.envPos = (this.envPos + 1) % this.env.length;
    this.envCount = Math.min(this.envCount + 1, this.env.length);

    if (++this.framesSinceTempo >= TEMPO_UPDATE_SECONDS * this.fr) {
      this.framesSinceTempo = 0;
      this.updateTempo();
    }
    if (this.bpm > 0 && ++this.framesSincePhase >= PHASE_CHECK_SECONDS * this.fr) {
      this.framesSincePhase = 0;
      this.checkPhase();
    }

    const onset = this.detectOnset();
    if (onset) {
      this.onsets.push(onset);
      while (this.onsets.length && this.onsets[0].time < this.now - 1) this.onsets.shift();
    }
    if (this.bpm > 0 && !this.corrected && this.now >= this.lastBeat + PLL_WINDOW * (60 / this.bpm)) {
      this.corrected = true;
      this.updateKickPresence();
      this.pullPhase();
    }
    if (this.bpm > 0 && this.confidencePending && this.now >= this.lastBeat + (0.5 + KICK_WINDOW) * (60 / this.bpm)) {
      this.confidencePending = false;
      this.updateBeatConfidence();
    }

    const beats: BeatEvent[] = [];
    if (this.bpm > 0) {
      const period = 60 / this.bpm;
      while (this.nextBeat <= this.now) {
        this.lastBeat = this.nextBeat;
        this.beatIndex++;
        beats.push({ time: this.lastBeat, index: this.beatIndex, bpm: this.bpm });
        this.nextBeat += period;
        this.corrected = false;
        this.confidencePending = true;
      }
    }
    return beats;
  }

  state(): BeatState {
    if (this.bpm === 0) {
      return { bpm: 0, confidence: this.confidence, beatConfidence: 0, beatPhase: 0, barPhase: 0, beatIndex: -1, lastBeatTime: 0, kickPresence: this.kickPresence };
    }
    const period = 60 / this.bpm;
    const beatPhase = Math.min(0.999, Math.max(0, (this.now - this.lastBeat) / period));
    const beatInBar = ((this.beatIndex % 4) + 4) % 4;
    return {
      bpm: this.bpm,
      confidence: this.confidence,
      beatConfidence: this.beatConfidence,
      beatPhase,
      barPhase: (beatInBar + beatPhase) / 4,
      beatIndex: this.beatIndex,
      lastBeatTime: this.lastBeat,
      kickPresence: this.kickPresence,
    };
  }

  /** i = 0 is the oldest sample in the envelope window. */
  private envAt(i: number): number {
    const len = this.env.length;
    return this.env[(this.envPos - this.envCount + i + len) % len];
  }

  private envTimeAt(i: number): number {
    const len = this.env.length;
    return this.envTimes[(this.envPos - this.envCount + i + len) % len];
  }

  // ---- tempo: autocorrelation of the onset envelope + comb over beat multiples ----

  private updateTempo() {
    const n = this.envCount;
    const maxLag = Math.ceil((4 * 60 * this.fr) / this.minBpm) + 2;
    if (n < maxLag + this.fr) return; // need some history beyond the longest lag

    const e = new Float32Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) mean += (e[i] = this.envAt(i));
    mean /= n;
    for (let i = 0; i < n; i++) e[i] -= mean;

    const ac = new Float32Array(maxLag + 1);
    for (let lag = 0; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = lag; i < n; i++) s += e[i] * e[i - lag];
      ac[lag] = s / (n - lag);
    }
    if (ac[0] <= 1e-9) {
      this.confidence = 0;
      return;
    }
    for (let lag = maxLag; lag >= 0; lag--) ac[lag] /= ac[0];

    const acAt = (lag: number) => {
      const i = Math.floor(lag);
      const t = lag - i;
      // Catmull-Rom style cubic interpolation for sub-frame lag precision.
      const p0 = ac[Math.max(0, i - 1)], p1 = ac[i], p2 = ac[i + 1] ?? p1, p3 = ac[i + 2] ?? p2;
      return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    };
    const score = (bpm: number) => {
      const T = (60 * this.fr) / bpm;
      return (acAt(T) + acAt(2 * T) + acAt(3 * T) + acAt(4 * T)) / 4;
    };

    let best = this.minBpm;
    let bestScore = -Infinity;
    for (let bpm = this.minBpm; bpm <= this.maxBpm; bpm += 0.1) {
      const s = score(bpm);
      if (s > bestScore) {
        bestScore = s;
        best = bpm;
      }
    }
    // Parabolic refinement around the grid peak.
    const sl = score(best - 0.1), sr = score(best + 0.1);
    const denom = sl - 2 * bestScore + sr;
    if (denom < 0) best += (0.1 * 0.5 * (sl - sr)) / denom;

    this.confidence = Math.min(1, Math.max(0, (bestScore - 0.1) / 0.4));
    if (this.confidence < LOCK_CONFIDENCE) return; // hold the previous tempo, if any

    if (this.bpm === 0) {
      this.bpm = this.acfBpm = best;
      this.acquirePhase(true);
      return;
    }
    if (Math.abs(best - this.bpm) > TEMPO_JUMP_BPM) {
      // The current tempo usually still scores well during fills and rolls; only a clear winner counts.
      if (bestScore < TEMPO_JUMP_MARGIN * score(this.bpm)) {
        this.pendingCount = 0;
        return;
      }
      if (Math.abs(best - this.pendingBpm) < TEMPO_JUMP_BPM) this.pendingCount++;
      else this.pendingCount = 1;
      this.pendingBpm = best;
      if (this.pendingCount >= TEMPO_JUMP_UPDATES) {
        this.bpm = this.acfBpm = best;
        this.pendingCount = 0;
        this.acquirePhase(false);
      }
    } else if (!this.kickless()) {
      // Within tolerance: the PLL owns the fine tempo; only keep it near the ACF estimate.
      // (Skipped in builds/breakdowns: rolls and hats bias the estimate; hold the kick-era tempo.)
      this.pendingCount = 0;
      this.acfBpm = best;
      this.bpm = Math.min(best + PLL_MAX_TRIM_BPM, Math.max(best - PLL_MAX_TRIM_BPM, this.bpm));
    }
  }

  // ---- phase: comb over the recent envelope, then a PLL on detected onsets ----

  /**
   * Comb over the recent envelope at the current period. Returns the time of the best-scoring
   * recent beat, plus a scorer for any other beat time (to compare against the current phase).
   */
  private comb(): { time: number; best: number; scoreAt: (beatTime: number) => number } {
    const period = (60 * this.fr) / this.bpm; // frames
    const n = this.envCount;
    const span = Math.min(n, Math.round(PHASE_WINDOW_SECONDS * this.fr));
    const steps = Math.floor(span / period);
    const count = Math.ceil(period);
    const scores = new Float32Array(count);
    let bestOff = 0;
    for (let off = 0; off < count; off++) {
      let sum = 0;
      for (let k = 0; k < steps; k++) {
        const pos = n - 1 - off - k * period;
        const i = Math.floor(pos);
        const t = pos - i;
        sum += (1 - t) * this.envAt(i) + t * this.envAt(Math.min(n - 1, i + 1));
      }
      scores[off] = sum;
      if (sum > scores[bestOff]) bestOff = off;
    }
    const best = scores[bestOff];
    const sl = scores[(bestOff - 1 + count) % count], sr = scores[(bestOff + 1) % count];
    const denom = sl - 2 * best + sr;
    let refined = bestOff;
    if (denom < 0) refined += (0.5 * (sl - sr)) / denom;
    // Envelope sample n-1 is at time tEnd; a beat `off` frames earlier sits at tEnd - off/fr.
    const tEnd = this.envTimeAt(n - 1) - ONSET_LATENCY_SECONDS;
    const scoreAt = (beatTime: number) => {
      const off = ((((tEnd - beatTime) * this.fr) % period) + period) % period;
      const i = Math.floor(off) % count;
      const t = off - Math.floor(off);
      return (1 - t) * scores[i] + t * scores[(i + 1) % count];
    };
    return { time: tEnd - refined / this.fr, best, scoreAt };
  }

  private acquirePhase(fresh: boolean) {
    const period = 60 / this.bpm;
    let beat = this.comb().time;
    while (beat <= this.now) beat += period;
    this.nextBeat = beat;
    if (fresh) this.lastBeat = beat - period;
    this.phaseDisagree = 0;
  }

  /**
   * If the comb clearly and consistently prefers another phase, jump to it. Guards:
   * - kickless sections (breakdowns): coast on the current phase, don't let off-beat hats steal it;
   * - the comb must beat the current phase by a margin (16th rolls make every phase look alike);
   * - two consecutive checks must propose the same phase (a window straddling a build and a
   *   drop gives a one-off wrong answer).
   */
  private checkPhase() {
    const coasting = this.kickless();
    const period = 60 / this.bpm;
    const c = this.comb();
    const wrap = (x: number) => x - Math.round(x);
    const d = wrap((c.time - this.nextBeat) / period);
    let clear = c.best > PHASE_JUMP_MARGIN * c.scoreAt(this.nextBeat);
    if (clear && this.kickLevel > 0) {
      // Never jump off the kick onto off-beat hats; while coasting, the kick must clearly be at the new phase.
      const proposed = this.kickOnBeats(c.time), ours = this.kickOnBeats(this.lastBeat);
      clear = coasting
        ? proposed > COAST_KICK_RATIO * ours && proposed > COAST_KICK_LEVEL * this.kickLevel
        : proposed >= ours;
    }
    if (Math.abs(d) <= 0.15 || !clear) {
      this.phaseDisagree = 0;
      return;
    }
    const sameAsLast = this.phaseDisagree > 0 && Math.abs(wrap(d - this.lastProposal)) < 0.1;
    this.phaseDisagree = sameAsLast ? this.phaseDisagree + 1 : 1;
    this.lastProposal = d;
    if (this.phaseDisagree >= 2) this.acquirePhase(false);
  }

  /** Mean of the raw kick flux near the beats ending at `beatTime`, over the phase window. */
  private kickOnBeats(beatTime: number) {
    const period = 60 / this.bpm;
    const steps = Math.max(1, Math.floor(PHASE_WINDOW_SECONDS / period));
    let sum = 0;
    for (let k = 0; k < steps; k++) sum += this.maxNear(this.kickRaw, beatTime - k * period, KICK_WINDOW * period);
    return sum / steps;
  }

  /**
   * Builds and breakdowns: no kick, so coast (no PLL, no phase jumps, no tempo trim). kickPresence (on-beat
   * vs the 16ths before) also reads low under a rolling 16th bass, so a strong kick on our beats (relative
   * to the recent kick level) also counts as a kick: without that, a whole rolling-bass drop coasts and drifts.
   */
  private kickless() {
    if (this.kickPresence >= KICK_PRESENCE_MIN) return false;
    if (this.kickLevel <= 0) return true;
    return this.kickOnBeats(this.lastBeat) < KICK_ON_BEATS_LEVEL * this.kickLevel;
  }

  /** Max of `ring` (env or kickRaw) within +-halfWidth seconds of time t (frames still in the ring). */
  private maxNear(ring: Float32Array, t: number, halfWidth: number) {
    let m = 0;
    for (let i = this.envCount - 1; i >= 0; i--) {
      const ti = this.envTimeAt(i) - ONSET_LATENCY_SECONDS;
      if (ti < t - halfWidth) break;
      if (ti <= t + halfWidth) m = Math.max(m, ring[(this.envPos - this.envCount + i + ring.length) % ring.length]);
    }
    return m;
  }

  /** log2(ring max on the last beat / mean of its max at the three 16ths before it). */
  private onBeatRatio(ring: Float32Array, floor: number) {
    const period = 60 / this.bpm;
    const w = KICK_WINDOW * period;
    const on = this.maxNear(ring, this.lastBeat, w);
    let off = 0;
    for (let k = 1; k <= 3; k++) off += this.maxNear(ring, this.lastBeat - (k * period) / 4, w) / 3;
    return Math.log2((on + floor) / (off + floor));
  }

  private updateBeatConfidence() {
    const period = 60 / this.bpm;
    const w = KICK_WINDOW * period;
    const on = this.maxNear(this.env, this.lastBeat, w);
    let off = 0;
    for (const k of [-2, -1, 1, 2]) off += this.maxNear(this.env, this.lastBeat + (k * period) / 4, w) / 4;
    const ratio = Math.log2((on + 0.1) / (off + 0.1));
    const v = Math.max(0, Math.min(1, ratio / BEAT_RATIO_FULL));
    this.beatConfidence += (v - this.beatConfidence) / BEAT_CONFIDENCE_BEATS;
  }

  /** Called once per beat, after its window has passed. */
  private updateKickPresence() {
    const on = this.maxNear(this.kickRaw, this.lastBeat, KICK_WINDOW * (60 / this.bpm));
    this.kickLevel = Math.max(on, this.kickLevel * Math.pow(0.5, 1 / KICK_LEVEL_HALF_LIFE_BEATS));
    const ratio = Math.max(0, Math.min(3, this.onBeatRatio(this.kickRaw, KICK_FLOOR * this.kickLevel + 1e-9)));
    this.kickPresence += (ratio - this.kickPresence) / KICK_PRESENCE_BEATS;
  }

  /** Peak-pick the envelope: frame n-1 is an onset if it is a local max above the adaptive threshold. */
  private detectOnset(): { time: number; strength: number } | null {
    const n = this.envCount;
    if (n < this.fr) return null;
    const at = (i: number) => this.envAt(i);
    const prev2 = at(n - 3), prev = at(n - 2), cur = at(n - 1);
    if (!(prev > prev2 && prev >= cur)) return null;
    const w = Math.round(this.fr); // ~1 s local mean
    let mean = 0;
    for (let i = n - w; i < n; i++) mean += at(i);
    mean /= w;
    if (prev < ONSET_THRESHOLD * mean || prev < 1) return null;
    return { time: this.envTimeAt(n - 2) - ONSET_LATENCY_SECONDS, strength: prev / mean };
  }

  /** Second-order PLL step: use the strongest onset near the beat that just passed. */
  private pullPhase() {
    // Without a kick (builds, breakdowns) the onsets are snares, hats and noise, which random-walk
    // the phase. Coast on the current tempo and phase until the kick comes back.
    if (this.kickless()) return;
    const period = 60 / this.bpm;
    const w = PLL_WINDOW * period;
    let best: { time: number; strength: number } | null = null;
    for (const o of this.onsets) {
      if (Math.abs(o.time - this.lastBeat) <= w && (!best || o.strength > best.strength)) best = o;
    }
    if (!best) return;
    const err = best.time - this.lastBeat;
    this.nextBeat += PLL_PHASE_GAIN * err;
    const newPeriod = period + PLL_PERIOD_GAIN * err;
    const lo = 60 / (this.acfBpm + PLL_MAX_TRIM_BPM), hi = 60 / (this.acfBpm - PLL_MAX_TRIM_BPM);
    this.bpm = 60 / Math.min(hi, Math.max(lo, newPeriod));
  }
}
