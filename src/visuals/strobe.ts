import type { MusicState } from '../state/musicState.ts';

/** Hard photosensitive cap: never more than this many strobe flashes in any 1 s window. */
export const MAX_FLASHES_PER_SECOND = 3;
/** The strobe fires only when beat confidence is at least this. */
export const STROBE_MIN_BEAT_CONFIDENCE = 0.75;
/** One burst per drop, inside this many bars from the drop's downbeat. */
export const BURST_BARS = 2;
/** How long each flash stays on (s). */
export const FLASH_ON_SECONDS = 0.05;

/**
 * Drop-only strobe (PLAN.md Phase 3, plus user feedback: "don't overdo the strobe").
 * Off until the user turns it on. When on, it fires one flash per beat for the first BURST_BARS bars
 * of each drop, only while beat confidence >= 75%, at most 3 flashes in any second, and only when
 * the output flash limiter has headroom. Pure: returns the white overlay amount for this frame.
 */
export class Strobe {
  enabled = false;
  /** Flash onset times, for the rate cap and tests. */
  readonly flashes: number[] = [];
  private prevPhase = 1;
  private onUntil = -Infinity;

  /** `canFlash` is the flash limiter's go-ahead (a flash costs it two transitions). */
  update(state: Readonly<MusicState>, canFlash: () => boolean = () => true): number {
    const now = state.time;
    const wrapped = state.beatPhase < this.prevPhase - 0.5; // a new beat started
    this.prevPhase = state.beatPhase;
    while (this.flashes.length && this.flashes[0] <= now - 1) this.flashes.shift();

    if (this.enabled && wrapped && this.inBurst(state) && state.beatConfidence >= STROBE_MIN_BEAT_CONFIDENCE &&
      this.flashes.length < MAX_FLASHES_PER_SECOND && canFlash()) {
      this.flashes.push(now);
      this.onUntil = now + FLASH_ON_SECONDS;
    }
    if (!this.enabled) this.onUntil = -Infinity;
    return now < this.onUntil ? 1 : 0;
  }

  private inBurst(state: Readonly<MusicState>) {
    if (state.section !== 'drop' || state.dropTime < 0 || state.bpm <= 0) return false;
    const since = state.time - state.dropTime;
    return since >= -0.05 && since < BURST_BARS * 4 * (60 / state.bpm);
  }
}
