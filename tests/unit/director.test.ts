// Director (PLAN.md Architecture: "picks scenes and palettes, changes them on 16/32-beat phrase
// boundaries"; "How the visuals use it": on the drop the scene cuts on the downbeat, a full flash
// fires, palette and scene change, and the visuals go to maximum intensity; Phase 4: scene lock).
//
// MusicState is built by hand with an exact beat clock (60 fps).

import { describe, expect, it } from 'vitest';
import { Director, type DirectorFrame } from '../../src/director/director.ts';
import type { MusicState, Section } from '../../src/state/musicState.ts';
import { palettesFor } from '../../src/visuals/palettes.ts';
import { mulberry32 } from '../synth/voices.ts';

const FPS = 60;
const SCENES = 4;

function baseState(): MusicState {
  return {
    time: 0, bpm: 128, confidence: 1, beatConfidence: 1, beatPhase: 0, barPhase: 0, beatIndex: -1, lastBeatTime: 0,
    bands: { sub: 0, bass: 0, mid: 0, high: 0 }, levels: { sub: 0.5, bass: 0.5, mid: 0.5, high: 0.5 },
    energy: 0.8, beatPulse: 0, section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, dropConfidence: 1, downbeatIndex: -1, rollRate: 0, expectedDrop: -1, gap: false,
    kickPresence: 3, spectrum: new Float32Array(64),
  };
}

interface Seg {
  section: Section;
  /** Start time of the segment (s). */
  at: number;
  /** For drops: when the detector reports it (default: the downbeat itself). */
  noticeDelay?: number;
}

interface Step {
  t: number;
  /** Absolute tracker beat index at t, and whether t is the first frame of that beat. */
  beat: number;
  firstOfBeat: boolean;
  /** Beat index the bars/phrases count from (last drop's downbeat, else 0). */
  anchor: number;
  section: Section;
  f: DirectorFrame;
}

/**
 * Runs a director over segments at `bpm` (beats on offset + k*period; the tracker's beat 0 is at
 * `offset`). Drop segments set dropTime / downbeatIndex to their start beat once noticed.
 */
function run(d: Director, segs: Seg[], duration: number, opts: { bpm?: number; offset?: number; dropConfidence?: number } = {}): Step[] {
  const bpm = opts.bpm ?? 128;
  const period = 60 / bpm;
  const offset = opts.offset ?? 0.3;
  const s = baseState();
  s.bpm = bpm;
  s.dropConfidence = opts.dropConfidence ?? 1;
  const out: Step[] = [];
  let prevBeat = -2;
  let dropTime = -1, downbeat = -1, sectionStart = 0;
  let section: Section = 'calm';
  for (let i = 0; i < Math.round(duration * FPS); i++) {
    const t = i / FPS;
    const since = t - offset;
    const beat = since >= 0 ? Math.floor(since / period + 1e-9) : -1;
    s.time = t;
    s.beatIndex = beat;
    s.lastBeatTime = beat >= 0 ? offset + beat * period : 0;
    s.beatPhase = beat >= 0 ? (since / period) % 1 : 0;
    // Current segment (a drop only takes effect once the detector has noticed it).
    for (const g of segs) {
      const start = g.at;
      if (t < start) continue;
      if (g.section === 'drop') {
        if (t < start + (g.noticeDelay ?? 0)) continue;
        if (dropTime !== start) {
          dropTime = start;
          downbeat = Math.round((start - offset) / period);
        }
      }
      if (section !== g.section || sectionStart !== start) sectionStart = start;
      section = g.section;
    }
    s.section = section;
    s.sectionStart = sectionStart;
    s.dropTime = dropTime;
    s.downbeatIndex = downbeat;
    const anchor = downbeat >= 0 ? downbeat : 0;
    s.barPhase = beat >= 0 ? ((((beat - anchor) % 4) + 4) % 4 + s.beatPhase) / 4 : 0;
    const build = segs.find((g) => g.section === 'build' && t >= g.at);
    const next = build ? segs.find((g) => g.at > build.at) : undefined;
    s.buildProgress = section === 'build' && build && next ? Math.min(1, (t - build.at) / (next.at - build.at)) : 0;
    const f = d.update(s, 1 / FPS);
    out.push({ t, beat, firstOfBeat: beat !== prevBeat, anchor, section, f: { ...f } });
    prevBeat = beat;
  }
  return out;
}

const newDirector = (seed = 1, extra: Partial<ConstructorParameters<typeof Director>[0]> = {}) =>
  new Director({ sceneCount: SCENES, random: mulberry32(seed), ...extra });

