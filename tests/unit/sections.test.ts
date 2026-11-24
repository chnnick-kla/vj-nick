// Section detector (PLAN.md "How buildups and drops are detected" + "Testing approach").
//
// Requirements encoded here:
// - calm groove before a build is labelled calm; the build is labelled build (some detection latency
//   allowed: build by mid-build at the latest, never drop/breakdown before the drop).
// - Drop: labelled within ~1 beat after the true drop; dropTime snapped to the true downbeat (<= 20 ms).
// - Breakdown (kickless, low energy): never build; most of it labelled breakdown. When the kick returns
//   after a breakdown of 4+ bars it is a drop on the return's downbeat (SSME data: most kick returns after a
//   long breakdown are labelled drops); after a short one it is calm.
// - Hysteresis / minimum time per section: no flicker (count label changes).
// - buildProgress rises from ~0 to ~1 during a build and never decreases inside it.
// - Silence / noise / steady grooves: stay calm, no drop.

import { describe, expect, it } from 'vitest';
import { analyzePcm, type OfflineResult } from '../../src/audio/offline.ts';
import { throughMic, type MicOptions } from '../synth/mic.ts';
import { GROOVES, makeBreakdown, makeBuildDrop, makeNoTempo, makeTrack, type SynthTrack } from '../synth/tracks.ts';

const CLEAN_DOWNBEAT_TOL_S = 0.02;
/**
 * Through a simulated mic the detected beats themselves sit ~20 ms after the source onsets (the
 * 4th-order high-pass and reverb delay the kick's attack), so the drop snap gets the same slack.
 */
const MIC_DOWNBEAT_TOL_S = 0.03;
/** Same harsh mic as beat-confidence.test.ts. */
const BAD_MIC: MicOptions = { highpassHz: 200, rt60: 0.8, wet: 0.5, noise: 0.2 };
/** mic.ts defaults: laptop mic (150 Hz high-pass, 0.6 s reverb, light noise). */
const LAPTOP_MIC: MicOptions = {};

const cache = new Map<string, OfflineResult>();
function analyze(key: string, track: SynthTrack, mic?: MicOptions): OfflineResult {
  let r = cache.get(key);
  if (!r) cache.set(key, (r = analyzePcm(mic ? throughMic(track.pcm, track.sampleRate, mic) : track.pcm, track.sampleRate)));
  return r;
}
type Entry = OfflineResult['sectionTimeline'][number];
const between = (r: OfflineResult, from: number, to: number) => r.sectionTimeline.filter((p) => p.time >= from && p.time < to);
/** Label runs, for failure messages: "calm@0.00 build@8.12 ...". */
function runs(tl: Entry[]): string {
  const out: string[] = [];
  let prev = '';
  for (const p of tl) if (p.section !== prev) out.push(`${(prev = p.section)}@${p.time.toFixed(2)}`);
  return out.join(' ');
}
function changes(tl: Entry[]): number {
  let n = 0;
  for (let i = 1; i < tl.length; i++) if (tl[i].section !== tl[i - 1].section) n++;
  return n;
}

