import type { BeatState, Feature } from './types.ts';

/** Problems with the input itself, shown in the auto HUD (PLAN.md Phase 9 "Auto-mode quality"). */
export interface Health {
  /** RMS stayed under QUIET_RMS (about -50 dBFS): turn the source or Gain up. */
  quiet: boolean;
  /** Samples over full scale (Gain too high), or most frames hitting it (an input that clips). */
  clipping: boolean;
  /** Even the loudest stretch of the last ~30 s has almost no sub: small speakers or a mic. */
  noBass: boolean;
}

/** Auto mode's one-word state: no tempo yet / beat locked / beat lost / input too quiet. */
export type AutoStatus = 'LISTENING' | 'LOCKED' | 'UNSURE' | 'LOW INPUT';

const QUIET_RMS = 0.003;
const LEVEL_SECONDS = 2;
/** Clipping: a frame at or over this, in this share of the last CLIP_SECONDS, or any sample over OVER. */
const CLIP_LEVEL = 0.999;
const CLIP_SHARE = 0.5;
const CLIP_OVER = 1.01;
const CLIP_SECONDS = 2;
/** Hold a clipping flag this long, so it can be read. */
const CLIP_HOLD_SECONDS = 3;
/**
 * No bass: the decaying peak of slow sub / mid stays under this. Music measured 0.5-60 (SSME, first
 * minute of 12 tracks); through a 150 Hz high-pass 0-0.44. The peak spans breakdowns and intros.
 */
const NO_BASS_RATIO = 0.3;
const BASS_SECONDS = 4;
const BASS_PEAK_HALF_LIFE = 20;
/** Do not judge the bass before this much sound (the peak needs a groove to see). */
const BASS_MIN_SECONDS = 20;
/** Beat locked at this beatConfidence, lost under UNSURE_BELOW for UNSURE_SECONDS (outside builds/breakdowns, where it coasts). */
const LOCKED_AT = 0.6;
const UNSURE_BELOW = 0.3;
const UNSURE_SECONDS = 4;

/** Watches the analyzer's features for input problems. Pure and frame-driven, like the detectors. */
export class InputHealth {
  private rms = 0;
  private sub = 0;
  private mid = 0;
  private bassPeak = 0;
  private sound = 0;
  private hot: boolean[] = [];
  private clipUntil = -Infinity;
  private frames = 0;
  private readonly h: Health = { quiet: false, clipping: false, noBass: false };

  constructor(private readonly frameRate: number) {}

  update(f: Feature): Health {
    this.frames++;
    const k = (tau: number) => Math.max(1 / this.frames, 1 - Math.exp(-1 / (tau * this.frameRate)));
    this.rms += (f.rms - this.rms) * k(LEVEL_SECONDS);
    this.sub += (f.bands.sub - this.sub) * k(BASS_SECONDS);
    this.mid += (f.bands.mid - this.mid) * k(BASS_SECONDS);
    const h = this.h;
    h.quiet = this.frames >= this.frameRate && this.rms < QUIET_RMS;
    if (!h.quiet) {
      this.sound += 1 / this.frameRate;
      // (after the EMAs have settled: the first frames of a track can read any ratio)
      if (this.sound >= BASS_SECONDS) this.bassPeak = Math.max(this.sub / (this.mid + 1e-9), this.bassPeak * Math.pow(0.5, 1 / (BASS_PEAK_HALF_LIFE * this.frameRate)));
    }
    h.noBass = this.sound >= BASS_MIN_SECONDS && this.bassPeak < NO_BASS_RATIO;
    this.hot.push(f.peak >= CLIP_LEVEL);
    if (this.hot.length > CLIP_SECONDS * this.frameRate) this.hot.shift();
    const share = this.hot.filter(Boolean).length / this.hot.length;
    if (f.peak > CLIP_OVER || (this.hot.length >= this.frameRate && share >= CLIP_SHARE)) this.clipUntil = f.time + CLIP_HOLD_SECONDS;
    h.clipping = f.time < this.clipUntil;
    return h;
  }
}

/** LISTENING until a tempo; LOCKED once the beat lands; UNSURE after a few seconds off it; LOW INPUT over all of them. */
export class AutoStatusTracker {
  private status: AutoStatus = 'LISTENING';
  private lowSince = -1;

  update(beat: Readonly<Pick<BeatState, 'bpm' | 'beatConfidence'>>, section: string, health: Readonly<Health>, now: number): AutoStatus {
    if (beat.bpm <= 0) {
      this.lowSince = -1;
      this.status = 'LISTENING';
    } else if (beat.beatConfidence >= LOCKED_AT) {
      this.lowSince = -1;
      this.status = 'LOCKED';
    } else if (this.status === 'LISTENING') {
      this.status = 'UNSURE';
    } else if (beat.beatConfidence < UNSURE_BELOW && section !== 'build' && section !== 'breakdown') {
      if (this.lowSince < 0) this.lowSince = now;
      if (now - this.lowSince >= UNSURE_SECONDS) this.status = 'UNSURE';
    } else this.lowSince = -1;
    return health.quiet ? 'LOW INPUT' : this.status;
  }
}