const period = 60 / 128;
const bar = 4 * period;
const OFFSET = 0.3;
/** Time of tracker beat k. */
const beatAt = (k: number) => OFFSET + k * period;

/** Standard arrangement: 32 bars calm, 8 bars build, drop at beat 160 for 16 bars, 8 bars breakdown, 8 bars calm. */
function arrangement(noticeDelay = 0): { segs: Seg[]; drop: number; duration: number } {
  const drop = beatAt(160);
  const segs: Seg[] = [
    { section: 'calm', at: 0 },
    { section: 'build', at: beatAt(128) + 0.37 * period }, // detector labels sections mid-beat
    { section: 'drop', at: drop, noticeDelay },
    { section: 'breakdown', at: beatAt(224) + 0.61 * period },
    { section: 'calm', at: beatAt(256) + 0.2 * period },
  ];
  return { segs, drop, duration: beatAt(288) };
}

function changesOf(steps: Step[], key: 'sceneIndex' | 'paletteIndex') {
  const out: Step[] = [];
  for (let i = 1; i < steps.length; i++) if (steps[i].f[key] !== steps[i - 1].f[key]) out.push(steps[i]);
  return out;
}

describe('Director: drop', () => {
  for (const noticeDelay of [0, 0.25 * period, 0.9 * period]) {
    it(`cuts scene + palette with a full flash and max intensity on the drop (detector ${(noticeDelay * 1000).toFixed(0)} ms late)`, () => {
      const { segs, drop, duration } = arrangement(noticeDelay);
      const steps = run(newDirector(), segs, duration, { offset: OFFSET });
      const i = steps.findIndex((s) => s.t >= drop + noticeDelay - 1e-9);
      const before = steps[i - 1].f, at = steps[i].f;
      expect(at.cut, 'cut on the first frame the drop is known').toBe(true);
      expect(at.sceneIndex).not.toBe(before.sceneIndex);
      expect(at.paletteIndex).not.toBe(before.paletteIndex);
      expect(palettesFor('drop')).toContain(at.paletteIndex);
      expect(at.dropFlash, 'full flash at the drop').toBeGreaterThanOrEqual(0.8);
      expect(at.intensity, 'max intensity at the drop').toBeCloseTo(1, 3);
      // No cut is anticipated before the drop is known.
      expect(steps.slice(i - 30, i).some((s) => s.f.cut && s.f.dropFlash > 0)).toBe(false);
    });
  }

  it('dropConfidence tiers: high = cut + flash, mid = cut only, low = drop palette and a swell, no cut or flash', () => {
    const { segs, drop, duration } = arrangement();
    const at = (conf: number) => {
      const steps = run(newDirector(), segs, duration, { offset: OFFSET, dropConfidence: conf });
      const i = steps.findIndex((s) => s.t >= drop - 1e-9);
      const after = steps.slice(i, i + 30);
      return { before: steps[i - 1].f, at: steps[i].f, flash: Math.max(...after.map((s) => s.f.dropFlash)), later: steps[i + 30].f };
    };
    const high = at(0.9), mid = at(0.5), low = at(0.2);
    expect(high.at.cut).toBe(true);
    expect(high.flash).toBeGreaterThanOrEqual(0.8);
    expect(mid.at.cut).toBe(true);
    expect(mid.flash).toBe(0);
    expect(mid.at.intensity).toBeCloseTo(1, 3);
    expect(low.at.cut).toBe(false);
    expect(low.at.sceneIndex).toBe(low.before.sceneIndex);
    expect(low.flash).toBe(0);
    expect(palettesFor('drop')).toContain(low.at.paletteIndex);
    expect(low.later.intensity).toBeGreaterThan(0.95); // the swell (the build already rose toward it)
  });

  it('the drop flash is a single hit that decays (no repeated drop flashes)', () => {
    const { segs, drop, duration } = arrangement();
    const steps = run(newDirector(), segs, duration, { offset: OFFSET });
    const after = steps.filter((s) => s.t >= drop);
    let rises = 0;
    for (let k = 1; k < after.length; k++) if (after[k].f.dropFlash > after[k - 1].f.dropFlash + 1e-9) rises++;
    expect(rises).toBe(0);
    expect(after.find((s) => s.t >= drop + 1)!.f.dropFlash).toBeLessThan(0.1);
    expect(steps.filter((s) => s.t < drop).every((s) => s.f.dropFlash === 0)).toBe(true);
  });

  it('intensity stays high through the drop and is in 0..1 everywhere', () => {
    const { segs, drop, duration } = arrangement();
    const steps = run(newDirector(), segs, duration, { offset: OFFSET });
    for (const s of steps) {
      expect(s.f.intensity).toBeGreaterThanOrEqual(0);
      expect(s.f.intensity).toBeLessThanOrEqual(1);
    }
    const inDrop = steps.filter((s) => s.t >= drop && s.t < beatAt(224));
    expect(Math.min(...inDrop.map((s) => s.f.intensity))).toBeGreaterThanOrEqual(0.9);
  });

  it('a second drop cuts again', () => {
    const segs: Seg[] = [
      { section: 'calm', at: 0 },
      { section: 'drop', at: beatAt(32) },
      { section: 'build', at: beatAt(96) + 0.5 * period },
      { section: 'drop', at: beatAt(128) },
    ];
    const steps = run(newDirector(), segs, beatAt(160), { offset: OFFSET });
    const cutsAt = steps.filter((s) => s.f.cut && s.f.dropFlash > 0.5).map((s) => s.t);
    expect(cutsAt.some((t) => Math.abs(t - beatAt(32)) < 1.5 / FPS)).toBe(true);
    expect(cutsAt.some((t) => Math.abs(t - beatAt(128)) < 1.5 / FPS)).toBe(true);
  });

  it('respects scene tags: the drop cut picks a scene tagged for drops', () => {
    const d = newDirector(2, { sceneSections: [['calm'], ['breakdown'], ['drop'], ['calm', 'build']] });
    const { segs, drop, duration } = arrangement();
    const steps = run(d, segs, duration, { offset: OFFSET });
    const at = steps.find((s) => s.t >= drop)!;
    expect(at.f.sceneIndex).toBe(2);
  });
});

