// Beat tracking across song structure (PLAN.md: drops snap to the beat grid; the PLL predicts
// beats, so it must coast through kickless sections instead of locking onto off-beat hats).
//
// Ground truth: beat time = kick onset sample (or grid point when no kick), see tests/synth/tracks.ts.

import { describe, expect, it } from 'vitest';
import { analyzePcm, type OfflineResult } from '../../src/audio/offline.ts';
import { bpmFractionWithin, matchBeats } from '../synth/eval.ts';
import { makeBreakdown, makeBuildDrop, type SynthTrack } from '../synth/tracks.ts';

const TOL_S = 0.02;
const CONFIDENT = 0.5;

const cache = new Map<SynthTrack, OfflineResult>();
function analyze(track: SynthTrack): OfflineResult {
  let r = cache.get(track);
  if (!r) cache.set(track, (r = analyzePcm(track.pcm, track.sampleRate)));
  return r;
}
const nearestTrue = (track: SynthTrack, t: number) => Math.min(...track.beats.map((b) => Math.abs(b - t)));

describe('build -> drop', () => {
  const configs = [
    { bpm: 128, buildBars: 8 },
    { bpm: 128, buildBars: 16 },
    { bpm: 140, buildBars: 8 },
    { bpm: 150, buildBars: 8 },
  ];
  for (const { bpm, buildBars } of configs) {
    for (const seed of [3, 4]) {
      // 6 drop bars so the 4 evaluated bars are not at the end of the buffer.
      const track = makeBuildDrop({ bpm, buildBars, dropBars: 6, seed });
      const label = `${bpm} BPM, ${buildBars}-bar build, seed ${seed}`;
      const period = 60 / bpm;
      const { drop, buildStart } = track.markers;
      const dropIdx = track.beats.findIndex((b) => Math.abs(b - drop) < 1e-9);
      const dropBeats = track.beats.slice(dropIdx, dropIdx + 16);
      const winFrom = drop - period / 2;
      const winTo = dropBeats[15] + period / 2;

      it(`${label}: every frame in the first 4 drop bars reads ${bpm} +-1`, () => {
        const win = analyze(track).bpmTimeline.filter((p) => p.time >= drop && p.time <= dropBeats[15]);
        const bad = win.filter((p) => Math.abs(p.bpm - bpm) > 1);
        expect(win.length).toBeGreaterThan(0);
        expect(bad.slice(0, 3), `${bad.length}/${win.length} frames off`).toEqual([]);
      });

      it(`${label}: first 4 drop bars: >= 14/16 beats within 20 ms, no extra beats, gaps >= half a period`, () => {
        const m = matchBeats(analyze(track).beats.map((b) => b.time), dropBeats, winFrom, winTo, TOL_S);
        const msg = JSON.stringify(m);
        expect(m.truthCount).toBe(16);
        expect(m.matched, msg).toBeGreaterThanOrEqual(14);
        expect(m.extra, msg).toBe(0);
        expect(m.minGap, msg).toBeGreaterThanOrEqual(period / 2);
      });

      it(`${label}: during the build, no confident (>= ${CONFIDENT}) frame is off by more than 1 BPM`, () => {
        const bad = analyze(track).bpmTimeline.filter(
          (p) => p.time >= buildStart && p.time < drop && p.confidence >= CONFIDENT && Math.abs(p.bpm - bpm) > 1,
        );
        expect(bad.slice(0, 3)).toEqual([]);
      });
    }
  }
});

describe('kickless breakdown (16 bars house, 16 bars pad + off-beat hats, 8 bars house; 128 BPM)', () => {
  const track = makeBreakdown();
  const period = 60 / 128;
  const { breakdownStart, kickReturn } = track.markers;
  const BREAKDOWN_TOL = 0.06;

  it('every detected beat in the breakdown is within 60 ms of a true beat (no drift to the off-beat)', () => {
    const det = analyze(track).beats.map((b) => b.time).filter((t) => t >= breakdownStart && t < kickReturn);
    const bad = det.filter((t) => nearestTrue(track, t) > BREAKDOWN_TOL).map((t) => `${t.toFixed(3)} (${(nearestTrue(track, t) * 1000).toFixed(0)} ms)`);
    expect(bad.slice(0, 5), `${bad.length}/${det.length} off`).toEqual([]);
  });

  it('keeps predicting beats through the breakdown: >= 90% of true breakdown beats have a detected beat within 60 ms', () => {
    const m = matchBeats(analyze(track).beats.map((b) => b.time), track.beats, breakdownStart, kickReturn - period / 2, BREAKDOWN_TOL);
    expect(m.matchedFraction, JSON.stringify(m)).toBeGreaterThanOrEqual(0.9);
  });

  it('from 1 bar after the kick returns: >= 95% frames 128 +-1, >= 90% beats within 20 ms, extras <= 10%, gaps >= half a period', () => {
    const from = kickReturn + 4 * period;
    const to = track.duration - 0.5;
    const r = analyze(track);
    expect(bpmFractionWithin(r.bpmTimeline, from, track.duration, () => 128)).toBeGreaterThanOrEqual(0.95);
    const m = matchBeats(r.beats.map((b) => b.time), track.beats, from, to, TOL_S);
    const msg = JSON.stringify(m);
    expect(m.matchedFraction, msg).toBeGreaterThanOrEqual(0.9);
    expect(m.extra, msg).toBeLessThanOrEqual(0.1 * m.truthCount);
    expect(m.minGap, msg).toBeGreaterThanOrEqual(period / 2);
  });
});
