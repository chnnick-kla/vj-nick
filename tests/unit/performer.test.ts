import { describe, expect, it } from 'vitest';
import { musicState, type MusicState } from '../../src/state/musicState.ts';
import { DEFAULT_BPM, DROP_BARS, HOLD_SECONDS, LATE_RELEASE, LIVE_PULSE_SECONDS, nearestBuildBars, Performer } from '../../src/manual/performer.ts';
import { Director } from '../../src/director/director.ts';

const P = 60 / 128;
const BAR = 4 * P;

function state(): MusicState {
  return structuredClone({ ...musicState, spectrum: new Float32Array(0) });
}

/** Tap n beats at 128 starting at t0 (keydown/keyup 60 ms apart). */
function tapIn(p: Performer, n: number, t0 = 1) {
  for (let i = 0; i < n; i++) {
    const t = t0 + i * P;
    p.spaceDown(t);
    p.update(t + 0.03);
    p.spaceUp(t + 0.06);
  }
  return t0 + (n - 1) * P; // last tap
}

/** Run update+write from t to t1 at 60 fps, returning every frame's state copy. */
function run(p: Performer, t: number, t1: number, s = state()) {
  const frames: MusicState[] = [];
  for (; t <= t1 + 1e-9; t += 1 / 60) {
    p.update(t);
    p.write(s, t);
    frames.push({ ...s });
  }
  return frames;
}

describe('Performer: taps', () => {
  it('starts calm on a virtual 128 grid at zero beat confidence', () => {
    const p = new Performer();
    const s = state();
    p.update(0.5);
    p.write(s, 0.5);
    expect(s.section).toBe('calm');
    expect(s.bpm).toBe(DEFAULT_BPM);
    expect(s.beatConfidence).toBe(0);
    expect(s.beatIndex).toBeGreaterThan(0);
  });

  it('taps set the tempo at full beat confidence, downbeat on the first tap', () => {
    const p = new Performer();
    tapIn(p, 4, 1);
    const s = state();
    p.update(1 + 4 * P);
    p.write(s, 1 + 4 * P);
    expect(s.bpm).toBeCloseTo(128, 6);
    expect(s.beatConfidence).toBe(1);
    expect(s.barPhase).toBeCloseTo(0, 6); // beat 4 = the next bar's 1
    expect(s.beatPhase).toBeCloseTo(0, 6);
    expect(s.section).toBe('calm');
  });

  it('a hold never adds a tap', () => {
    const p = new Performer();
    p.spaceDown(1);
    p.update(1 + HOLD_SECONDS + 0.01);
    p.spaceUp(2);
    expect(p.tempo.tapCount).toBe(0);
  });

  it('a long press without an update in between is still a hold, not a tap', () => {
    const p = new Performer();
    p.spaceDown(1);
    p.spaceUp(1.5);
    expect(p.tempo.tapCount).toBe(0);
    expect(p.section).toBe('drop');
  });

  it('a repeated keydown (auto-repeat) keeps the first press time', () => {
    const p = new Performer();
    p.spaceDown(1);
    p.spaceDown(1.2);
    p.update(1.26);
    expect(p.building).toBe(true);
  });
});

