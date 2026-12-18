// Drop-only strobe (PLAN.md Phase 3: "Strobe gate", "Don't overdo the strobe", and the
// "capped at 3 flashes/sec" safety cap; Testing approach: "strobe never more than 3 flashes/s").
//
// Requirements:
// - Off until the user turns it on.
// - Drops only: not in calm, build or breakdown.
// - One burst per drop: a blink on each beat of the drop's first bar, on the beat grid from the
//   drop's downbeat, with the scene dark between blinks; then the scene is back and nothing more.
// - Fires at beat confidence >= ~75%, or when the drop landed where it was predicted.
// - Starts only when the flash limiter is quiet (canStart).
// - Never more than 3 flashes (6 transitions) in any 1 s window, counting the output's earlier
//   transitions (gate.recent) and the scene going dark/coming back, at 120-174 BPM.

import { describe, expect, it } from 'vitest';
import type { MusicState, Section } from '../../src/state/musicState.ts';
import { BURST_BEATS, STROBE_BASE, Strobe, type StrobeFrame } from '../../src/visuals/strobe.ts';

const FPS = 60;

function baseState(): MusicState {
  return {
    time: 0, bpm: 128, confidence: 1, beatConfidence: 1, beatPhase: 0, barPhase: 0, beatIndex: -1, lastBeatTime: 0,
    bands: { sub: 0, bass: 0, mid: 0, high: 0 }, levels: { sub: 0.5, bass: 0.5, mid: 0.5, high: 0.5 },
    energy: 0.8, beatPulse: 0, section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, dropConfidence: 1, downbeatIndex: -1, rollRate: 0, expectedDrop: -1, gap: false,
    kickPresence: 3, spectrum: new Float32Array(64),
  };
}

interface Scenario {
  bpm?: number;
  duration: number;
  /** Section at time t (and drop time if in a drop). */
  section: (t: number) => { section: Section; dropTime?: number; buildProgress?: number; expectedDrop?: number };
  beatConfidence?: (t: number) => number;
  /** The detector's dropConfidence (default 1). */
  dropConfidence?: number;
  /** Beat grid offset (first beat time). */
  offset?: number;
}

interface Gate {
  canStart?: (t: number) => boolean;
  /** Transitions the output already had (absolute times). */
  prior?: number[];
}
type Frame = { t: number; v: number } & StrobeFrame;