describe('Director: non-drop changes land on bar / phrase boundaries', () => {
  for (const seed of [1, 2, 3]) {
    it(`seed ${seed}: every non-drop palette change is on a bar line, every non-drop scene change on a 16-beat phrase line`, () => {
      const { segs, drop, duration } = arrangement();
      const steps = run(newDirector(seed), segs, duration, { offset: OFFSET });
      const isDropFrame = (s: Step) => Math.abs(s.t - drop) < 1 / FPS;
      for (const c of changesOf(steps, 'paletteIndex').filter((s) => !isDropFrame(s))) {
        const rel = c.beat - c.anchor;
        expect(c.firstOfBeat && rel % 4 === 0, `palette change at t=${c.t.toFixed(3)} beat ${c.beat} (rel ${rel}, first frame ${c.firstOfBeat})`).toBe(true);
      }
      for (const c of changesOf(steps, 'sceneIndex').filter((s) => !isDropFrame(s))) {
        const rel = c.beat - c.anchor;
        expect(c.firstOfBeat && rel % 16 === 0, `scene change at t=${c.t.toFixed(3)} beat ${c.beat} (rel ${rel})`).toBe(true);
      }
      for (let k = 1; k < steps.length; k++) {
        const changed = steps[k].f.sceneIndex !== steps[k - 1].f.sceneIndex;
        expect(steps[k].f.cut, `cut flag must mark scene changes (t=${steps[k].t.toFixed(3)})`).toBe(changed);
      }
    });
  }

  it('a section change mid-bar does not switch the palette immediately; the new palette arrives on the next bar line', () => {
    const { segs, duration } = arrangement();
    const steps = run(newDirector(), segs, duration, { offset: OFFSET });
    for (const seg of segs.filter((g) => g.section === 'build' || g.section === 'breakdown')) {
      const i = steps.findIndex((s) => s.t >= seg.at);
      expect(steps[i].f.paletteIndex, `no palette change on the ${seg.section} frame`).toBe(steps[i - 1].f.paletteIndex);
      const nextBar = steps.slice(i).find((s) => s.firstOfBeat && (s.beat - s.anchor) % 4 === 0)!;
      const changed = changesOf(steps.slice(i - 1), 'paletteIndex')[0];
      expect(changed, `palette change after ${seg.section}`).toBeDefined();
      expect(changed.t, `${seg.section}: palette change on the next bar line`).toBeCloseTo(nextBar.t, 6);
      expect(palettesFor(seg.section)).toContain(changed.f.paletteIndex);
    }
  });

  it('long calm: palette and scene do change over time (on phrase boundaries)', () => {
    const steps = run(newDirector(), [{ section: 'calm', at: 0 }], beatAt(256), { offset: OFFSET });
    expect(changesOf(steps, 'paletteIndex').length).toBeGreaterThanOrEqual(2);
    expect(changesOf(steps, 'sceneIndex').length).toBeGreaterThanOrEqual(1);
    for (const c of changesOf(steps, 'paletteIndex')) expect((c.beat - c.anchor) % 4).toBe(0);
  });

  it('sceneIndex and paletteIndex stay in range', () => {
    const { segs, duration } = arrangement();
    const steps = run(newDirector(7), segs, duration, { offset: OFFSET });
    for (const s of steps) {
      expect(s.f.sceneIndex).toBeGreaterThanOrEqual(0);
      expect(s.f.sceneIndex).toBeLessThan(SCENES);
      expect(s.f.paletteIndex).toBeGreaterThanOrEqual(0);
    }
  });

  it('no tempo (bpm 0): runs without phrase clock and keeps indices valid', () => {
    const d = newDirector();
    const s = baseState();
    s.bpm = 0;
    for (let i = 0; i < 120 * FPS; i++) {
      s.time = i / FPS;
      const f = d.update(s, 1 / FPS);
      expect(f.sceneIndex).toBeLessThan(SCENES);
      expect(Number.isFinite(f.intensity)).toBe(true);
    }
  });
});

