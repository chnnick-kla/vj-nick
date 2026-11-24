import { describe, expect, it } from 'vitest';
import { HINT_SNAP, MAX_BPM, RESET_GAP, TapTempo } from '../../src/manual/tapTempo.ts';

/** Seeded jitter so tests are repeatable. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function tapAt(tt: TapTempo, bpm: number, n: number, start = 10, jitter = 0, seed = 1) {
  const r = rng(seed);
  const p = 60 / bpm;
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = start + i * p + (r() * 2 - 1) * jitter;
    times.push(t);
    tt.tap(t);
  }
  return times;
}

describe('TapTempo', () => {
  it('has no tempo after one tap', () => {
    const tt = new TapTempo();
    tt.tap(1);
    expect(tt.grid).toBeNull();
  });

  it('two taps give the interval', () => {
    const tt = new TapTempo();
    tt.tap(1);
    tt.tap(1.5);
    expect(tt.grid!.bpm).toBeCloseTo(120, 6);
    expect(tt.grid!.anchor).toBeCloseTo(1, 6);
  });

  it('exact taps at 128 give 128 and put the downbeat on the first tap', () => {
    const tt = new TapTempo();
    tapAt(tt, 128, 8);
    expect(tt.grid!.bpm).toBeCloseTo(128, 6);
    expect(tt.grid!.anchor).toBeCloseTo(10, 6);
  });

  it('averages finger jitter (+-25 ms): 8 taps within 2%, 16 taps within 1 BPM, at 128 and 174', () => {
    for (const bpm of [128, 174]) {
      for (let seed = 1; seed <= 20; seed++) {
        const a = new TapTempo();
        tapAt(a, bpm, 8, 10, 0.025, seed);
        expect(Math.abs(a.grid!.bpm - bpm)).toBeLessThan(0.02 * bpm);
        const b = new TapTempo();
        tapAt(b, bpm, 16, 10, 0.025, seed);
        expect(Math.abs(b.grid!.bpm - bpm)).toBeLessThan(1);
        // At the last tap the grid sits within ~15 ms of the true beat.
        const lastBeat = 10 + 15 * (60 / bpm);
        const at = b.beatAt(lastBeat + 0.2)!;
        const err = Math.abs(at.beatTime - (lastBeat + Math.round((at.beatTime - lastBeat) / (60 / bpm)) * (60 / bpm)));
        expect(err).toBeLessThan(0.015);
      }
    }
  });

  it('a skipped beat still lands on the right beat number', () => {
    const tt = new TapTempo();
    const p = 60 / 128;
    for (const k of [0, 1, 2, 4, 5, 6]) tt.tap(10 + k * p); // beat 3 missed
    expect(tt.grid!.bpm).toBeCloseTo(128, 6);
    expect(tt.tapCount).toBe(6);
  });

  it('a pause longer than RESET_GAP starts a new series; a lone tap resyncs the 1 and keeps the BPM', () => {
    const tt = new TapTempo();
    tapAt(tt, 128, 4);
    const series = tt.seriesId;
    tt.tap(30);
    expect(tt.grid!.bpm).toBeCloseTo(128, 6);
    expect(tt.grid!.anchor).toBe(30);
    expect(tt.seriesId).toBe(series + 1);
    expect(30 - 10).toBeGreaterThan(RESET_GAP);
  });

  it('a new tempo after a reset replaces the old one', () => {
    const tt = new TapTempo();
    tapAt(tt, 128, 4);
    tapAt(tt, 140, 6, 40);
    expect(tt.grid!.bpm).toBeCloseTo(140, 6);
    expect(tt.grid!.anchor).toBeCloseTo(40, 6);
  });

  it('an off-grid tap starts a new series instead of bending the fit', () => {
    const tt = new TapTempo();
    const p = 60 / 128;
    tapAt(tt, 128, 4);
    tt.tap(10 + 3.5 * p); // half a beat off
    expect(tt.tapCount).toBe(1);
    expect(tt.grid!.bpm).toBeCloseTo(128, 6); // kept, resynced to the new tap
    expect(tt.grid!.anchor).toBeCloseTo(10 + 3.5 * p, 6);
  });

  it('round BPM snaps to a whole number and refits the phase', () => {
    const tt = new TapTempo();
    tt.roundBpm = true;
    tapAt(tt, 127.6, 8);
    expect(tt.grid!.bpm).toBe(128);
    expect(Math.abs(tt.grid!.anchor - 10)).toBeLessThan(0.02);
  });

  it('clamps absurd tempos', () => {
    const tt = new TapTempo();
    tt.tap(1);
    tt.tap(1.05);
    expect(tt.grid!.bpm).toBe(MAX_BPM);
  });

  it('beatAt: beat number, phase and beat time', () => {
    const tt = new TapTempo();
    tt.tap(0);
    tt.tap(0.5);
    const b = tt.beatAt(1.6)!;
    expect(b.beat).toBe(3);
    expect(b.phase).toBeCloseTo(0.2, 6);
    expect(b.beatTime).toBeCloseTo(1.5, 6);
    expect(tt.beatAt(-0.25)!.beat).toBe(-1);
  });

  it('nudges: phase moves the grid; BPM change keeps the current beat position', () => {
    const tt = new TapTempo();
    tt.tap(0);
    tt.tap(0.5);
    tt.nudgePhase(0.01);
    expect(tt.grid!.anchor).toBeCloseTo(0.01, 9);
    const before = tt.beatAt(10)!;
    tt.nudgeBpm(1, 10);
    expect(tt.grid!.bpm).toBeCloseTo(121, 9);
    const after = tt.beatAt(10)!;
    expect(after.beat).toBe(before.beat);
    expect(after.phase).toBeCloseTo(before.phase, 6);
  });

  it('clear removes the tempo', () => {
    const tt = new TapTempo();
    tapAt(tt, 128, 4);
    tt.clear();
    expect(tt.grid).toBeNull();
    expect(tt.beatAt(1)).toBeNull();
  });

  it('audio hint: a tapped BPM within 1.5% snaps to the detected one; the taps keep the phase', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const tt = new TapTempo();
      tt.hint = () => 135;
      tapAt(tt, 135, 16, 10, 0.025, seed);
      expect(tt.grid!.bpm).toBe(135);
      expect(tt.snapped).toBe(true);
      expect(Math.abs(tt.grid!.anchor - 10)).toBeLessThan(0.025);
    }
  });

  it('audio hint: half/double tempo snaps too, a far-off hint is ignored', () => {
    const a = new TapTempo();
    a.hint = () => 70;
    tapAt(a, 140.5, 6);
    expect(a.grid!.bpm).toBe(140);
    const b = new TapTempo();
    b.hint = () => 128;
    tapAt(b, 128 * (1 + 2 * HINT_SNAP), 6);
    expect(b.snapped).toBe(false);
    expect(b.grid!.bpm).toBeCloseTo(128 * (1 + 2 * HINT_SNAP), 6);
    const c = new TapTempo();
    c.hint = () => 0; // tracker unsure
    tapAt(c, 131, 4);
    expect(c.snapped).toBe(false);
  });

  it('a long steady run (past the tap window) stays one series with the 1 on the first tap', () => {
    const tt = new TapTempo();
    tapAt(tt, 120, 30);
    expect(tt.seriesId).toBe(1);
    expect(tt.tapCount).toBe(16);
    expect(tt.grid!.bpm).toBeCloseTo(120, 6);
    expect(tt.grid!.anchor).toBeCloseTo(10, 6);
  });

  it('audio hint: a confidently wrong tracker 3% off (131 vs 135) does not win', () => {
    const tt = new TapTempo();
    tt.hint = () => 131;
    tapAt(tt, 135, 8);
    expect(tt.snapped).toBe(false);
    expect(tt.grid!.bpm).toBeCloseTo(135, 6);
  });
});
