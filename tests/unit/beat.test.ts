// Beat tracker tests from PLAN.md "Testing approach".
//
// Pass criteria (shared, see checkTempo / checkBeats):
// - BPM: after LOCK_IN (8 s of audio), >= 95% of bpmTimeline frames within +-1 BPM of truth.
// - Beats: in [LOCK_IN, duration - 0.5 s], >= 90% of ground-truth beats have a detected beat
//   within 20 ms, detected beats farther than 20 ms from every true beat are <= 10% of the
//   true-beat count, and no two detected beats are closer than half a beat period.
// Ground truth beat time = onset sample of the kick (or of the grid point when there is no kick).

import { describe, expect, it } from 'vitest';
import { BeatTracker } from '../../src/audio/beat.ts';
import { FeatureExtractor } from '../../src/audio/features.ts';
import { analyzePcm, type OfflineResult } from '../../src/audio/offline.ts';
import { bpmFractionWithin, matchBeats } from '../synth/eval.ts';
import { GROOVES, bpmAt, makeNoTempo, makeTrack, type SynthTrack } from '../synth/tracks.ts';

const LOCK_IN = 8;
const TOL_S = 0.02;
const CONFIDENT = 0.5;

const cache = new Map<SynthTrack, OfflineResult>();
function analyze(track: SynthTrack): OfflineResult {
  let r = cache.get(track);
  if (!r) {
    r = analyzePcm(track.pcm, track.sampleRate);
    cache.set(track, r);
  }
  return r;
}

function checkTempo(track: SynthTrack, from = LOCK_IN, to = track.duration) {
  const r = analyze(track);
  const frac = bpmFractionWithin(r.bpmTimeline, from, to, (t) => bpmAt(track, t));
  const last = r.bpmTimeline[r.bpmTimeline.length - 1];
  expect(frac, `${track.name}: fraction of frames within +-1 BPM in [${from}, ${to}] (last bpm ${last?.bpm})`).toBeGreaterThanOrEqual(0.95);
}

function checkBeats(track: SynthTrack, from = LOCK_IN, to = track.duration - 0.5) {
  const r = analyze(track);
  const m = matchBeats(
    r.beats.map((b) => b.time),
    track.beats,
    from,
    to,
    TOL_S,
  );
  const period = 60 / bpmAt(track, to);
  const msg = `${track.name}: ${JSON.stringify(m)}`;
  expect(m.truthCount).toBeGreaterThan(0);
  expect(m.matchedFraction, msg).toBeGreaterThanOrEqual(0.9);
  expect(m.extra, msg).toBeLessThanOrEqual(0.1 * m.truthCount);
  expect(m.minGap, msg).toBeGreaterThanOrEqual(0.5 * period);
}

function checkConfident(track: SynthTrack, from = LOCK_IN) {
  const win = analyze(track).bpmTimeline.filter((p) => p.time >= from);
  const frac = win.filter((p) => p.confidence >= CONFIDENT).length / win.length;
  expect(frac, `${track.name}: fraction of frames with confidence >= ${CONFIDENT}`).toBeGreaterThanOrEqual(0.9);
}

const tracks = {
  kick128: makeTrack({ name: 'kick128', duration: 20, tempo: [{ bpm: 128 }], groove: GROOVES.kickOnly }),
  kick128at44k: makeTrack({ name: 'kick128@44.1k', sampleRate: 44100, duration: 20, tempo: [{ bpm: 128 }], groove: GROOVES.kickOnly }),
  noisy128: makeTrack({ name: 'kick+hats+noise 128', duration: 20, tempo: [{ bpm: 128 }], groove: GROOVES.kickHats, noise: 0.08, seed: 11 }),
  house128: makeTrack({ name: 'house 128 (offbeat bass)', duration: 20, tempo: [{ bpm: 128 }], groove: GROOVES.house, noise: 0.05, seed: 12 }),
  house112: makeTrack({ name: 'kick+hats 112', duration: 20, tempo: [{ bpm: 112 }], groove: GROOVES.kickHats, seed: 13 }),
  house176: makeTrack({ name: 'kick+hats 176', duration: 20, tempo: [{ bpm: 176 }], groove: GROOVES.kickHats, seed: 14 }),
  halfTime140: makeTrack({ name: 'half-time 140', duration: 20, tempo: [{ bpm: 140 }], groove: GROOVES.halfTime, seed: 15 }),
  dubstep150: makeTrack({ name: 'dubstep-ish 150', duration: 20, tempo: [{ bpm: 150 }], groove: GROOVES.dubstep, seed: 16 }),
  dnb174: makeTrack({ name: 'dnb-ish 174', duration: 20, tempo: [{ bpm: 174 }], groove: GROOVES.dnb, seed: 17 }),
};