describe('Performer: build and drop', () => {
  it('hold builds: progress ramps over 8 bars with the snare-roll ladder 1/2/4/8', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const start = last + 4 * P; // press on a downbeat
    p.spaceDown(start);
    const frames = run(p, start, start + 8 * BAR - 0.01);
    const at = (bars: number) => frames[Math.floor((bars * BAR) * 60)];
    expect(at(1).section).toBe('build');
    expect(at(1).rollRate).toBe(1);
    expect(at(4.5).rollRate).toBe(2);
    expect(at(6.5).rollRate).toBe(4);
    expect(at(7.5).rollRate).toBe(8);
    expect(at(4).buildProgress).toBeCloseTo(0.5, 1);
    expect(at(1).kickPresence).toBe(0);
    expect(at(1).expectedDrop).toBeCloseTo(start + 8 * BAR, 6);
    // progress only rises
    for (let i = 1; i < frames.length; i++) expect(frames[i].buildProgress).toBeGreaterThanOrEqual(frames[i - 1].buildProgress);
  });

  it('release just after a beat drops now, on that beat', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const start = last + 4 * P;
    p.spaceDown(start);
    run(p, start, start + 8 * BAR);
    const beat = start + 8 * BAR;
    p.spaceUp(beat + LATE_RELEASE - 0.02);
    const s = state();
    p.update(beat + LATE_RELEASE);
    p.write(s, beat + LATE_RELEASE);
    expect(s.section).toBe('drop');
    expect(s.dropTime).toBeCloseTo(beat, 6);
    expect(s.barPhase).toBeLessThan(0.25); // the drop is a "1"
    expect(s.kickPresence).toBe(1);
  });

  it('release between beats inhales (gap) until the next beat, then drops on it', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const start = last + 4 * P;
    p.spaceDown(start);
    run(p, start, start + 4 * BAR);
    const release = start + 4 * BAR + 0.6 * P;
    p.spaceUp(release);
    const frames = run(p, release, release + P);
    const next = start + 4 * BAR + P;
    const before = frames.filter((f) => f.time < next - 1e-6);
    const after = frames.filter((f) => f.time >= next);
    expect(before.length).toBeGreaterThan(0);
    for (const f of before) {
      expect(f.section).toBe('build');
      expect(f.gap).toBe(true);
      expect(f.rollRate).toBe(0);
      expect(f.buildProgress).toBe(1);
    }
    expect(after[0].section).toBe('drop');
    expect(after[0].dropTime).toBeCloseTo(next, 6);
  });

  it('the drop lands on the beat the director and strobe see (dropTime changes once)', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const start = last + 4 * P;
    p.spaceDown(start);
    run(p, start, start + 2 * BAR);
    p.spaceUp(start + 2 * BAR + 0.3 * P);
    const frames = run(p, start + 2 * BAR + 0.3 * P, start + 4 * BAR);
    const drops = new Set(frames.map((f) => f.dropTime).filter((d) => d >= 0));
    expect(drops.size).toBe(1);
  });

  it('without taps, a build and drop still work (drop at release, beats stay gated off)', () => {
    const p = new Performer();
    p.spaceDown(5);
    run(p, 5, 7);
    p.spaceUp(7);
    const frames = run(p, 7, 8);
    expect(frames[0].section).toBe('drop');
    expect(frames[0].dropTime).toBe(7);
    expect(frames.every((f) => f.beatConfidence === 0)).toBe(true);
    expect(frames[0].barPhase).toBeLessThan(0.05);
  });

  it('remembers the last build length (16 bars) for the next ramp', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    let t = last + 4 * P;
    p.spaceDown(t);
    run(p, t, t + 16 * BAR);
    p.spaceUp(t + 16 * BAR);
    t += 16 * BAR + 4 * BAR;
    run(p, t - 4 * BAR, t);
    p.spaceDown(t);
    const f = run(p, t, t + 8 * BAR);
    expect(f[f.length - 1].buildProgress).toBeCloseTo(0.5, 1);
    expect(f[f.length - 1].expectedDrop).toBeCloseTo(t + 16 * BAR, 6);
  });

  it('a build held past its line extends to the next phrase (8 -> 16)', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const t = last + 4 * P;
    p.spaceDown(t);
    const f = run(p, t, t + 10 * BAR);
    expect(f[f.length - 1].expectedDrop).toBeCloseTo(t + 16 * BAR, 6);
    expect(f[f.length - 1].buildProgress).toBeLessThan(1);
  });

  it('a quick hold-and-release is a drop now that does not change the remembered length', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const t = last + 4 * P;
    p.spaceDown(t);
    run(p, t, t + 0.4);
    p.spaceUp(t + 0.4);
    run(p, t + 0.4, t + 1.5);
    expect(p.section).toBe('drop');
    const t2 = t + 8 * BAR;
    p.spaceDown(t2);
    const f = run(p, t2, t2 + BAR);
    expect(f[f.length - 1].expectedDrop).toBeCloseTo(t2 + 8 * BAR, 6);
  });

  it('the drop eases back to calm after DROP_BARS', () => {
    const p = new Performer();
    p.spaceDown(1);
    run(p, 1, 2);
    p.spaceUp(2);
    const f = run(p, 2, 2 + DROP_BARS * BAR + 0.1);
    expect(f[0].section).toBe('drop');
    expect(f[f.length - 1].section).toBe('calm');
  });

  it('cancel (window blur) mid-hold returns to calm and the keyup is ignored', () => {
    const p = new Performer();
    p.spaceDown(1);
    run(p, 1, 3);
    p.cancel(3);
    expect(p.section).toBe('calm');
    p.spaceUp(3.5);
    expect(p.section).toBe('calm');
    expect(p.tempo.tapCount).toBe(0);
  });

  it('a resync tap after a drop resets the bar to the tap', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const t = last + 4 * P;
    p.spaceDown(t);
    run(p, t, t + 2 * BAR);
    p.spaceUp(t + 2 * BAR + 0.5 * P); // drop one beat later than a bar line
    run(p, t + 2 * BAR + 0.5 * P, t + 4 * BAR);
    const resync = t + 10;
    p.spaceDown(resync);
    p.update(resync + 0.03);
    p.spaceUp(resync + 0.06);
    const s = state();
    p.update(resync + 0.01 + 4 * P);
    p.write(s, resync + 4 * P);
    expect(s.barPhase).toBeCloseTo(0, 6);
  });

  it('synthetic levels: kick in calm, kick gone and highs rising in a build', () => {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const calm = run(p, last, last + BAR);
    expect(Math.max(...calm.map((f) => f.levels.sub))).toBeGreaterThan(0.6);
    const t = last + BAR;
    p.spaceDown(t);
    const build = run(p, t + 1, t + 6 * BAR);
    expect(Math.max(...build.map((f) => f.levels.sub))).toBeLessThan(0.1);
    expect(build[build.length - 1].levels.high).toBeGreaterThan(build[0].levels.high);
  });

  it('turning synthetic levels off leaves the audio levels alone', () => {
    const p = new Performer();
    p.synthLevels = false;
    const s = state();
    s.levels = { sub: 0.123, bass: 0, mid: 0, high: 0 };
    p.update(1);
    p.write(s, 1);
    expect(s.levels.sub).toBe(0.123);
  });
});

