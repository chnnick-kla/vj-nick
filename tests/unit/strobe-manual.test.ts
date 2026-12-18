// Manual strobe (PLAN.md Phase 7): S fires a one-bar burst on the beat grid; holding S repeats it each bar.
// No beat-confidence gate (the VJ is the confidence), and the 3 flashes/s budget still holds when mashed.
import { describe, expect, it } from 'vitest';
import type { MusicState } from '../../src/state/musicState.ts';
import { BURST_BEATS, MANUAL_LATE, MAX_FLASHES_PER_SECOND, Strobe } from '../../src/visuals/strobe.ts';

const FPS = 60;

function state(bpm: number): MusicState {
  return {
    time: 0, bpm, confidence: 0, beatConfidence: 0, beatPhase: 0, barPhase: 0, beatIndex: 0, lastBeatTime: 0,
    bands: { sub: 0, bass: 0, mid: 0, high: 0 }, levels: { sub: 0, bass: 0, mid: 0, high: 0 },
    energy: 0.5, beatPulse: 0, section: 'calm', buildProgress: 0, sectionStart: 0, dropTime: -1, dropConfidence: 1, downbeatIndex: 0, rollRate: 0, expectedDrop: -1, gap: false,
    kickPresence: 1, spectrum: new Float32Array(0),
  };
}

function manualStrobe() {
  const s = new Strobe();
  s.enabled = true;
  s.onDrop = false;
  return s;
}

/** Run 60 fps from t0 to t1 on a beat grid starting at 0; `at(t)` may trigger. Returns blink onset times. */
function run(strobe: Strobe, bpm: number, t0: number, t1: number, at: (t: number) => void = () => {}, canStart = () => true) {
  const p = 60 / bpm;
  const s = state(bpm);
  const blinks: number[] = [];
  const transitions: number[] = [];
  let prevOverlay = 0, prevScene = 1;
  for (let i = Math.round(t0 * FPS); i <= Math.round(t1 * FPS); i++) {
    const t = i / FPS;
    at(t);
    const beat = Math.floor(t / p + 1e-9);
    s.time = t;
    s.beatIndex = beat;
    s.lastBeatTime = beat * p;
    s.beatPhase = t / p - beat;
    const f = strobe.update(s, { canStart, recent: () => [] });
    if (f.overlay && !prevOverlay) blinks.push(t);
    // the output's brightness: overlay on top of the scene level
    const lum = f.overlay ? 1 : f.scene;
    const prevLum = prevOverlay ? 1 : prevScene;
    if (Math.abs(lum - prevLum) > 0.1) transitions.push(t);
    prevOverlay = f.overlay;
    prevScene = f.scene;
  }
  return { blinks, transitions };
}

function maxInWindow(times: number[], w = 1) {
  let best = 0;
  for (let i = 0; i < times.length; i++) best = Math.max(best, times.filter((t) => t >= times[i] && t < times[i] + w).length);
  return best;
}