describe('Director: intensity curve', () => {
  it('rises through a build, peaks on the drop, and is lower in a breakdown than in the drop', () => {
    const { segs, drop, duration } = arrangement();
    const steps = run(newDirector(), segs, duration, { offset: OFFSET });
    const at = (t: number) => steps.find((s) => s.t >= t)!.f.intensity;
    const buildStart = segs[1].at;
    expect(at(drop - 0.05), 'end of build > early build').toBeGreaterThan(at(buildStart + 2 * bar));
    expect(at(drop)).toBeCloseTo(1, 3);
    const bdStart = segs[3].at;
    expect(at(bdStart + 4 * bar), 'breakdown < drop').toBeLessThan(at(bdStart - 0.05));
  });
});

describe('Director: manual scene lock', () => {
  it('a locked scene survives drops and phrase changes; no cuts while locked', () => {
    const d = newDirector();
    d.setScene(2);
    const { segs, duration } = arrangement();
    const steps = run(d, segs, duration, { offset: OFFSET });
    expect(steps.every((s) => s.f.sceneIndex === 2)).toBe(true);
    expect(steps.some((s) => s.f.cut)).toBe(false);
  });

  it('palette lock (P): drops and phrases keep the palette; a direct set still changes it', () => {
    const d = newDirector();
    d.paletteIndex = 3;
    d.paletteLocked = true;
    const { segs, duration } = arrangement();
    const steps = run(d, segs, duration, { offset: OFFSET });
    expect(steps.every((s) => s.f.paletteIndex === 3)).toBe(true);
    expect(steps.some((s) => s.f.cut)).toBe(true); // scenes still cut on the drop
    d.paletteIndex = 1; // a recalled cue
    expect(run(d, [{ section: 'calm', at: 0 }], 1, { offset: OFFSET }).every((s) => s.f.paletteIndex === 1)).toBe(true);
  });

  it('after unlocking, the next drop cuts again', () => {
    const d = newDirector();
    d.setScene(1);
    run(d, [{ section: 'calm', at: 0 }], 5, { offset: OFFSET });
    d.unlockScene();
    const { segs, drop, duration } = arrangement();
    const steps = run(d, segs, duration, { offset: OFFSET });
    const i = steps.findIndex((s) => s.t >= drop);
    expect(steps[i].f.cut).toBe(true);
    expect(steps[i].f.sceneIndex).not.toBe(steps[i - 1].f.sceneIndex);
  });
});

