import { BeatTracker } from './beat.ts';
import { FeatureExtractor } from './features.ts';
import { SectionDetector, type SectionState } from './sections.ts';
import type { BeatEvent, Feature } from './types.ts';

export interface OfflineOptions {
  fftSize?: number;
  hopSize?: number;
  minBpm?: number;
  maxBpm?: number;
  /** Block size used to feed the extractor, to mimic the worklet (default 128). */
  blockSize?: number;
}

export interface OfflineResult {
  frameRate: number;
  features: Feature[];
  beats: BeatEvent[];
  /** One entry per feature frame. */
  bpmTimeline: { time: number; bpm: number; confidence: number; beatConfidence: number }[];
  /** One entry per feature frame. */
  sectionTimeline: ({ time: number } & SectionState)[];
}

/** Run the full realtime pipeline (FeatureExtractor -> BeatTracker -> SectionDetector) over a mono PCM buffer. */
export function analyzePcm(pcm: Float32Array, sampleRate: number, opts: OfflineOptions = {}): OfflineResult {
  const fx = new FeatureExtractor(sampleRate, opts);
  const bt = new BeatTracker({ frameRate: fx.frameRate, minBpm: opts.minBpm, maxBpm: opts.maxBpm });
  const sd = new SectionDetector(fx.frameRate);
  const block = opts.blockSize ?? 128;
  const result: OfflineResult = { frameRate: fx.frameRate, features: [], beats: [], bpmTimeline: [], sectionTimeline: [] };
  for (let i = 0; i < pcm.length; i += block) {
    for (const f of fx.push(pcm.subarray(i, Math.min(pcm.length, i + block)))) {
      result.features.push(f);
      result.beats.push(...bt.process(f));
      const s = bt.state();
      result.bpmTimeline.push({ time: f.time, bpm: s.bpm, confidence: s.confidence, beatConfidence: s.beatConfidence });
      result.sectionTimeline.push({ time: f.time, ...sd.process(f, s) });
    }
  }
  return result;
}
