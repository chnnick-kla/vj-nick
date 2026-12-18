import type { AnalysisFrame } from '../audio/messages.ts';
import type { Section } from '../audio/sections.ts';
import type { Bands } from '../audio/types.ts';

export type { Section };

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
  section: Section;
  /** 0..1 through a build (rises only); 0 outside builds. */
  buildProgress: number;
  /** AudioContext time the current section started (a drop: its downbeat). */
  sectionStart: number;
  /** AudioContext time of the last drop's downbeat, or -1. */
  dropTime: number;
  /**
   * 0..1, how sure the detector is that the last drop is one (sections.ts). The director tiers the hit on
   * it: high = cut + flash (+ the strobe), mid = cut only, low = palette and swell only. 1 in manual.
   */
  dropConfidence: number;
  /** Beat index of the last drop's downbeat, or -1. Bars/phrases count from here (see bars.ts). */
  downbeatIndex: number;
  /** Beat-synchronous kick score from the tracker (< 0.5 = kickless). */
  kickPresence: number;
  /** Build only: predicted snare-roll stage, hits per beat (1/2/4/8); 0 otherwise or in a break. */
  rollRate: number;
  /** Build only: predicted drop time (next phrase line), or -1. */
  expectedDrop: number;
  /** Build only: the energy cut right before a drop (or a fake drop). */
  gap: boolean;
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
  sectionStart: 0,
  dropTime: -1,
  dropConfidence: 1,
  downbeatIndex: -1,
  kickPresence: 0,
  rollRate: 0,
  expectedDrop: -1,
  gap: false,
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
  Object.assign(musicState, {
    energy: 0, bpm: 0, confidence: 0, beatConfidence: 0, beatIndex: -1, lastBeatTime: 0,
    section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, dropConfidence: 1, downbeatIndex: -1, kickPresence: 0, rollRate: 0, expectedDrop: -1, gap: false,
  });
}

/**
 * `clock`: also take the analyzer's beat and section. Manual and Live pass false: there the performer owns
 * them, and writing the analyzer's between frames would flash its section (e.g. a breakdown) and drop time.
 */
export function applyFrame(msg: AnalysisFrame, clock = true) {
  const { feature: f, beat } = msg;
  musicState.bands = f.bands;
  for (const k of Object.keys(peaks) as (keyof Bands)[]) {
    peaks[k] = Math.max(f.bands[k], peaks[k] * PEAK_DECAY, 1e-4);
    musicState.levels[k] = f.bands[k] / peaks[k];
  }
  musicState.spectrum = f.spectrum;
  peakRms = Math.max(f.rms, peakRms * PEAK_DECAY, 1e-4);
  musicState.energy += 0.2 * (f.rms / peakRms - musicState.energy);
  if (!clock) return;
  musicState.bpm = beat.bpm;
  musicState.confidence = beat.confidence;
  musicState.beatConfidence = beat.beatConfidence;
  musicState.beatIndex = beat.beatIndex;
  musicState.lastBeatTime = beat.lastBeatTime;
  musicState.kickPresence = beat.kickPresence;
  const sec = msg.section;
  musicState.section = sec.section;
  musicState.buildProgress = sec.buildProgress;
  musicState.sectionStart = sec.sectionStart;
  musicState.dropTime = sec.dropTime;
  musicState.dropConfidence = sec.dropConfidence;
  musicState.downbeatIndex = sec.downbeatIndex;
  musicState.rollRate = sec.rollRate;
  musicState.expectedDrop = sec.expectedDrop;
  musicState.gap = sec.gap;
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
  // Bars count from the last drop's downbeat when there is one (the tracker's own count is arbitrary).
  const anchor = s.downbeatIndex >= 0 ? s.downbeatIndex : 0;
  const beatInBar = (((s.beatIndex + beatsSince - anchor) % 4) + 4) % 4;
  s.barPhase = (beatInBar + s.beatPhase) / 4;
  s.beatPulse = Math.exp(-s.beatPhase * 6);
}