describe('manual strobe', () => {
  it('does nothing until triggered, and ignores drops (onDrop off)', () => {
    const s = manualStrobe();
    const st = state(128);
    st.section = 'drop';
    st.dropTime = 0.5;
    st.time = 0.5;
    expect(s.update(st, { canStart: () => true, recent: () => [] }).active).toBe(false);
  });

  it('a press just after a beat starts the burst on that beat: 4 blinks on the beat grid', () => {
    const bpm = 128, p = 60 / bpm;
    const s = manualStrobe();
    const press = 8 * p + MANUAL_LATE / 2;
    const { blinks } = run(s, bpm, 0, 8 * p + 6 * p, (t) => Math.abs(t - press) < 0.5 / FPS && s.trigger());
    expect(blinks.length).toBe(BURST_BEATS);
    // first blink on the next frame after the press, then on beats 9, 10, 11
    expect(blinks[0] - press).toBeLessThan(2 / FPS);
    for (let i = 1; i < blinks.length; i++) expect(Math.abs(blinks[i] - (8 + i) * p)).toBeLessThan(1.5 / FPS);
  });

  it('a press mid-beat waits for the next beat', () => {
    const bpm = 128, p = 60 / bpm;
    const s = manualStrobe();
    const press = 8 * p + 0.5 * p;
    const { blinks } = run(s, bpm, 0, 16 * p, (t) => Math.abs(t - press) < 0.5 / FPS && s.trigger());
    expect(Math.abs(blinks[0] - 9 * p)).toBeLessThan(1.5 / FPS);
  });

  it('held: bursts repeat each bar until let go', () => {
    const bpm = 128, p = 60 / bpm;
    const s = manualStrobe();
    const { blinks } = run(s, bpm, 0, 4 * 4 * p - 0.01, (t) => {
      if (Math.abs(t - 0.01) < 0.5 / FPS) s.trigger(true);
      if (Math.abs(t - 2 * 4 * p - 0.1) < 0.5 / FPS) s.untrigger(); // let go in bar 3
    });
    // bars 1 and 2, plus the bar running when let go (it finishes)
    expect(blinks.length).toBe(3 * BURST_BEATS);
  });

  it('mashing or holding never exceeds 3 flashes in any 1 s, at 100-200 BPM', () => {
    for (const bpm of [100, 128, 150, 174, 200]) {
      const s = manualStrobe();
      const { blinks, transitions } = run(s, bpm, 0, 12, (t) => {
        if (Math.round(t * FPS) % 6 === 0) s.trigger(true); // every 100 ms
      });
      expect(maxInWindow(blinks), `${bpm} BPM blinks`).toBeLessThanOrEqual(MAX_FLASHES_PER_SECOND);
      expect(maxInWindow(transitions), `${bpm} BPM transitions`).toBeLessThanOrEqual(2 * MAX_FLASHES_PER_SECOND);
    }
  });

  it('refused while the limiter is damping: retries on the next beats for one bar, then gives up', () => {
    const bpm = 128, p = 60 / bpm;
    // damping clears after 2 beats: the burst starts on beat 3 (pressed in beat 0)
    let s = manualStrobe();
    let damping = true;
    let r = run(s, bpm, 0, 12 * p, (t) => {
      if (Math.abs(t - 0.2) < 0.5 / FPS) s.trigger();
      if (t >= 2.5 * p) damping = false;
    }, () => !damping);
    expect(r.blinks.length).toBe(BURST_BEATS);
    expect(Math.abs(r.blinks[0] - 3 * p)).toBeLessThan(1.5 / FPS);
    // damping for longer than a bar: nothing, and no late surprise burst
    s = manualStrobe();
    damping = true;
    r = run(s, bpm, 0, 16 * p, (t) => {
      if (Math.abs(t - 0.2) < 0.5 / FPS) s.trigger();
      if (t >= 6 * p) damping = false;
    }, () => !damping);
    expect(r.blinks.length).toBe(0);
  });

  it('needs a tempo', () => {
    const s = manualStrobe();
    s.trigger();
    const st = state(0);
    st.time = 1;
    expect(s.update(st, { canStart: () => true, recent: () => [] }).active).toBe(false);
  });

  it('a press mid-beat does not hold the limiter before its beat (the scene is never unwatched)', () => {
    const s = manualStrobe();
    const bpm = 120, p = 0.5;
    const st = state(bpm);
    const step = (t: number) => {
      const beat = Math.floor(t / p + 1e-9);
      st.time = t;
      st.beatIndex = beat;
      st.lastBeatTime = beat * p;
      return s.update(st, { canStart: () => true, recent: () => [] });
    };
    step(100.25);
    s.trigger();
    let f = step(100.26);
    expect(f.active).toBe(false);
    expect(f.started).toBeNull();
    f = step(100.49);
    expect(f.active).toBe(false);
    f = step(100.5);
    expect(f.active).toBe(true);
    expect(f.started).not.toBeNull();
  });

  it('reset (mode switch) ends a running burst and forgets its history, even across a clock jump', () => {
    const s = manualStrobe();
    const st = state(128);
    st.time = 100;
    st.lastBeatTime = 100;
    s.trigger(true);
    expect(s.update(st, { canStart: () => true, recent: () => [] }).active).toBe(true);
    s.reset();
    s.onDrop = true;
    st.time = 40; // auto's AudioContext clock
    st.lastBeatTime = 40;
    const f = s.update(st, { canStart: () => true, recent: () => [] });
    expect(f.active).toBe(false);
    expect(f.scene).toBe(1);
    expect(s.flashes.length).toBe(0);
  });

  it('a quick tap (keyup before the next frame) still fires; a tap during a burst does not queue another', () => {
    const bpm = 128, p = 60 / bpm;
    const s = manualStrobe();
    const { blinks } = run(s, bpm, 0, 10 * p, (t) => {
      if (Math.abs(t - 0.05) < 0.5 / FPS) {
        s.trigger(true);
        s.untrigger();
      }
      if (Math.abs(t - 2.2 * p) < 0.5 / FPS) {
        s.trigger(true); // mid-burst tap
        s.untrigger();
      }
    });
    expect(blinks.length).toBe(BURST_BEATS);
  });
});

