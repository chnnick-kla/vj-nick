/**
 * Tap tempo for the manual VJ mode (PLAN.md Phase 7). Pure: times in seconds, no DOM.
 *
 * - Each tap is a beat. The first tap of a series is the "1" (a downbeat).
 * - A pause longer than RESET_GAP starts a new series. A lone tap with a tempo already set resyncs the "1"
 *   without changing the BPM (Resolume's resync button).
 * - From the second tap on, BPM and phase come from a least-squares line through the taps (time vs beat
 *   number). That averages out finger jitter better than the last interval, and a skipped beat (a gap of
 *   about two intervals) still lands on the right beat number.
 * - A tap far off the grid (more than OUTLIER of a beat) starts a new series instead of bending the fit.
 */
export const RESET_GAP = 2;
/** Taps kept for the fit. The slope's error falls with n^1.5: 8 taps at +-25 ms is ~1 BPM at 174, 16 is ~0.4. */
export const MAX_TAPS = 16;
/** A tap this far off the predicted beat (fraction of a beat) starts a new series. */
export const OUTLIER = 0.3;
/**
 * A tapped BPM within this fraction of the audio hint (or its half/double) snaps to the hint. Tight on
 * purpose: 8 jittery taps are ~1% off, while a confidently wrong tracker (131 on a 135 track, seen under
 * load) is ~3% off and must not win.
 */
export const HINT_SNAP = 0.015;
export const MIN_BPM = 40;
export const MAX_BPM = 240;

export interface TempoGrid {
  bpm: number;
  /** Time of a downbeat (beat 0 of a bar). */
  anchor: number;
}

export class TapTempo {
  grid: TempoGrid | null = null;
  /** Round the tapped BPM to a whole number (tapped BPMs between whole numbers drift against the track). */
  roundBpm = false;
  /** Bumped when a new series starts (a new "1"). */
  seriesId = 0;
  /**
   * The detected tempo when audio is running and the tracker is sure of it (else 0). Tapped BPMs drift: 8
   * taps with +-25 ms of finger jitter can be 1-2% off, which is a beat of drift in half a minute. A tapped
   * BPM within HINT_SNAP of the hint takes the hint's BPM; the taps still set the phase and the "1".
   */
  hint: (() => number) | null = null;
  /** The current BPM came from the hint. */
  snapped = false;
  /** [ ] nudges added to an external clock's downbeat (its latency), so they stick while it runs. */
  private followOffset = 0;
  /** Taps of the current series, newest last. */
  private taps: number[] = [];
  /** Beat number of each tap within the series. */
  private beats: number[] = [];

  get tapCount() {
    return this.taps.length;
  }

  get period() {
    return this.grid ? 60 / this.grid.bpm : 0;
  }

  tap(t: number) {
    const last = this.taps[this.taps.length - 1];
    if (last === undefined || t - last > RESET_GAP || t <= last) return this.startSeries(t);

    let k: number;
    if (this.taps.length === 1) k = 1;
    else {
      const period = this.fitPeriod();
      // Beat numbers keep counting after old taps fall out of the window.
      const pos = this.beats[0] + (t - this.taps[0]) / period;
      k = Math.round(pos);
      if (Math.abs(pos - k) > OUTLIER || k <= this.beats[this.beats.length - 1]) return this.startSeries(t);
    }
    this.taps.push(t);
    this.beats.push(k);
    while (this.taps.length > MAX_TAPS) {
      this.taps.shift();
      this.beats.shift();
    }
    this.fit();
  }

  /** Move the beat grid by `dt` seconds (positive = later). Also the MIDI clock's latency offset (see follow). */
  nudgePhase(dt: number) {
    if (this.grid) this.grid.anchor += dt;
    this.followOffset += dt;
  }

  /**
   * An external clock (MIDI clock in) sets the tempo. With its downbeat (after a Start) it sets the phase too;
   * without one (`anchor` null) the beat position at `now` stays where the taps put it.
   */
  follow(bpm: number, anchor: number | null, now: number) {
    bpm = clampBpm(bpm);
    const g = this.grid;
    if (anchor !== null) this.grid = { bpm, anchor: anchor + this.followOffset };
    else if (g) this.grid = { bpm, anchor: now - ((now - g.anchor) / (60 / g.bpm)) * (60 / bpm) };
    else this.grid = { bpm, anchor: now };
    this.snapped = false;
  }

  /** Change the BPM by `d`, keeping the beat position at `now` where it is. */
  nudgeBpm(d: number, now: number) {
    const g = this.grid;
    if (!g) return;
    const pos = (now - g.anchor) / (60 / g.bpm);
    g.bpm = clampBpm(g.bpm + d);
    g.anchor = now - pos * (60 / g.bpm);
    this.taps = [];
    this.beats = [];
  }

  clear() {
    this.grid = null;
    this.followOffset = 0;
    this.taps = [];
    this.beats = [];
  }

  /** Beat position at time t: beats since the anchor (negative before it), its phase and its time. */
  beatAt(t: number): { beat: number; phase: number; beatTime: number } | null {
    const g = this.grid;
    if (!g) return null;
    const period = 60 / g.bpm;
    const pos = (t - g.anchor) / period;
    const beat = Math.floor(pos + 1e-9);
    return { beat, phase: Math.max(0, pos - beat), beatTime: g.anchor + beat * period };
  }

  private startSeries(t: number) {
    this.seriesId++;
    this.taps = [t];
    this.beats = [0];
    // A lone tap resyncs the "1" when a tempo is set.
    if (this.grid) this.grid.anchor = t;
  }

  /** Period from the current fit, or the single interval. */
  private fitPeriod() {
    const n = this.taps.length;
    if (n < 3) return (this.taps[n - 1] - this.taps[0]) / (this.beats[n - 1] - this.beats[0]);
    return lsq(this.beats, this.taps).slope;
  }

  private fit() {
    const { slope, intercept } = lsq(this.beats, this.taps);
    let bpm = clampBpm(60 / slope);
    this.snapped = false;
    const h = this.hint?.() ?? 0;
    if (h > 0) {
      for (const m of [1, 2, 0.5]) {
        if (Math.abs(bpm - h * m) / bpm <= HINT_SNAP) {
          bpm = clampBpm(h * m);
          this.snapped = true;
          break;
        }
      }
    }
    if (this.roundBpm && !this.snapped) bpm = Math.round(bpm);
    const period = 60 / bpm;
    // With the slope fixed (clamped or rounded), the best intercept is the mean residual.
    let anchor = intercept;
    if (bpm !== 60 / slope) {
      anchor = 0;
      for (let i = 0; i < this.taps.length; i++) anchor += this.taps[i] - this.beats[i] * period;
      anchor /= this.taps.length;
    }
    // The fit's x is the beat number within the series, so the intercept is beat 0: the downbeat.
    this.grid = { bpm, anchor };
  }
}

function clampBpm(bpm: number) {
  return Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
}

/** Least-squares line y = slope * x + intercept. */
export function lsq(x: readonly number[], y: readonly number[]) {
  const n = x.length;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i] - mx) ** 2;
    sxy += (x[i] - mx) * (y[i] - my);
  }
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx };
}