describe('Performer drives the director', () => {
  it('the director sees one drop (palette change, flash) per release', () => {
    const p = new Performer();
    const d = new Director({ sceneCount: 2, random: () => 0.5 });
    d.setScene(1);
    const last = tapIn(p, 4, 1);
    const t = last + 4 * P;
    const s = state();
    const step = (a: number, b: number) => {
      let peak = 0;
      for (let x = a; x <= b; x += 1 / 60) {
        p.update(x);
        p.write(s, x);
        peak = Math.max(peak, d.update(s, 1 / 60).dropFlash);
      }
      return peak;
    };
    step(1, t);
    p.spaceDown(t);
    expect(step(t, t + 8 * BAR)).toBe(0);
    p.spaceUp(t + 8 * BAR + 0.05);
    const flash = step(t + 8 * BAR + 0.05, t + 9 * BAR);
    expect(d.sceneIndex).toBe(1); // locked scene: the drop doesn't cut it away
    expect(flash).toBeGreaterThan(0.5);
  });
});

describe('nearestBuildBars', () => {
  it('snaps on a log scale', () => {
    expect(nearestBuildBars(2)).toBe(4);
    expect(nearestBuildBars(6)).toBe(8);
    expect(nearestBuildBars(11)).toBe(8);
    expect(nearestBuildBars(12)).toBe(16);
    expect(nearestBuildBars(40)).toBe(32);
  });
});