describe('BeatTracker via analyzePcm: steady tempos', () => {
  for (const track of Object.values(tracks)) {
    it(`${track.name}: BPM within +-1 after ${LOCK_IN} s`, () => checkTempo(track));
    it(`${track.name}: beats within ${TOL_S * 1000} ms after ${LOCK_IN} s`, () => checkBeats(track));
  }
  for (const track of [tracks.kick128, tracks.kick128at44k, tracks.noisy128]) {
    it(`${track.name}: confident (>= ${CONFIDENT}) on >= 90% of frames after ${LOCK_IN} s`, () => checkConfident(track));
  }

  it('half-time 140: beats 2 and 4 (no kick or snare on them) are still predicted, >= 90% within 20 ms', () => {
    const track = tracks.halfTime140;
    const det = analyze(track).beats.map((b) => b.time);
    const emptyBeats = track.beats.filter((_, i) => i % 4 === 1 || i % 4 === 3);
    const m = matchBeats(det, emptyBeats, LOCK_IN, track.duration - 0.5, TOL_S);
    expect(m.matchedFraction, JSON.stringify(m)).toBeGreaterThanOrEqual(0.9);
  });

  it('beat events: indices count up by 1 from 0, times increase, bpm field matches after lock-in', () => {
    const r = analyze(tracks.kick128);
    expect(r.beats.length).toBeGreaterThan(0);
    expect(r.frameRate).toBeCloseTo(48000 / 512, 6);
    expect(r.bpmTimeline.length).toBe(r.features.length);
    r.beats.forEach((b, i) => {
      if (i === 0) expect(b.index).toBe(0);
      else {
        expect(b.index).toBe(r.beats[i - 1].index + 1);
        expect(b.time).toBeGreaterThan(r.beats[i - 1].time);
      }
      if (b.time >= LOCK_IN) expect(Math.abs(b.bpm - 128)).toBeLessThanOrEqual(1);
    });
  });
});

describe('BeatTracker via analyzePcm: tempo change 124 -> 130', () => {
  // 32 beats at 124 (change at ~15.7 s), then 130 to 32 s.
  const track = makeTrack({ name: '124->130', duration: 32, tempo: [{ bpm: 124, beats: 32 }, { bpm: 130 }], groove: GROOVES.kickHats, seed: 21 });
  const change = track.tempo[1].time;
  const FOLLOW_S = 6; // must follow the new tempo within 6 s (~13 beats)

  it('reads 124 before the change', () => checkTempo(track, LOCK_IN, change));
  it(`reads 130 within ${FOLLOW_S} s of the change and stays there`, () => checkTempo(track, change + FOLLOW_S));
  it(`beats within ${TOL_S * 1000} ms from ${FOLLOW_S} s after the change`, () => checkBeats(track, change + FOLLOW_S));
  it('beats within 20 ms before the change', () => checkBeats(track, LOCK_IN, change - 0.1));
});

describe('BeatTracker: no tempo present', () => {
  it('silence: no beats and never a confident BPM', () => {
    const r = analyze(makeNoTempo('silence', 10));
    expect(r.beats.length).toBe(0);
    for (const p of r.bpmTimeline) expect(p.bpm === 0 || p.confidence < CONFIDENT, `t=${p.time} bpm=${p.bpm} conf=${p.confidence}`).toBe(true);
  });

  it('white noise: never a confident BPM', () => {
    const r = analyze(makeNoTempo('noise', 15));
    const bad = r.bpmTimeline.filter((p) => p.bpm !== 0 && p.confidence >= CONFIDENT);
    expect(bad.slice(0, 3)).toEqual([]);
  });
});

describe('BeatTracker streaming API', () => {
  it('starts unlocked', () => {
    const s = new BeatTracker({ frameRate: 48000 / 512 }).state();
    expect(s.bpm).toBe(0);
    expect(s.confidence).toBe(0);
  });

  it('state() after 20 s of 128 BPM fed in 128-sample blocks: bpm +-1, phases consistent with ground truth', () => {
    const track = tracks.kick128;
    const fx = new FeatureExtractor(track.sampleRate);
    const bt = new BeatTracker({ frameRate: fx.frameRate });
    let now = 0;
    for (let pos = 0; pos < track.pcm.length; pos += 128) {
      for (const f of fx.push(track.pcm.subarray(pos, pos + 128))) {
        bt.process(f);
        now = f.time;
      }
    }
    const s = bt.state();
    expect(Math.abs(s.bpm - 128)).toBeLessThanOrEqual(1);
    expect(s.confidence).toBeGreaterThanOrEqual(CONFIDENT);
    for (const ph of [s.beatPhase, s.barPhase]) {
      expect(ph).toBeGreaterThanOrEqual(0);
      expect(ph).toBeLessThan(1);
    }
    const period = 60 / 128;
    const lastTrue = Math.max(...track.beats.filter((b) => b <= now));
    const truePhase = (now - lastTrue) / period;
    const circ = (a: number, b: number) => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));
    // 0.1 of a beat ~= 47 ms: the 20 ms beat tolerance plus the frame step.
    expect(circ(s.beatPhase, truePhase), `beatPhase ${s.beatPhase} vs truth ${truePhase}`).toBeLessThanOrEqual(0.1);
    expect(circ((s.barPhase * 4) % 1, s.beatPhase)).toBeLessThanOrEqual(0.05);
    const nearestTrue = Math.min(...track.beats.map((b) => Math.abs(b - s.lastBeatTime)));
    expect(nearestTrue, `lastBeatTime ${s.lastBeatTime}`).toBeLessThanOrEqual(TOL_S + 1e-9);
  });
});