describe('build anatomy: roll subdivision and the pre-drop inhale', () => {
  const step = (d: Director, s: MusicState, t: number) => {
    s.time = t;
    return d.update(s, 1 / FPS);
  };

  it('subdivision follows rollRate in a build only (0 elsewhere, and with no tempo)', () => {
    const d = new Director({ sceneCount: SCENES, random: mulberry32(1) });
    const s = baseState();
    s.section = 'build';
    s.rollRate = 4;
    expect(step(d, s, 0).subdivision).toBe(4);
    s.bpm = 0;
    expect(step(d, s, 1 / FPS).subdivision).toBe(0);
    s.bpm = 128;
    s.section = 'calm';
    expect(step(d, s, 2 / FPS).subdivision).toBe(0);
  });

  it('inhale rises within ~0.15 s of a gap and snaps to 0 on the drop, which then needs no white flash', () => {
    const d = new Director({ sceneCount: SCENES, random: mulberry32(2) });
    const s = baseState();
    s.section = 'build';
    s.buildProgress = 0.95;
    let t = 0;
    for (; t < 1; t += 1 / FPS) step(d, s, t);
    s.gap = true;
    let f = step(d, s, t);
    for (let i = 0; i < 0.15 * FPS; i++) f = step(d, s, (t += 1 / FPS));
    expect(f.inhale).toBeGreaterThan(0.85);
    s.gap = false;
    s.section = 'drop';
    s.dropTime = t;
    f = step(d, s, (t += 1 / FPS));
    expect(f.inhale).toBe(0);
    expect(f.dropFlash).toBe(0);
    expect(f.intensity).toBe(1);
    expect(f.beatScale).toBe(1);
  });

  it('fake drop (the gap ends, still a build): inhale eases out over ~1 s, no flash', () => {
    const d = new Director({ sceneCount: SCENES, random: mulberry32(3) });
    const s = baseState();
    s.section = 'build';
    s.gap = true;
    let t = 0;
    for (; t < 0.5; t += 1 / FPS) step(d, s, t);
    s.gap = false;
    let f = step(d, s, t);
    expect(f.inhale).toBeGreaterThan(0.8); // no snap back (that would be a flash)
    for (let i = 0; i < FPS; i++) f = step(d, s, (t += 1 / FPS));
    expect(f.inhale).toBeLessThan(0.05);
    expect(f.dropFlash).toBe(0);
  });
});

describe('pre-drop quiet', () => {
  it('beat pulses fade out in the last 2 s before the expected drop, back at full on the drop', () => {
    const d = new Director({ sceneCount: SCENES, random: mulberry32(4) });
    const s = baseState();
    s.section = 'build';
    s.expectedDrop = 10;
    let f!: DirectorFrame;
    let t = 0;
    for (; t < 7.9; t += 1 / FPS) { s.time = t; f = d.update(s, 1 / FPS); }
    expect(f.beatScale).toBeGreaterThan(0.99);
    for (; t < 9.9; t += 1 / FPS) { s.time = t; f = d.update(s, 1 / FPS); }
    expect(f.beatScale).toBeLessThan(0.01);
    s.section = 'drop';
    s.dropTime = t;
    s.expectedDrop = -1;
    s.time = t;
    f = d.update(s, 1 / FPS);
    expect(f.beatScale).toBe(1);
    expect(f.dropFlash).toBeGreaterThan(0.5); // no break: the drop flashes (limiter permitting)
  });
});

describe('pace: calm sections sit still', () => {
  const changes = (steps: Step[], key: 'variation' | 'colorStep' | 'paletteIndex' | 'sceneIndex') =>
    steps.filter((s, i) => i > 0 && s.f[key] !== steps[i - 1].f[key]);

  it('64 bars of calm: layout every 16 bars, colour every 4, palette every 16, scene at most every 32', () => {
    const steps = run(newDirector(5), [{ section: 'calm', at: 0 }], beatAt(256), { offset: OFFSET });
    const gaps = (cs: Step[]) => cs.slice(1).map((c, i) => (c.beat - cs[i].beat) / 4);
    for (const g of gaps(changes(steps, 'variation'))) expect(g).toBe(16);
    for (const g of gaps(changes(steps, 'colorStep'))) expect(g).toBe(4);
    for (const g of gaps(changes(steps, 'paletteIndex'))) expect(g).toBeGreaterThanOrEqual(16);
    for (const g of gaps(changes(steps, 'sceneIndex'))) expect(g).toBeGreaterThanOrEqual(32);
    expect(changes(steps, 'variation').length).toBeGreaterThanOrEqual(3);
  });

  it('no layout change inside a build or breakdown; one on the drop', () => {
    const { segs, drop, duration } = arrangement();
    const steps = run(newDirector(6), segs, duration, { offset: OFFSET });
    const v = changes(steps, 'variation');
    expect(v.filter((s) => s.section === 'build' || s.section === 'breakdown')).toHaveLength(0);
    expect(v.some((s) => Math.abs(s.t - drop) < 2 / FPS)).toBe(true);
  });

  it('a short flicker into breakdown and back (< 4 bars) does not repaint the palette', () => {
    const segs: Seg[] = [
      { section: 'calm', at: 0 },
      { section: 'breakdown', at: beatAt(40) + 0.3 * period },
      { section: 'calm', at: beatAt(46) + 0.5 * period },
    ];
    const steps = run(newDirector(8), segs, beatAt(60), { offset: OFFSET });
    expect(changes(steps, 'paletteIndex').filter((s) => s.t > beatAt(46))).toHaveLength(0);
  });
});