describe('Performer: the grid changes during the inhale', () => {
  function inhaling() {
    const p = new Performer();
    const last = tapIn(p, 4, 1);
    const t = last + 4 * P;
    p.spaceDown(t);
    run(p, t, t + 2 * BAR);
    const release = t + 2 * BAR + 0.5 * P;
    p.spaceUp(release);
    run(p, release, release + 0.02);
    return { p, release, next: t + 2 * BAR + P };
  }

  it('a phase nudge moves the pending drop with the grid', () => {
    const { p, release, next } = inhaling();
    p.tempo.nudgePhase(0.05);
    const f = run(p, release + 0.03, release + P);
    const drop = f.find((x) => x.section === 'drop')!;
    expect(drop.dropTime).toBeCloseTo(next + 0.05, 6);
  });

  it('Backspace (tempo cleared) drops now and restarts the bars on the virtual grid', () => {
    const { p, release } = inhaling();
    p.tempo.clear();
    const f = run(p, release + 0.05, release + 0.2);
    expect(f[0].section).toBe('drop');
    expect(f[0].dropTime).toBeCloseTo(release + 0.05, 6);
    expect(f[0].barPhase).toBeLessThan(0.05);
  });

  it('a blur during the inhale cancels the drop', () => {
    const { p, release } = inhaling();
    p.cancel(release + 0.05);
    const f = run(p, release + 0.06, release + P);
    expect(f.every((x) => x.section === 'calm')).toBe(true);
  });
});


describe('Performer: live mode (no clock, presses are the beat)', () => {
  function live() {
    const p = new Performer();
    p.setLive(true, 0);
    return p;
  }
  const press = (p: Performer, t: number, up = 0.05) => {
    p.spaceDown(t);
    p.update(t + up / 2);
    p.spaceUp(t + up);
  };

  it('nothing pulses until the first press', () => {
    const f = run(live(), 0, 3);
    expect(Math.max(...f.map((x) => x.beatPulse))).toBe(0);
  });

  it('a press is a hit on its keydown: full pulse at once, played out within a beat, then rest (no repeats)', () => {
    const p = live();
    p.spaceDown(1); // keydown only: no waiting for the keyup
    const s = state();
    p.update(1);
    p.write(s, 1);
    expect(s.beatPulse).toBeCloseTo(1, 6);
    p.spaceUp(1.05);
    const f = run(p, 1.01, 5);
    const later = f.filter((x) => x.time > 1 + LIVE_PULSE_SECONDS);
    expect(Math.max(...later.map((x) => x.beatPulse))).toBeLessThan(0.01);
    // nothing downstream sees another beat: index and lastBeatTime extrapolate to the same beat forever
    for (const x of later) {
      const extrapolated = x.beatIndex + Math.floor((x.time - x.lastBeatTime) / (60 / x.bpm));
      expect(extrapolated).toBe(f[0].beatIndex);
    }
    expect(f.every((x) => x.beatConfidence === 1 && x.section === 'calm')).toBe(true);
  });

  it('each press is one beat, at whatever rhythm is played; presses do not touch the tapped tempo', () => {
    const p = live();
    const times = [1, 1.3, 1.45, 2.2, 2.25];
    const idx: number[] = [];
    for (const t of times) {
      press(p, t);
      const s = state();
      p.update(t + 0.06);
      p.write(s, t + 0.06);
      idx.push(s.beatIndex);
    }
    expect(idx.map((i) => i - idx[0])).toEqual([0, 1, 2, 3, 4]);
    expect(p.tempo.grid).toBeNull();
  });

  it('hold builds (no roll ladder), release drops at once; the next 4 hits are its bar', () => {
    const p = live();
    press(p, 1);
    p.spaceDown(2);
    const b = run(p, 2, 6);
    expect(b[b.length - 1].section).toBe('build');
    expect(b[b.length - 1].buildProgress).toBeGreaterThan(0.2);
    expect(b.every((x) => x.rollRate === 0 && !x.gap)).toBe(true);
    p.spaceUp(6.003);
    const s = state();
    p.update(6.004);
    p.write(s, 6.004);
    expect(s.section).toBe('drop');
    expect(s.dropTime).toBe(6.003);
    press(p, 6.5);
    p.update(6.6);
    p.write(s, 6.6);
    expect(Math.floor(s.barPhase * 4)).toBe(1); // second "beat" of the drop's bar (the release was the 1)
  });

  it('switching back to the clock keeps the tapped tempo', () => {
    const p = new Performer();
    tapIn(p, 4, 1);
    p.setLive(true, 3);
    press(p, 4);
    p.setLive(false, 5);
    const s = state();
    p.update(5);
    p.write(s, 5);
    expect(s.bpm).toBeCloseTo(128, 6);
  });
});