function buildDropSuite(label: string, key: string, track: SynthTrack, bpm: number, mic?: MicOptions) {
  const DOWNBEAT_TOL_S = mic ? MIC_DOWNBEAT_TOL_S : CLEAN_DOWNBEAT_TOL_S;
  const period = 60 / bpm;
  const { buildStart, drop } = track.markers;
  const midBuild = (buildStart + drop) / 2;
  const r = () => analyze(key, track, mic);

  describe(label, () => {
    it('groove before the build is labelled calm', () => {
      const win = between(r(), 0, buildStart);
      const bad = win.filter((p) => p.section !== 'calm');
      expect(bad.length, runs(r().sectionTimeline)).toBe(0);
    });

    it('build is labelled build by mid-build; before that only calm or build (latency allowed)', () => {
      const early = between(r(), buildStart, midBuild).filter((p) => p.section !== 'calm' && p.section !== 'build');
      expect(early.length, `early-build frames with drop/breakdown; ${runs(r().sectionTimeline)}`).toBe(0);
      const late = between(r(), midBuild, drop).filter((p) => p.section !== 'build');
      expect(late.length, `second-half frames not labelled build; ${runs(r().sectionTimeline)}`).toBe(0);
    });

    it('drop is labelled within 1 beat after the true drop and holds for the drop bars', () => {
      const tl = r().sectionTimeline;
      const first = tl.find((p) => p.section === 'drop');
      expect(first, runs(tl)).toBeDefined();
      expect(first!.time, runs(tl)).toBeGreaterThanOrEqual(drop - period / 2);
      expect(first!.time, runs(tl)).toBeLessThanOrEqual(drop + period + 0.02);
      const bad = between(r(), drop + period + 0.02, track.duration - 0.5).filter((p) => p.section !== 'drop');
      expect(bad.length, runs(tl)).toBe(0);
    });

    it('dropTime and sectionStart are within 20 ms of the true downbeat; exactly one drop', () => {
      const tl = r().sectionTimeline;
      const dropTimes = [...new Set(tl.map((p) => p.dropTime).filter((t) => t >= 0))];
      expect(dropTimes.length, `drop times ${dropTimes.map((t) => t.toFixed(3))}`).toBe(1);
      expect(Math.abs(dropTimes[0] - drop), `dropTime ${dropTimes[0].toFixed(4)} vs true ${drop.toFixed(4)}`).toBeLessThanOrEqual(DOWNBEAT_TOL_S);
      const first = tl.find((p) => p.section === 'drop')!;
      expect(Math.abs(first.sectionStart - drop)).toBeLessThanOrEqual(DOWNBEAT_TOL_S);
      expect(first.downbeatIndex).toBeGreaterThanOrEqual(0);
    });

    it('downbeatIndex names a detected beat at the drop downbeat', () => {
      const res = r();
      const first = res.sectionTimeline.find((p) => p.section === 'drop');
      expect(first).toBeDefined();
      const b = res.beats.find((x) => x.index === first!.downbeatIndex);
      expect(b, `no detected beat with index ${first!.downbeatIndex}`).toBeDefined();
      expect(Math.abs(b!.time - drop)).toBeLessThanOrEqual(DOWNBEAT_TOL_S);
    });

    it('no flicker: exactly calm -> build -> drop (2 label changes)', () => {
      const tl = r().sectionTimeline;
      expect(changes(tl), runs(tl)).toBe(2);
    });

    it('buildProgress rises from ~0 to ~1 and never decreases inside the build; 0 outside builds', () => {
      const tl = r().sectionTimeline;
      const build = tl.filter((p) => p.section === 'build');
      expect(build.length).toBeGreaterThan(0);
      let decreases = 0;
      for (let i = 1; i < build.length; i++) if (build[i].buildProgress < build[i - 1].buildProgress - 1e-9) decreases++;
      expect(decreases).toBe(0);
      expect(build[0].buildProgress, 'progress at first build frame').toBeLessThanOrEqual(0.35);
      expect(build[build.length - 1].buildProgress, 'progress at last build frame').toBeGreaterThanOrEqual(0.9);
      for (const p of build) expect(p.buildProgress).toBeLessThanOrEqual(1);
      // Roughly tracks position in the build: at mid-build it is neither ~0 nor already ~1.
      const atMid = build.find((p) => p.time >= midBuild)!;
      expect(atMid.buildProgress, 'progress at mid-build').toBeGreaterThan(0.2);
      const outside = tl.filter((p) => p.section !== 'build' && p.buildProgress !== 0);
      expect(outside.length).toBe(0);
    });
  });
}

describe('build -> drop (clean)', () => {
  const configs = [
    { bpm: 128, buildBars: 8 },
    { bpm: 128, buildBars: 16 },
    { bpm: 140, buildBars: 8 },
    { bpm: 140, buildBars: 16 },
    { bpm: 150, buildBars: 8 },
  ];
  for (const { bpm, buildBars } of configs) {
    for (const seed of [3, 4]) {
      const track = makeBuildDrop({ bpm, buildBars, dropBars: 6, seed });
      buildDropSuite(`${bpm} BPM, ${buildBars}-bar build, seed ${seed}`, `bd/${bpm}/${buildBars}/${seed}`, track, bpm);
    }
  }
});

// PLAN.md Verification: "Switch to mic input ... Check that BPM and drops still track".
describe('build -> drop through a simulated mic', () => {
  const track = makeBuildDrop({ bpm: 128, buildBars: 8, dropBars: 6, seed: 3 });
  buildDropSuite('128 BPM, 8-bar build, laptop mic (mic.ts defaults)', 'bdmic/laptop', track, 128, LAPTOP_MIC);
});

// The bad mic buries the kick (sub, kick flux and kick presence read the same in groove and build;
// the beat tracker sees it as kickless too). Structure can't be heard there, so the requirement is
// to fail safe: no invented builds or drops (no drop cut, no drop strobe), and no flicker.
describe('bad mic (200 Hz high-pass, reverb, noise 0.2): fails safe', () => {
  for (const [name, track] of [['build-drop 128', makeBuildDrop({ bpm: 128, buildBars: 8, dropBars: 6, seed: 3 })], ['breakdown 128', makeBreakdown()]] as const) {
    it(`${name}: no drop and at most 2 label changes`, () => {
      const tl = analyze(`bad/${name}`, track, BAD_MIC).sectionTimeline;
      expect(tl.filter((p) => p.section === 'drop').length, runs(tl)).toBe(0);
      expect(changes(tl), runs(tl)).toBeLessThanOrEqual(2);
    });
  }
});

