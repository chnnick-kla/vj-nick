// Drop-only strobe (PLAN.md Phase 3: "Strobe gate", "Don't overdo the strobe", and the
// "capped at 3 flashes/sec" safety cap; Testing approach: "strobe never more than 3 flashes/s").
//
// Requirements:
// - Off until the user turns it on.
// - Full-screen strobe for drops only: not in calm, build or breakdown.
// - At most one short burst per drop (about 1-2 bars), then nothing (normal beat pulses elsewhere).
// - Fires only at beat confidence >= ~75%.
// - Never more than 3 flashes in any 1 s window (counted independently here from the overlay output).
// - Respects the flash limiter: no flash when canFlash() is false.

import { describe, expect, it } from 'vitest';
import type { MusicState, Section } from '../../src/state/musicState.ts';
import { Strobe } from '../../src/visuals/strobe.ts';

const FPS = 60;

function baseState(): MusicState {
  return {
    time: 0, bpm: 128, confidence: 1, beatConfidence: 1, beatPhase: 0, barPhase: 0, beatIndex: -1, lastBeatTime: 0,
    bands: { sub: 0, bass: 0, mid: 0, high: 0 }, levels: { sub: 0.5, bass: 0.5, mid: 0.5, high: 0.5 },
    energy: 0.8, beatPulse: 0, section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, downbeatIndex: -1, rollRate: 0, expectedDrop: -1, gap: false,
    kickPresence: 3, spectrum: new Float32Array(64),
  };
}

interface Scenario {
  bpm?: number;
  duration: number;
  /** Section at time t (and drop time if in a drop). */
  section: (t: number) => { section: Section; dropTime?: number; buildProgress?: number };
  beatConfidence?: (t: number) => number;
  /** Beat grid offset (first beat time). */
  offset?: number;
}

/** Drive the strobe at 60 fps with a hand-built beat clock. Returns overlay per frame. */
function run(strobe: Strobe, sc: Scenario, canFlash: (t: number) => boolean = () => true) {
  const bpm = sc.bpm ?? 128;
  const period = 60 / bpm;
  const offset = sc.offset ?? 0.1;
  const s = baseState();
  s.bpm = bpm;
  const frames: { t: number; v: number }[] = [];
  let lastDrop = -1;
  for (let i = 0; i < Math.round(sc.duration * FPS); i++) {
    const t = i / FPS;
    const since = t - offset;
    const idx = since >= 0 ? Math.floor(since / period + 1e-9) : -1;
    s.time = t;
    s.beatIndex = idx;
    s.lastBeatTime = idx >= 0 ? offset + idx * period : 0;
    s.beatPhase = idx >= 0 ? (since / period) % 1 : 0;
    s.barPhase = idx >= 0 ? ((idx % 4) + s.beatPhase) / 4 : 0;
    s.beatPulse = Math.exp(-s.beatPhase * 6);
    const sec = sc.section(t);
    s.section = sec.section;
    s.buildProgress = sec.buildProgress ?? 0;
    if (sec.dropTime !== undefined) {
      lastDrop = sec.dropTime;
      s.downbeatIndex = Math.round((sec.dropTime - offset) / period);
    }
    s.dropTime = lastDrop;
    s.sectionStart = sec.section === 'drop' ? lastDrop : 0;
    s.beatConfidence = sc.beatConfidence ? sc.beatConfidence(t) : 1;
    const v = strobe.update(s, () => canFlash(t));
    frames.push({ t, v });
  }
  return frames;
}

/** Flash onsets: frames where the overlay goes from ~0 to a visible level. */
function onsets(frames: { t: number; v: number }[], thresh = 0.1): number[] {
  const out: number[] = [];
  let prev = 0;
  for (const f of frames) {
    if (f.v >= thresh && prev < thresh) out.push(f.t);
    prev = f.v;
  }
  return out;
}
/** Max number of onsets in any half-open 1 s window [t, t + 1). */
function maxPerSecond(times: number[]): number {
  let best = 0;
  for (let i = 0; i < times.length; i++) {
    let n = 0;
    for (let j = i; j < times.length && times[j] < times[i] + 1 - 1e-9; j++) n++;
    best = Math.max(best, n);
  }
  return best;
}
const enabled = () => {
  const s = new Strobe();
  s.enabled = true;
  return s;
};

