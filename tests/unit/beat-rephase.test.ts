// The tracker locked onto the wrong phase must find the kick's phase once a groove arrives, even when
// kickPresence (measured on our own predicted beat) reads "no kick" because of that wrong phase.
// Case: a set starts on off-beat hats (the tracker locks to the hats), then a drop with four-on-the-floor
// and a rolling 16th bass comes in. Measured on our grid, the bass sits on every 16th, so the kick looks
// absent and the tracker would coast on the hats' phase through the whole drop.

import { describe, expect, it } from 'vitest';
import { analyzePcm } from '../../src/audio/offline.ts';
import { matchBeats } from '../synth/eval.ts';
import { beatGrid, renderGroove } from '../synth/tracks.ts';
import { mulberry32 } from '../synth/voices.ts';

const SR = 48000;
const BPM = 126;
const INTRO_BARS = 16;
const DROP_BARS = 24;

function makeHatsThenRollingDrop(seed: number) {
  const duration = 0.25 + ((INTRO_BARS + DROP_BARS) * 4 + 1) * (60 / BPM);
  const pcm = new Float32Array(Math.round(duration * SR));
  const rng = mulberry32(seed);
  const { beats: grid } = beatGrid([{ bpm: BPM }], 0.25, duration);
  const intro = INTRO_BARS * 4;
  renderGroove(pcm, SR, rng, grid, 0, intro, { hats: { steps: [2, 6, 10, 14], amp: 0.5 } });
  renderGroove(pcm, SR, rng, grid, intro, intro + DROP_BARS * 4, {
    kick: { steps: [0, 4, 8, 12], amp: 0.9 },
    hats: { steps: [2, 6, 10, 14], amp: 0.5 },
    bass: { steps: [...Array(16).keys()], amp: 0.45, freq: 55, lengthSteps: 0.9 },
  });
  let max = 0;
  for (const v of pcm) max = Math.max(max, Math.abs(v));
  for (let i = 0; i < pcm.length; i++) pcm[i] *= 0.95 / max;
  return { pcm, grid, dropTime: grid[intro], endTime: grid[intro + DROP_BARS * 4 - 1] };
}

describe('re-phasing onto the kick after a wrong-phase lock', () => {
  for (const seed of [1, 2]) {
    it(`seed ${seed}: the last 8 drop bars are on the kick`, () => {
      const t = makeHatsThenRollingDrop(seed);
      const r = analyzePcm(t.pcm, SR);
      const from = t.endTime - 8 * 4 * (60 / BPM);
      const m = matchBeats(r.beats.map((b) => b.time), t.grid, from, t.endTime);
      expect(m.matchedFraction).toBeGreaterThanOrEqual(0.9);
      expect(m.extra).toBeLessThanOrEqual(2);
      // Not asserted: beatConfidence stays low (~0.2) here even on the right phase. It compares the on-beat
      // onset with the 8ths and 16ths, and loud off-beat hats over a rolling bass are strong there. It is
      // the flash and strobe safety gate, so it is left as it is.
    });
  }
});