/** Drive the strobe at 60 fps with a hand-built beat clock. Returns the strobe frame per video frame. */
function run(strobe: Strobe, sc: Scenario, gate: Gate = {}): Frame[] {
  const bpm = sc.bpm ?? 128;
  const period = 60 / bpm;
  const offset = sc.offset ?? 0.1;
  const s = baseState();
  s.bpm = bpm;
  const frames: Frame[] = [];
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
    s.expectedDrop = sec.expectedDrop ?? -1;
    if (sec.dropTime !== undefined) {
      lastDrop = sec.dropTime;
      s.downbeatIndex = Math.round((sec.dropTime - offset) / period);
    }
    s.dropTime = lastDrop;
    s.sectionStart = sec.section === 'drop' ? lastDrop : 0;
    s.beatConfidence = sc.beatConfidence ? sc.beatConfidence(t) : 1;
    s.dropConfidence = sc.dropConfidence ?? 1;
    const f = strobe.update(s, { canStart: () => gate.canStart?.(t) ?? true, recent: () => (gate.prior ?? []).filter((x) => x <= t && x > t - 1) });
    frames.push({ t, v: f.overlay, ...f });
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
function grooveBuildDrop(bpm = 128, offset = 0.1, expectedDropOffset: number | null = null) {
  const bar = (4 * 60) / bpm;
  const buildStart = offset + 16 * bar;
  const drop = offset + 24 * bar;
  return {
    bar, buildStart, drop, bpm,
    section: (t: number) =>
      t < buildStart ? { section: 'calm' as const }
        : t < drop ? { section: 'build' as const, buildProgress: (t - buildStart) / (drop - buildStart), expectedDrop: expectedDropOffset === null ? undefined : drop + expectedDropOffset }
          : { section: 'drop' as const, dropTime: drop },
    duration: drop + 32 * bar,
  };
}


/**
 * Independent model of the output's brightness: 1 when the overlay is on or the scene is shown, STROBE_BASE
 * when the scene is dark. Every change of >= 0.1 is a transition. Returns their times, merged with `prior`.
 */
function outputTransitions(frames: Frame[], prior: number[] = []): number[] {
  const out = [...prior];
  let prev = 1;
  for (const f of frames) {
    const level = f.overlay ? 1 : f.scene;
    if (Math.abs(level - prev) >= 0.1) out.push(f.t);
    prev = level;
  }
  return out.sort((a, b) => a - b);
}
/** Most transitions in any 1 s window. */
function maxTransitionsPerSecond(times: number[]) {
  return maxPerSecond(times);
}

describe('Strobe', () => {
  it('is off by default: no overlay and the scene always shown through a confident drop', () => {
    const sc = grooveBuildDrop();
    const frames = run(new Strobe(), sc);
    expect(frames.every((f) => f.overlay === 0 && f.scene === 1 && !f.active)).toBe(true);
  });

  for (const section of ['calm', 'build', 'breakdown'] as const) {
    it(`never fires in ${section} (drops only), even at full beat confidence`, () => {
      const frames = run(enabled(), { duration: 60, section: () => ({ section, buildProgress: section === 'build' ? 0.9 : 0 }) });
      expect(frames.every((f) => f.overlay === 0 && f.scene === 1)).toBe(true);
    });
  }

  for (const bpm of [120, 128, 140, 150, 174]) {
    it(`${bpm} BPM: one blink on each beat of the drop's first bar, scene dark between, then the scene is back`, () => {
      const sc = grooveBuildDrop(bpm);
      const period = 60 / bpm;
      const frames = run(enabled(), sc);
      const blinks = onsets(frames);
      expect(blinks).toHaveLength(BURST_BEATS);
      blinks.forEach((t, k) => expect(t - (sc.drop + k * period)).toBeGreaterThanOrEqual(-1e-9));
      blinks.forEach((t, k) => expect(t - (sc.drop + k * period)).toBeLessThan(1.01 / FPS));
      const active = frames.filter((f) => f.active);
      expect(active[0].t).toBeLessThan(sc.drop + 1 / FPS);
      expect(active[active.length - 1].t).toBeLessThan(sc.drop + BURST_BEATS * period + 1e-9);
      // Dark between blinks (after the first), shown again after the bar.
      const between = frames.filter((f) => f.t > blinks[0] + 0.07 && f.t < blinks[1] - 0.01);
      expect(between.every((f) => f.scene === STROBE_BASE && f.overlay === 0)).toBe(true);
      expect(frames.filter((f) => f.t > sc.drop + BURST_BEATS * period + 0.02).every((f) => f.scene === 1 && f.overlay === 0)).toBe(true);
      // The first blink comes straight from the scene: the scene is still shown before it.
      expect(frames.filter((f) => f.t < sc.drop).every((f) => f.scene === 1)).toBe(true);
    });

    it(`${bpm} BPM: never more than 3 flashes (6 transitions) in any 1 s, counting the scene going dark and back`, () => {
      const frames = run(enabled(), grooveBuildDrop(bpm));
      expect(maxTransitionsPerSecond(outputTransitions(frames))).toBeLessThanOrEqual(6);
    });
  }

  it('a blink is short: the overlay is off for most of the burst (it strobes, it is not a held colour)', () => {
    const frames = run(enabled(), grooveBuildDrop());
    const active = frames.filter((f) => f.active);
    expect(active.filter((f) => f.overlay).length / active.length).toBeLessThan(0.15);
  });

  it('earlier flashing on screen (gate.recent) costs blinks, and the 6-transition cap still holds', () => {
    const sc = grooveBuildDrop();
    const prior = [0.3, 0.25, 0.2, 0.1].map((d) => sc.drop - d);
    const frames = run(enabled(), sc, { prior });
    const blinks = onsets(frames);
    expect(blinks.length).toBeGreaterThan(0);
    expect(blinks.length).toBeLessThan(BURST_BEATS);
    expect(maxTransitionsPerSecond(outputTransitions(frames, prior))).toBeLessThanOrEqual(6);
  });

  it('no burst at all when even the first blink would break the cap (the scene is never left unwatched)', () => {
    const sc = grooveBuildDrop();
    const prior = [0.5, 0.4, 0.3, 0.2, 0.15, 0.1].map((d) => sc.drop - d);
    const frames = run(enabled(), sc, { prior });
    expect(frames.every((f) => f.overlay === 0 && f.scene === 1 && !f.active)).toBe(true);
  });

  it('never more than 6 transitions/s across back-to-back drops (a new drop every bar)', () => {
    const bar = 4 * 60 / 128;
    const frames = run(enabled(), { duration: 20, section: (t) => (t < 2 ? { section: 'calm' } : { section: 'drop', dropTime: 2 + Math.floor((t - 2) / bar) * bar }) });
    expect(maxTransitionsPerSecond(outputTransitions(frames))).toBeLessThanOrEqual(6);
  });

  it('one burst per drop: a long drop (same dropTime) does not re-burst; a second drop gets its own', () => {
    const sc = grooveBuildDrop();
    const d2 = sc.drop + 16 * sc.bar;
    const frames = run(enabled(), { duration: d2 + 8 * sc.bar, section: (t) => (t < sc.drop ? sc.section(t) : { section: 'drop', dropTime: t < d2 ? sc.drop : d2 }) });
    const blinks = onsets(frames);
    expect(blinks.filter((t) => t < d2)).toHaveLength(BURST_BEATS);
    expect(blinks.filter((t) => t >= d2)).toHaveLength(BURST_BEATS);
  });

  for (const conf of [0, 0.5, 0.7]) {
    it(`does not fire at beat confidence ${conf} when the drop was not predicted`, () => {
      expect(onsets(run(enabled(), { ...grooveBuildDrop(), beatConfidence: () => conf }))).toHaveLength(0);
    });
    it(`fires at beat confidence ${conf} when the drop landed where it was predicted (confidence lags at drops)`, () => {
      expect(onsets(run(enabled(), { ...grooveBuildDrop(128, 0.1, 0.3), beatConfidence: () => conf }))).toHaveLength(BURST_BEATS);
    });
  }

  it('a prediction more than ~1.5 beats off does not count', () => {
    expect(onsets(run(enabled(), { ...grooveBuildDrop(128, 0.1, 1.2), beatConfidence: () => 0.3 }))).toHaveLength(0);
  });

  for (const conf of [0.75, 0.9, 1]) {
    it(`fires at beat confidence ${conf}`, () => {
      expect(onsets(run(enabled(), { ...grooveBuildDrop(), beatConfidence: () => conf }))).toHaveLength(BURST_BEATS);
    });
  }

  it('only a high-tier drop strobes (dropConfidence >= 0.7); the beat gate still applies on top', () => {
    expect(onsets(run(enabled(), { ...grooveBuildDrop(), beatConfidence: () => 1, dropConfidence: 0.69 }))).toHaveLength(0);
    expect(onsets(run(enabled(), { ...grooveBuildDrop(), beatConfidence: () => 1, dropConfidence: 0.7 }))).toHaveLength(BURST_BEATS);
    expect(onsets(run(enabled(), { ...grooveBuildDrop(), beatConfidence: () => 0.3, dropConfidence: 1 }))).toHaveLength(0);
  });

  it('does not start when the limiter is busy (canStart false at the drop)', () => {
    const sc = grooveBuildDrop();
    const frames = run(enabled(), sc, { canStart: (t) => t < sc.drop - 1 || t > sc.drop + 0.2 });
    expect(frames.every((f) => f.overlay === 0 && f.scene === 1)).toBe(true);
  });

  it('turning the strobe off mid-burst gives the scene back at once', () => {
    const sc = grooveBuildDrop();
    const s = enabled();
    const frames = run(s, { ...sc, section: (t) => {
      if (t > sc.drop + 0.6) s.enabled = false;
      return sc.section(t);
    } });
    const after = frames.filter((f) => f.t > sc.drop + 0.6 + 2 / FPS);
    expect(after.every((f) => f.overlay === 0 && f.scene === 1 && !f.active)).toBe(true);
  });

  it('reports start (with its end) and finish (with its transitions) once each', () => {
    const frames = run(enabled(), grooveBuildDrop());
    const started = frames.filter((f) => f.started !== null);
    const finished = frames.filter((f) => f.finished);
    expect(started).toHaveLength(1);
    expect(finished).toHaveLength(1);
    expect(finished[0].t).toBeGreaterThanOrEqual(started[0].started! - 1e-9);
    expect(finished[0].finished!.filter((t) => t.dir === 1)).toHaveLength(BURST_BEATS);
  });
});