/** 16 bars calm, 8 bars build, then a drop on a downbeat, for 32 bars. */
function grooveBuildDrop(bpm = 128, offset = 0.1) {
  const bar = (4 * 60) / bpm;
  const buildStart = offset + 16 * bar;
  const drop = offset + 24 * bar;
  return {
    bar, buildStart, drop,
    section: (t: number) =>
      t < buildStart ? { section: 'calm' as const }
        : t < drop ? { section: 'build' as const, buildProgress: (t - buildStart) / (drop - buildStart) }
          : { section: 'drop' as const, dropTime: drop },
    duration: drop + 32 * bar,
  };
}

describe('Strobe', () => {
  it('is off by default: zero overlay through a confident drop', () => {
    const s = new Strobe();
    expect(s.enabled).toBe(false);
    const g = grooveBuildDrop();
    const frames = run(s, { duration: g.duration, section: g.section });
    expect(frames.filter((f) => f.v !== 0).length).toBe(0);
  });

  it('overlay is always within 0..1', () => {
    const g = grooveBuildDrop();
    const frames = run(enabled(), { duration: g.duration, section: g.section });
    for (const f of frames) {
      expect(f.v).toBeGreaterThanOrEqual(0);
      expect(f.v).toBeLessThanOrEqual(1);
    }
  });

  for (const section of ['calm', 'build', 'breakdown'] as const) {
    it(`never fires in ${section} (drops only), even at full beat confidence`, () => {
      const frames = run(enabled(), { duration: 60, section: () => ({ section, buildProgress: section === 'build' ? 0.9 : 0 }) });
      expect(onsets(frames).length).toBe(0);
    });
  }

  for (const bpm of [128, 140, 150, 174]) {
    it(`${bpm} BPM: one short burst at the drop, within ~1-2 bars of the downbeat, then nothing`, () => {
      const g = grooveBuildDrop(bpm);
      const frames = run(enabled(), { bpm, duration: g.duration, section: g.section });
      const on = onsets(frames);
      expect(on.length, 'the drop should strobe at all').toBeGreaterThan(0);
      expect(on[0], 'burst starts at the drop').toBeGreaterThanOrEqual(g.drop - 0.05);
      expect(on[0] - g.drop, 'burst starts on the downbeat (within 1 frame)').toBeLessThanOrEqual(1 / FPS + 1e-6);
      const last = on[on.length - 1];
      expect(last - g.drop, `burst ends within 2 bars (${on.map((t) => (t - g.drop).toFixed(2))})`).toBeLessThan(2 * g.bar + 0.02);
      // No full-screen strobing for the rest of the 32-bar drop.
      expect(frames.filter((f) => f.t > g.drop + 2 * g.bar + 0.1 && f.v > 0).length).toBe(0);
    });
  }

  it('a flash is short: the overlay is off for most of the burst (it strobes, it is not a held white)', () => {
    const g = grooveBuildDrop();
    const frames = run(enabled(), { duration: g.duration, section: g.section });
    const burst = frames.filter((f) => f.t >= g.drop && f.t < g.drop + 2 * g.bar);
    const onFrac = burst.filter((f) => f.v > 0.1).length / burst.length;
    expect(onFrac).toBeGreaterThan(0);
    expect(onFrac).toBeLessThan(0.5);
  });

  for (const bpm of [128, 150, 180, 240, 300]) {
    it(`never more than 3 flashes in any 1 s window (${bpm} BPM drop, 60 fps)`, () => {
      const g = grooveBuildDrop(bpm);
      const frames = run(enabled(), { bpm, duration: g.duration, section: g.section });
      const on = onsets(frames);
      expect(maxPerSecond(on), on.map((t) => t.toFixed(3)).join(' ')).toBeLessThanOrEqual(3);
    });
  }

  it('never more than 3 flashes/s across back-to-back drops (a new drop every bar)', () => {
    const bpm = 150;
    const bar = (4 * 60) / bpm;
    const frames = run(enabled(), { bpm, duration: 20, section: (t) => ({ section: 'drop', dropTime: 0.1 + Math.floor((t - 0.1) / bar) * bar }) });
    const on = onsets(frames);
    expect(on.length).toBeGreaterThan(0);
    expect(maxPerSecond(on)).toBeLessThanOrEqual(3);
  });

  it('at most one burst per drop: a long drop (same dropTime) does not re-burst', () => {
    const g = grooveBuildDrop();
    const frames = run(enabled(), { duration: g.drop + 64 * g.bar, section: g.section });
    expect(frames.filter((f) => f.t > g.drop + 2 * g.bar + 0.1 && f.v > 0).length).toBe(0);
  });

  it('a second drop gets its own burst', () => {
    const bpm = 128;
    const bar = (4 * 60) / bpm;
    const d1 = 0.1 + 8 * bar, d2 = 0.1 + 40 * bar;
    const frames = run(enabled(), {
      duration: d2 + 8 * bar,
      section: (t) => (t < d1 ? { section: 'calm' } : t < d2 - 8 * bar ? { section: 'drop', dropTime: d1 } : t < d2 ? { section: 'build', buildProgress: 0.5 } : { section: 'drop', dropTime: d2 }),
    });
    const on = onsets(frames);
    expect(on.some((t) => t >= d1 && t < d1 + 2 * bar)).toBe(true);
    expect(on.some((t) => t >= d2 && t < d2 + 2 * bar)).toBe(true);
  });

  for (const conf of [0, 0.4, 0.6, 0.7, 0.72]) {
    it(`does not fire at beat confidence ${conf} (gate ~75%)`, () => {
      const g = grooveBuildDrop();
      const frames = run(enabled(), { duration: g.duration, section: g.section, beatConfidence: () => conf });
      expect(onsets(frames).length).toBe(0);
    });
  }

  for (const conf of [0.8, 0.95]) {
    it(`fires at beat confidence ${conf}`, () => {
      const g = grooveBuildDrop();
      const frames = run(enabled(), { duration: g.duration, section: g.section, beatConfidence: () => conf });
      expect(onsets(frames).length).toBeGreaterThan(0);
    });
  }

  it('stops mid-burst when beat confidence falls below the gate', () => {
    const g = grooveBuildDrop();
    const cut = g.drop + 0.5 * g.bar;
    const frames = run(enabled(), { duration: g.duration, section: g.section, beatConfidence: (t) => (t < cut ? 1 : 0.5) });
    const on = onsets(frames);
    expect(on.length).toBeGreaterThan(0);
    expect(on.filter((t) => t > cut + 1 / FPS).length).toBe(0);
  });

  it('respects canFlash() = false: no flash at all', () => {
    const g = grooveBuildDrop();
    const frames = run(enabled(), { duration: g.duration, section: g.section }, () => false);
    expect(frames.filter((f) => f.v > 0).length).toBe(0);
  });

  it('only flashes on frames where canFlash() was true', () => {
    const g = grooveBuildDrop();
    // Limiter has headroom only in alternate quarter-second slots.
    const allowed = (t: number) => Math.floor(t * 4) % 2 === 0;
    const frames = run(enabled(), { duration: g.duration, section: g.section }, allowed);
    for (const t of onsets(frames)) expect(allowed(t), `onset at ${t.toFixed(3)}`).toBe(true);
  });

  it('turning the strobe off mid-burst clears the overlay at once', () => {
    const g = grooveBuildDrop();
    const s = enabled();
    const all = run(s, { duration: g.drop + 2 / FPS, section: g.section });
    const last = all[all.length - 1];
    expect(last.v, 'flash should be on right after the drop downbeat').toBeGreaterThan(0);
    s.enabled = false;
    const st = baseState();
    const t = last.t + 1 / FPS;
    Object.assign(st, { time: t, section: 'drop', dropTime: g.drop, beatPhase: ((t - g.drop) * 128) / 60, beatConfidence: 1 });
    expect(s.update(st)).toBe(0);
  });
});
