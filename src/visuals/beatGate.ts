import type { MusicState } from '../state/musicState.ts';

/**
 * How much beat-locked motion (punches, flashes) scenes may show, 0..1. First piece of the Phase 3
 * director. Below GATE_LO beat confidence, flashes are off and scenes run on energy (flow) only:
 * a flash on a wrong beat looks worse than no flash. Falls fast, rises a little slower.
 */
export const GATE_LO = 0.4;
export const GATE_HI = 0.7;
const RISE_SECONDS = 0.35;
const FALL_SECONDS = 0.15;

export class BeatGate {
  value = 0;

  update(state: Readonly<MusicState>, dt: number): number {
    const target = state.bpm > 0 ? smoothstep(GATE_LO, GATE_HI, state.beatConfidence) : 0;
    const tau = target > this.value ? RISE_SECONDS : FALL_SECONDS;
    this.value += (target - this.value) * (1 - Math.exp(-dt / tau));
    return this.value;
  }
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
