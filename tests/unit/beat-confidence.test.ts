// Beat confidence (fast, per-beat "is the music on our predicted beats") and the beat gate that
// turns beat flashes off when it is low. Also run through a simulated laptop mic (tests/synth/mic.ts):
// bass rolled off below 200 Hz, room reverb, noise.

import { describe, expect, it } from 'vitest';
import { analyzePcm, type OfflineResult } from '../../src/audio/offline.ts';
import { resetMusicState, musicState } from '../../src/state/musicState.ts';
import { BeatGate } from '../../src/visuals/beatGate.ts';
import { throughMic } from '../synth/mic.ts';
import { GROOVES, makeBreakdown, makeBuildDrop, makeTrack, type SynthTrack } from '../synth/tracks.ts';

const BAD_MIC = { highpassHz: 200, rt60: 0.8, wet: 0.5, noise: 0.2 };
const cache = new Map<string, OfflineResult>();
function analyze(track: SynthTrack, mic: boolean): OfflineResult {
  const key = `${track.name}/${mic}`;
  let r = cache.get(key);
  if (!r) cache.set(key, (r = analyzePcm(mic ? throughMic(track.pcm, track.sampleRate, BAD_MIC) : track.pcm, track.sampleRate)));
  return r;
}
const confIn = (r: OfflineResult, from: number, to: number) => r.bpmTimeline.filter((p) => p.time >= from && p.time < to).map((p) => p.beatConfidence);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

const house = makeTrack({ name: 'house', duration: 24, tempo: [{ bpm: 128 }], groove: GROOVES.house });
const buildDrop = makeBuildDrop({ bpm: 123, dropBars: 6 });
const breakdown = makeBreakdown();

for (const mic of [false, true]) {
  const via = mic ? 'through a bad mic' : 'clean';
  describe(`beat confidence, ${via}`, () => {
    it('four-on-the-floor groove: >= 0.8 on average after 6 s', () => {
      expect(mean(confIn(analyze(house, mic), 6, house.duration))).toBeGreaterThanOrEqual(0.8);
    });

    // Quarter-note snares early in a build are on the beat and may keep it high; that's fine.
    it('build: below 0.3 in the last bar before the drop (32nd-note snare roll, no kick)', () => {
      const { drop } = buildDrop.markers;
      const bar = (4 * 60) / 123;
      expect(Math.max(...confIn(analyze(buildDrop, mic), drop - bar, drop))).toBeLessThan(0.3);
    });

    it('drop: back above 0.7 within 4 beats (the 8 s tempo confidence takes much longer)', () => {
      const { drop } = buildDrop.markers;
      const r = analyze(buildDrop, mic);
      const at = r.bpmTimeline.find((p) => p.time >= drop + (4 * 60) / 123)!;
      expect(at.beatConfidence).toBeGreaterThan(0.7);
    });

    it('kickless breakdown: below 0.4 from 4 bars in until it ends', () => {
      const bar = (4 * 60) / 128;
      const start = breakdown.markers.breakdownStart ?? 16 * bar + 0.25;
      expect(Math.max(...confIn(analyze(breakdown, mic), start + 4 * bar, start + 16 * bar))).toBeLessThan(0.4);
    });
  });
}

describe('beat confidence is honest', () => {
  it('whenever it is >= 0.7, the last predicted beat was within 30 ms of a true beat (all grooves, clean + bad mic)', () => {
    let checked = 0;
    let wrong = 0;
    for (const [name, groove] of Object.entries(GROOVES)) {
      const t = makeTrack({ name, duration: 24, tempo: [{ bpm: 128 }], groove });
      for (const mic of [false, true]) {
        const r = analyze(t, mic);
        let bi = -1;
        for (const p of r.bpmTimeline) {
          while (bi + 1 < r.beats.length && r.beats[bi + 1].time <= p.time) bi++;
          if (bi < 0 || p.beatConfidence < 0.7) continue;
          checked++;
          const bt = r.beats[bi].time;
          if (Math.min(...t.beats.map((b) => Math.abs(b - bt))) > 0.03) wrong++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(wrong / checked).toBeLessThan(0.02);
  });
});

describe('beat gate', () => {
  const run = (gate: BeatGate, conf: number, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) gate.update({ ...musicState, bpm: 128, beatConfidence: conf }, 1 / 60);
    return gate.value;
  };
  it('stays off below the low threshold, opens fully at high confidence, closes fast', () => {
    resetMusicState();
    const g = new BeatGate();
    expect(run(g, 0.35, 5)).toBe(0);
    expect(run(g, 0.9, 1.5)).toBeGreaterThan(0.95);
    expect(run(g, 0.1, 0.4)).toBeLessThan(0.1);
  });
  it('is off without a tempo', () => {
    const g = new BeatGate();
    for (let i = 0; i < 120; i++) g.update({ ...musicState, bpm: 0, beatConfidence: 1 }, 1 / 60);
    expect(g.value).toBe(0);
  });
});