function breakdownSuite(label: string, key: string, track: SynthTrack, bpm: number, mic?: MicOptions) {
  const bar = (4 * 60) / bpm;
  const { breakdownStart, kickReturn } = track.markers;
  const r = () => analyze(key, track, mic);
  const tol = mic ? MIC_DOWNBEAT_TOL_S : CLEAN_DOWNBEAT_TOL_S;
  describe(label, () => {
    it('never labels build; no drop before the kick returns', () => {
      const tl = r().sectionTimeline;
      expect(tl.filter((p) => p.section === 'build').length, runs(tl)).toBe(0);
      expect(tl.filter((p) => p.time < kickReturn && (p.section === 'drop' || p.dropTime !== -1)).length, runs(tl)).toBe(0);
    });
    it('the kick returning after the long breakdown is one drop, on its downbeat, found via the breakdown', () => {
      const tl = r().sectionTimeline;
      const drops = [...new Set(tl.map((p) => p.dropTime).filter((t) => t >= 0))];
      expect(drops, runs(tl)).toHaveLength(1);
      expect(Math.abs(drops[0] - kickReturn)).toBeLessThanOrEqual(tol);
      expect(tl[tl.length - 1].dropVia).toBe('breakdown');
    });
    it('intro groove is calm', () => {
      expect(between(r(), 0, breakdownStart).filter((p) => p.section !== 'calm').length, runs(r().sectionTimeline)).toBe(0);
    });
    it('>= 75% of the kickless section is labelled breakdown', () => {
      const win = between(r(), breakdownStart, kickReturn);
      const frac = win.filter((p) => p.section === 'breakdown').length / win.length;
      expect(frac, runs(r().sectionTimeline)).toBeGreaterThanOrEqual(0.75);
    });
    it('labelled drop within 1 bar of the kick returning, and stays there', () => {
      const win = between(r(), kickReturn + bar, track.duration);
      expect(win.length).toBeGreaterThan(0);
      expect(win.filter((p) => p.section !== 'drop').length, runs(r().sectionTimeline)).toBe(0);
    });
    it('no flicker: calm -> breakdown -> drop (2 label changes)', () => {
      const tl = r().sectionTimeline;
      expect(changes(tl), runs(tl)).toBe(2);
    });
  });
}

describe('short kickless break (3 bars): the kick returning is not a drop', () => {
  const track = makeBreakdown({ breakdownBars: 3, seed: 9 });
  it('no drop anywhere; calm again after the kick returns', () => {
    const tl = analyze('bk/short', track).sectionTimeline;
    expect(tl.filter((p) => p.section === 'drop' || p.dropTime !== -1).length, runs(tl)).toBe(0);
    const bar = (4 * 60) / 128;
    expect(between(analyze('bk/short', track), track.markers.kickReturn + bar, track.duration).every((p) => p.section === 'calm')).toBe(true);
  });
});

describe('kickless breakdown', () => {
  breakdownSuite('128 BPM, seed 5', 'bk/128/5', makeBreakdown(), 128);
  breakdownSuite('140 BPM, seed 6', 'bk/140/6', makeBreakdown({ bpm: 140, seed: 6 }), 140);
  breakdownSuite('128 BPM, laptop mic', 'bkmic/laptop', makeBreakdown(), 128, LAPTOP_MIC);
});

describe('no structure: stays calm, no drop', () => {
  const cases: [string, SynthTrack][] = [
    ['silence', makeNoTempo('silence', 30)],
    ['white noise', makeNoTempo('noise', 30)],
    ['steady 128 house groove', makeTrack({ name: 'house', duration: 60, tempo: [{ bpm: 128 }], groove: GROOVES.house })],
    ['steady 140 half-time groove', makeTrack({ name: 'half', duration: 60, tempo: [{ bpm: 140 }], groove: GROOVES.halfTime })],
    ['steady 140 dubstep groove', makeTrack({ name: 'dub', duration: 60, tempo: [{ bpm: 140 }], groove: GROOVES.dubstep })],
  ];
  for (const [name, track] of cases) {
    it(`${name}: every frame calm, buildProgress 0, dropTime -1`, () => {
      const tl = analyze(`none/${name}`, track).sectionTimeline;
      expect(tl.length).toBeGreaterThan(0);
      expect(tl.filter((p) => p.section !== 'calm').length, runs(tl)).toBe(0);
      expect(tl.every((p) => p.buildProgress === 0 && p.dropTime === -1)).toBe(true);
    });
  }
});

