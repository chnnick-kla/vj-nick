// Section detector stage cases, driven frame by frame with hand-made features (PLAN.md Phase 9):
// - Stage bug 4a: a rejected drop (a weak kick-in mid-build) must not collapse the build to calm.
// - Stage bug 4b: a second drop starts its own section (sectionStart = its downbeat).
// - Warm-up and new-track guard, gain changes, dropConfidence tiers.
// The beat clock is a perfect 128 BPM grid, so only the section logic is under test.

import { describe, expect, it } from 'vitest';
import { SectionDetector, type SectionState } from '../../src/audio/sections.ts';
import type { BeatState, Feature } from '../../src/audio/types.ts';

const FR = 48000 / 512;
const BPM = 128;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
/** First beat (s). Not at 0: the first frames would read one kick as the whole groove level. */
const OFFSET = 0.1;

interface Level {
  /** Sub (20-60 Hz) on the kick (first 30 ms of each beat) and between kicks. */
  kick: number;
  floor: number;
  high?: number;
  rms?: number;
  /** Bass and mid bands (spectral tilt), default: follow the sub / constant. */
  bass?: number;
  mid?: number;
}

/** Feeds a detector with sections of hand-made features on a perfect 128 BPM grid. */
class Rig {
  readonly sd = new SectionDetector(FR);
  t = 0;
  frame = 0;
  /** Input gain (a fader or the Gain slider): scales every band and the RMS. */
  gain = 1;
  readonly tl: ({ time: number } & SectionState)[] = [];

  run(bars: number, level: (t: number) => Level) {
    const end = this.t + bars * BAR;
    while (this.t < end - 1e-9) {
      this.frame++;
      this.t = this.frame / FR;
      const l = level(this.t);
      const inBeat = (this.t - OFFSET + BEAT) % BEAT;
      const g = this.gain;
      const sub = g * (inBeat < 0.03 ? l.kick : l.floor);
      const f: Feature = {
        time: this.t,
        bands: { sub, bass: g * (l.bass ?? sub / g), mid: g * (l.mid ?? 0.05), high: g * (l.high ?? 0.02) },
        lowFlux: 0, kickFlux: 0, flux: l.high ?? 0.02,
        rms: g * (l.rms ?? 0.1), peak: 0.5,
        spectrum: new Float32Array(0),
      };
      const index = Math.floor((this.t - OFFSET) / BEAT);
      const beat: BeatState = {
        bpm: BPM, confidence: 0.8, beatConfidence: 0.8, beatPhase: inBeat / BEAT, barPhase: 0,
        beatIndex: index, lastBeatTime: OFFSET + index * BEAT, kickPresence: 3,
      };
      this.tl.push({ time: this.t, ...this.sd.process(f, beat) });
    }
    return this;
  }

  between(a: number, b: number) {
    return this.tl.filter((p) => p.time >= a && p.time < b);
  }

  drops() {
    const out: ({ time: number } & SectionState)[] = [];
    for (const p of this.tl) if (p.dropTime >= 0 && p.dropTime !== out.at(-1)?.dropTime) out.push(p);
    return out;
  }
}

const groove: Level = { kick: 1, floor: 0.2 };
/** Kickless build: the sub gone, the highs rising over `bars` from `t0`. */
const build = (t0: number, bars: number) => (t: number): Level => ({ kick: 0.01, floor: 0.01, high: 0.02 * Math.pow(2, (3 * (t - t0)) / (bars * BAR)) });
/** The low end pulled back for a bar, then a 2-beat sub gap: the short-gap route's pre-drop shape. */
const pullBack: Level = { kick: 0.05, floor: 0.05 };
const gap: Level = { kick: 0, floor: 0 };

describe('stage bug 4a: a rejected drop keeps the build', () => {
  it('a weak kick-in mid-build holds the build; the real drop still lands, out of the build', () => {
    const r = new Rig().run(20, () => groove);
    const t0 = r.t;
    const b = build(t0, 9);
    r.run(4, b);
    expect(r.tl.at(-1)!.section).toBe('build');
    const kickIn = r.t;
    r.run(0.25, () => ({ kick: 0.35, floor: 0.35, high: b(r.t).high })); // 1 beat, weak (< 0.45 of the track's kicks)
    r.run(4.75, b);
    const dropAt = r.t;
    r.run(8, () => groove);
    const during = r.between(kickIn, dropAt);
    expect(during.filter((p) => p.section !== 'build').length).toBe(0);
    for (let i = 1; i < during.length; i++) expect(during[i].buildProgress).toBeGreaterThanOrEqual(during[i - 1].buildProgress);
    const drops = r.drops();
    expect(drops.length).toBe(1);
    expect(Math.abs(drops[0].dropTime - dropAt)).toBeLessThan(BEAT);
    expect(drops[0].dropVia).toBe('build');
  });

  it('a kick that comes back without a drop and stays: calm within 3 bars', () => {
    const r = new Rig().run(20, () => groove);
    r.run(4, build(r.t, 8));
    const back = r.t;
    r.run(8, () => ({ kick: 0.35, floor: 0.35 }));
    expect(r.drops().length).toBe(0);
    expect(r.between(back + 3 * BAR, r.t).every((p) => p.section === 'calm')).toBe(true);
  });
});

describe('stage bug 4b: a second drop starts its own section', () => {
  it('drop -> 20 bars -> short-gap drop: sectionStart is the second drop, and the drop runs 32 bars from it', () => {
    const r = new Rig().run(20, () => groove);
    const shortGapDrop = () => {
      r.run(1, () => pullBack);
      r.run(0.5, () => gap);
      const at = r.t;
      r.run(1, () => groove);
      return at;
    };
    shortGapDrop();
    r.run(20, () => groove);
    const second = shortGapDrop();
    r.run(36, () => groove);
    const drops = r.drops();
    expect(drops.length).toBe(2);
    expect(drops[1].dropVia).toBe('gap');
    expect(Math.abs(drops[1].dropTime - second)).toBeLessThan(BEAT);
    expect(drops[1].sectionStart).toBe(drops[1].dropTime);
    // Still a drop 30 bars after the second drop (the first drop's 32 bars ran out long before).
    expect(r.between(second + 2 * BAR, second + 30 * BAR).every((p) => p.section === 'drop')).toBe(true);
    expect(r.between(second + 33 * BAR, r.t).every((p) => p.section === 'calm')).toBe(true);
  });
});

describe('a gain change is not a drop', () => {
  for (const told of [true, false]) {
    it(`a 6-bar -12 dB dip and back${told ? ' on the Gain slider (the worklet is told)' : ' on a mixer fader (nobody tells us)'}: no drop`, () => {
      const r = new Rig().run(24, () => groove);
      r.gain = 0.25;
      if (told) r.sd.gainChanged(1, 0.25);
      r.run(6, () => groove);
      r.gain = 1;
      if (told) r.sd.gainChanged(0.25, 1);
      r.run(8, () => groove);
      expect(r.drops().length).toBe(0);
      if (told) expect(r.tl.every((p) => p.section === 'calm')).toBe(true);
    });
  }
});
