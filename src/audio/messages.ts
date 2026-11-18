import type { BeatEvent, BeatState, Feature } from './types.ts';

/** Worklet -> main thread. All times are AudioContext time (seconds). */
export interface AnalysisFrame {
  type: 'frame';
  feature: Feature;
  beats: BeatEvent[];
  beat: BeatState;
}
