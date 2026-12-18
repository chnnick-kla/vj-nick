// Shared types for the pure analysis pipeline. No DOM / Web Audio in here:
// everything under src/audio except input.ts and analyzer.worklet.ts must run in Node.

/** Band energies (mean magnitude, linear) for one analysis frame. */
export interface Bands {
  sub: number; // 20-60 Hz
  bass: number; // 60-250 Hz
  mid: number; // 250-4000 Hz
  high: number; // 4000+ Hz
}

/** One analysis frame produced by FeatureExtractor (one per hop). */
export interface Feature {
  /** Audio time in seconds of the newest sample in this frame (from stream start). */
  time: number;
  bands: Bands;
  /** Half-wave-rectified spectral flux over sub+bass bins (kick detector input). */
  lowFlux: number;
  /** Same, over 20-120 Hz only: kick fundamentals, without snare bodies (~150-250 Hz). */
  kickFlux: number;
  /** Half-wave-rectified spectral flux over all bins. */
  flux: number;
  /** RMS of the time-domain frame (after the DC blocker). */
  rms: number;
  /** Largest |sample| of the hop as it arrived (before the DC blocker): clipping shows here. */
  peak: number;
  /** Log-spaced magnitude spectrum for display (SPECTRUM_BINS values, 0..~1). */
  spectrum: Float32Array;
}

export interface BeatEvent {
  /** Audio time in seconds when the beat occurs (predicted by the phase-locked loop). */
  time: number;
  /** Running beat counter, starting at 0. */
  index: number;
  /** Tempo estimate at that moment. */
  bpm: number;
}

export interface BeatState {
  /** 0 when no tempo has been locked yet. */
  bpm: number;
  /** 0..1, how sure the tracker is about the tempo (8 s autocorrelation: slow, drops in builds). */
  confidence: number;
  /**
   * 0..1, whether the music is hitting the predicted beats right now (reacts within ~3 beats).
   * Gate anything that flashes on the beat with this, not with `confidence`.
   */
  beatConfidence: number;
  /** 0..1 within the current beat (0 = on the beat). */
  beatPhase: number;
  /** 0..1 within the current 4-beat bar (counted from the first locked beat). */
  barPhase: number;
  beatIndex: number;
  lastBeatTime: number;
  /** Beat-synchronous kick score (~3 four-on-the-floor, ~0.75 half-time, < 0.5 kickless). Updated once per beat. */
  kickPresence: number;
}

export interface BeatTrackerOptions {
  /** Feature frames per second (sampleRate / hopSize). */
  frameRate: number;
  minBpm?: number; // default 110
  maxBpm?: number; // default 180
}

export const SPECTRUM_BINS = 64;