// Build anatomy (PLAN.md "Build anatomy"): builds sit on 8/16-bar phrases, the snare roll doubles in
// halving stages toward the drop, and many builds end with a 1-4 beat break.
describe('build anatomy: phrase prediction, roll stages, pre-drop break', () => {
  const BAR = (4 * 60) / 128;
  /**
   * The build is dated from the kick's exit snapped to a beat: up to a beat off on real tracks (some
   * drop the kick on beat 4 before the phrase line), and the tempo estimate drifts a little in builds.
   */
  const EXPECT_TOL_S = 60 / 128 + 0.03;

  it('8-bar build: expectedDrop within a beat of the real drop, before the drop arrives', () => {
    const t = makeBuildDrop();
    const build = analyze('build-drop', t).sectionTimeline.filter((p) => p.section === 'build');
    const expected = build.map((p) => p.expectedDrop);
    expect(Math.min(...expected)).toBeGreaterThan(0);
    for (const e of expected) expect(Math.abs(e - t.markers.drop)).toBeLessThanOrEqual(EXPECT_TOL_S);
  });

  it('roll stages climb 1 -> 2 -> 4 -> 8 and never step down within an 8-bar build', () => {
    const t = makeBuildDrop();
    const build = analyze('build-drop', t).sectionTimeline.filter((p) => p.section === 'build');
    const seen: number[] = [];
    for (const p of build) if (seen[seen.length - 1] !== p.rollRate) seen.push(p.rollRate);
    expect(seen).toEqual([1, 2, 4, 8]);
    // The 32nds stage is the last bar (one beat of slack for the start estimate).
    const first8 = build.find((p) => p.rollRate === 8)!;
    expect(Math.abs(first8.time - (t.markers.drop - BAR))).toBeLessThanOrEqual(EXPECT_TOL_S + 0.05);
  });

  it('16-bar build: the prediction moves from 8 to 16 bars, then the next build expects 16', () => {
    // Two builds: the first teaches the detector this song's build length.
    const a = makeBuildDrop({ buildBars: 16, dropBars: 8 });
    const pcm = new Float32Array(a.pcm.length * 2);
    pcm.set(a.pcm);
    pcm.set(a.pcm, a.pcm.length);
    const second = a.pcm.length / a.sampleRate;
    const tl = analyzePcm(pcm, a.sampleRate).sectionTimeline;
    const build1 = tl.filter((p) => p.section === 'build' && p.time < second);
    expect(build1[build1.length - 1].expectedDrop).toBeCloseTo(a.markers.drop, 0);
    const build2 = tl.filter((p) => p.section === 'build' && p.time > second);
    expect(build2.length).toBeGreaterThan(0);
    for (const p of build2) expect(Math.abs(p.expectedDrop - (second + a.markers.drop))).toBeLessThanOrEqual(EXPECT_TOL_S);
  });

  for (const breakBeats of [1, 2, 4]) {
    for (const mic of [undefined, LAPTOP_MIC]) {
      it(`${breakBeats}-beat break${mic ? ' (laptop mic)' : ''}: gap within half a beat of the break, still drops on time`, () => {
        const t = makeBuildDrop({ breakBeats });
        const r = analyze(`break-${breakBeats}-${mic ? 'mic' : 'clean'}`, t, mic);
        const tl = r.sectionTimeline;
        const firstGap = tl.find((p) => p.gap);
        expect(firstGap, runs(tl)).toBeDefined();
        expect(firstGap!.time - t.markers.breakStart).toBeGreaterThanOrEqual(0);
        // (through the mic, reverb tails delay it)
        expect(firstGap!.time - t.markers.breakStart).toBeLessThanOrEqual((mic ? 0.75 : 0.5) * (60 / 128) + 0.05);
        expect(firstGap!.rollRate).toBe(0);
        // No gap before the break; the gap holds until the drop.
        expect(tl.filter((p) => p.gap && p.time < t.markers.breakStart)).toHaveLength(0);
        const drop = tl.find((p) => p.section === 'drop')!;
        expect(Math.abs(drop.dropTime - t.markers.drop)).toBeLessThanOrEqual(mic ? MIC_DOWNBEAT_TOL_S : CLEAN_DOWNBEAT_TOL_S);
        expect(tl.filter((p) => p.gap && p.section !== 'build')).toHaveLength(0);
      });
    }
  }

  it('no break: gap never fires (the roll getting louder is not a break)', () => {
    const tl = analyze('build-drop', makeBuildDrop()).sectionTimeline;
    expect(tl.filter((p) => p.gap)).toHaveLength(0);
  });

  it('outside builds: rollRate 0, expectedDrop -1, gap false', () => {
    const tl = analyze('build-drop', makeBuildDrop()).sectionTimeline;
    const bad = tl.filter((p) => p.section !== 'build' && (p.rollRate !== 0 || p.expectedDrop !== -1 || p.gap));
    expect(bad).toHaveLength(0);
  });
});
