// Input health and the auto status line (PLAN.md Phase 9): too quiet, clipping, no bass;
// LISTENING / LOCKED / UNSURE / LOW INPUT.

import { describe, expect, it } from 'vitest';
import { AutoStatusTracker, InputHealth } from '../../src/audio/health.ts';
import { FeatureExtractor } from '../../src/audio/features.ts';
import type { Feature } from '../../src/audio/types.ts';
import { throughMic } from '../synth/mic.ts';
import { GROOVES, makeTrack } from '../synth/tracks.ts';

const SR = 48000;
const track = makeTrack({ duration: 40, tempo: [{ bpm: 128 }], groove: GROOVES.house });

function features(pcm: Float32Array): Feature[] {
  const fx = new FeatureExtractor(SR);
  return fx.push(pcm);
}

function last(pcm: Float32Array) {
  const h = new InputHealth(SR / 512);
  let out = { quiet: false, clipping: false, noBass: false };
  for (const f of features(pcm)) out = { ...h.update(f) };
  return out;
}

describe('input health', () => {
  it('a clean house groove: no flags', () => {
    expect(last(track.pcm)).toEqual({ quiet: false, clipping: false, noBass: false });
  });

  it('-50 dB: quiet', () => {
    expect(last(track.pcm.map((x) => x * 0.003)).quiet).toBe(true);
  });

  it('gain pushed over full scale: clipping', () => {
    expect(last(track.pcm.map((x) => x * 2)).clipping).toBe(true);
  });

  it('through a 250 Hz high-pass (small speakers into a mic): no bass', () => {
    // Broadband noise stands in for the mids real tracks have (the synthetic groove is almost all kick and hats).
    const roomy = makeTrack({ duration: 40, tempo: [{ bpm: 128 }], groove: GROOVES.house, noise: 0.05 });
    expect(last(roomy.pcm).noBass).toBe(false);
    expect(last(throughMic(roomy.pcm, SR, { highpassHz: 250, rt60: 0, noise: 0 })).noBass).toBe(true);
  });
});

describe('auto status', () => {
  const ok = { quiet: false, clipping: false, noBass: false };
  it('LISTENING with no tempo, LOCKED on the beat, UNSURE only after 4 s off it (not in a build)', () => {
    const s = new AutoStatusTracker();
    expect(s.update({ bpm: 0, beatConfidence: 0 }, 'calm', ok, 0)).toBe('LISTENING');
    expect(s.update({ bpm: 128, beatConfidence: 0.8 }, 'calm', ok, 1)).toBe('LOCKED');
    expect(s.update({ bpm: 128, beatConfidence: 0.1 }, 'build', ok, 2)).toBe('LOCKED');
    expect(s.update({ bpm: 128, beatConfidence: 0.1 }, 'build', ok, 9)).toBe('LOCKED');
    expect(s.update({ bpm: 128, beatConfidence: 0.1 }, 'calm', ok, 10)).toBe('LOCKED');
    expect(s.update({ bpm: 128, beatConfidence: 0.1 }, 'calm', ok, 14)).toBe('UNSURE');
    expect(s.update({ bpm: 128, beatConfidence: 0.1 }, 'calm', { ...ok, quiet: true }, 15)).toBe('LOW INPUT');
  });
});
