import type { AnalysisFrame } from '../audio/messages.ts';
import type { Bands } from '../audio/types.ts';

export type Section = 'calm' | 'build' | 'drop' | 'breakdown';

/** The single shared state object. Analysis writes it; renderer/UI read it every frame. */
export interface MusicState {
  /** AudioContext time this state is extrapolated to. */
  time: number;
  bpm: number;
  /** Tempo confidence (slow; 0 in builds). */
  confidence: number;
  /** Is the music hitting the predicted beats right now (fast). Gate beat flashes with this. */
  beatConfidence: number;
  beatPhase: number;
  barPhase: number;
  beatIndex: number;
  lastBeatTime: number;
  /** Raw band magnitudes (linear, scale depends on input level). Prefer `levels` in visuals. */
  bands: Bands;
  /** Per-band 0..1, auto-gained against each band's recent peak. Use these to drive visuals. */
  levels: Bands;
  /** 0..1 overall loudness, auto-gained against the recent peak. */
  energy: number;
  /** 0..1, decays after each detected beat (handy for pulses). */
  beatPulse: number;
  section: Section; // Phase 3
  buildProgress: number; // Phase 3
  spectrum: Float32Array;
}

export const musicState: MusicState = {
  time: 0,
  bpm: 0,
  confidence: 0,
  beatConfidence: 0,
  beatPhase: 0,
  barPhase: 0,
  beatIndex: -1,
  lastBeatTime: 0,
  bands: { sub: 0, bass: 0, mid: 0, high: 0 },
  levels: { sub: 0, bass: 0, mid: 0, high: 0 },
  energy: 0,
  beatPulse: 0,
  section: 'calm',
  buildProgress: 0,
  spectrum: new Float32Array(0),
};

let peakRms = 1e-4;
const peaks: Bands = { sub: 1e-4, bass: 1e-4, mid: 1e-4, high: 1e-4 };
const PEAK_DECAY = 0.9995; // per frame (~94/s): halves in ~15 s

/** Forget levels/peaks from the previous source (a quiet mic after a loud file must not read ~0). */
export function resetMusicState() {
  peakRms = 1e-4;
  for (const k of Object.keys(peaks) as (keyof Bands)[]) {
    peaks[k] = 1e-4;
    musicState.levels[k] = 0;
  }
  Object.assign(musicState, { energy: 0, bpm: 0, confidence: 0, beatConfidence: 0, beatIndex: -1, lastBeatTime: 0 });
}

export function applyFrame(msg: AnalysisFrame) {
  const { feature: f, beat } = msg;
  musicState.bands = f.bands;
  for (const k of Object.keys(peaks) as (keyof Bands)[]) {
    peaks[k] = Math.max(f.bands[k], peaks[k] * PEAK_DECAY, 1e-4);
    musicState.levels[k] = f.bands[k] / peaks[k];
  }
  musicState.spectrum = f.spectrum;
  peakRms = Math.max(f.rms, peakRms * PEAK_DECAY, 1e-4);
  musicState.energy += 0.2 * (f.rms / peakRms - musicState.energy);
  musicState.bpm = beat.bpm;
  musicState.confidence = beat.confidence;
  musicState.beatConfidence = beat.beatConfidence;
  musicState.beatIndex = beat.beatIndex;
  musicState.lastBeatTime = beat.lastBeatTime;
}

/** Extrapolate the beat clock to `now` (AudioContext time) so visuals stay smooth between frames. */
export function advanceTo(now: number) {
  const s = musicState;
  s.time = now;
  if (s.bpm <= 0) {
    s.beatPhase = s.barPhase = s.beatPulse = 0;
    return;
  }
  const period = 60 / s.bpm;
  const since = Math.max(0, now - s.lastBeatTime);
  const beatsSince = Math.floor(since / period);
  s.beatPhase = (since / period) % 1;
  const beatInBar = (((s.beatIndex + beatsSince) % 4) + 4) % 4;
  s.barPhase = (beatInBar + s.beatPhase) / 4;
  s.beatPulse = Math.exp(-s.beatPhase * 6);
}
