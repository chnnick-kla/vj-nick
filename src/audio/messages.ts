import type { SectionState } from './sections.ts';
import type { BeatEvent, BeatState, Feature } from './types.ts';

/** Worklet -> main thread. All times are AudioContext time (seconds). */
export interface AnalysisFrame {
  type: 'frame';
  feature: Feature;
  beats: BeatEvent[];
  beat: BeatState;
  section: SectionState;
}

/** Worklet -> main thread while recording: the mono, post-gain samples the analyzer heard. */
export interface AudioChunk {
  type: 'audio';
  /** AudioContext time of pcm[0], same clock as AnalysisFrame times. */
  time: number;
  sampleRate: number;
  pcm: Float32Array;
  /** Set on the chunk sent in reply to "record off" (may be empty): the recording is complete. */
  last?: boolean;
}

export type WorkletMessage = AnalysisFrame | AudioChunk;