describe('live single flash', () => {
  it('one blink on the next frame, the scene untouched, then back to normal', () => {
    const s = manualStrobe();
    const st = state(143);
    st.time = 5;
    s.flash();
    const f0 = s.update(st, { canStart: () => true, recent: () => [] });
    expect(f0.overlay).toBe(1);
    expect(f0.scene).toBe(1);
    let blinks = 1;
    let prev = 1;
    for (let t = 5 + 1 / FPS; t < 6; t += 1 / FPS) {
      st.time = t;
      const f = s.update(st, { canStart: () => true, recent: () => [] });
      expect(f.scene).toBe(1);
      if (f.overlay && !prev) blinks++;
      prev = f.overlay;
    }
    expect(blinks).toBe(1);
  });

  it('mashing S: at most 3 flashes in any 1 s', () => {
    const s = manualStrobe();
    const { blinks } = run(s, 143, 0, 6, (t) => {
      if (Math.round(t * FPS) % 4 === 0) s.flash(); // 15 presses a second
    });
    expect(blinks.length).toBeGreaterThan(5);
    expect(maxInWindow(blinks)).toBeLessThanOrEqual(MAX_FLASHES_PER_SECOND);
  });
});

describe('uncapped strobe (the app default; ?safe=1 caps it)', () => {
  function uncapped() {
    const s = manualStrobe();
    s.capped = false;
    return s;
  }

  it('live: every press flashes, even 15 a second and while the limiter is damping', () => {
    const s = uncapped();
    const st = state(143);
    let presses = 0, flashed = 0;
    const push = s.flashes.push.bind(s.flashes);
    s.flashes.push = (...t: number[]) => ((flashed += t.length), push(...t));
    for (let i = 0; i < 2 * FPS; i++) {
      st.time = i / FPS;
      if (i % 4 === 0) {
        presses++;
        s.flash();
      }
      s.update(st, { canStart: () => false, recent: () => [] });
    }
    expect(flashed).toBe(presses);
  });

  it('manual: held bursts blink on every beat even at 200 BPM, with the limiter damping', () => {
    const s = uncapped();
    const bpm = 200, p = 60 / bpm;
    const { blinks } = run(s, bpm, 0, 8 * p - 0.01, (t) => {
      if (Math.abs(t - 0.01) < 0.5 / FPS) s.trigger(true);
    }, () => false);
    expect(blinks.length).toBe(8);
  });

  it('hands the limiter nothing afterwards (the scene is not dimmed for the strobe)', () => {
    const s = uncapped();
    const st = state(128);
    st.time = 1;
    s.flash();
    s.update(st, { canStart: () => true, recent: () => [] });
    let finished: unknown = null;
    for (let t = 1 + 1 / FPS; t < 1.5; t += 1 / FPS) {
      st.time = t;
      const f = s.update(st, { canStart: () => true, recent: () => [] });
      if (f.finished) finished = f.finished;
    }
    expect(finished).toEqual([]);
  });
});
