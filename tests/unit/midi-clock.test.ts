import { describe, expect, it } from 'vitest';
import { MidiClock, PPQN } from '../../src/midi/clock.ts';
import { TapTempo } from '../../src/manual/tapTempo.ts';
import { mulberry32 } from '../synth/voices.ts';

/** Feed `beats` beats of ticks at `bpm` from t0 (with +-jitter s of timestamp noise); returns the last grid. */
function play(c: MidiClock, bpm: number, t0: number, beats: number, jitter = 0, seed = 1) {
  const rand = mulberry32(seed);
  const tick = 60 / bpm / PPQN;
  let g = null;
  for (let i = 0; i < beats * PPQN; i++) g = c.tick(t0 + i * tick + (rand() * 2 - 1) * jitter) ?? g;
  return g;
}

describe('MIDI clock in', () => {
  it('fits the tempo from 24 PPQN ticks, within 0.1 BPM under 2 ms of jitter', () => {
    const c = new MidiClock();
    expect(c.tick(0)).toBeNull(); // not enough ticks yet
    const g = play(c, 128, 1, 8, 0.002)!;
    expect(Math.abs(g.bpm - 128)).toBeLessThan(0.1);
    expect(g.anchor).toBeNull(); // no Start: the phase is not the clock's
  });

  it('after a Start the first tick is the downbeat', () => {
    const c = new MidiClock();
    play(c, 120, 0, 2);
    c.start();
    const g = play(c, 174, 10, 4, 0.001)!;
    expect(Math.abs(g.bpm - 174)).toBeLessThan(0.1);
    expect(Math.abs(g.anchor! - 10)).toBeLessThan(0.003);
  });

  it('Stop gives the phase back; a long silence starts a new fit', () => {
    const c = new MidiClock();
    c.start();
    play(c, 128, 0, 4);
    c.stop();
    expect(play(c, 128, 1.875, 1)!.anchor).toBeNull();
    expect(c.running(2.8)).toBe(true);
    expect(c.running(5)).toBe(false);
    const g = play(c, 140, 10, 2)!; // a new tempo after the gap, not bent by the old one
    expect(Math.abs(g.bpm - 140)).toBeLessThan(0.05);
  });

  it('TapTempo.follow: a downbeat sets the grid (plus [ ] nudges); without one the beat position stays', () => {
    const t = new TapTempo();
    t.follow(128, null, 5);
    expect(t.grid).toEqual({ bpm: 128, anchor: 5 });
    const before = t.beatAt(7)!;
    t.follow(130, null, 7);
    const after = t.beatAt(7)!;
    expect(after.beat + after.phase).toBeCloseTo(before.beat + before.phase, 6);
    t.nudgePhase(0.01);
    t.follow(128, 20, 21);
    expect(t.grid!.anchor).toBeCloseTo(20.01, 6);
  });
});
