/**
 * Which mode and variant the manual VJ is showing (PLAN.md Phase 7). Pure: no DOM.
 * - Q/W/E/T pick shapes / tunnel / camera / custom shaders. Pressing the active mode's key again steps to
 *   its next variant, so one finger can cycle looks.
 * - 1-9 pick a variant of the active mode (ignored past the mode's count).
 * Each mode remembers its own variant.
 */
export type Mode = 'shapes' | 'tunnel' | 'camera' | 'custom';
export const MODES: readonly Mode[] = ['shapes', 'tunnel', 'camera', 'custom'];
export const MODE_KEYS: Readonly<Record<string, Mode>> = { q: 'shapes', w: 'tunnel', e: 'camera', t: 'custom' };

export class Deck {
  mode: Mode = 'shapes';
  private readonly variants: Record<Mode, number> = { shapes: 0, tunnel: 0, camera: 0, custom: 0 };

  /** `count(mode)`: how many variants a mode has right now (custom: the saved shaders; 0 = unavailable). */
  constructor(private readonly count: (mode: Mode) => number) {}

  get variant() {
    return this.clamped(this.mode);
  }

  /** Returns whether anything changed. */
  select(mode: Mode): boolean {
    const n = this.count(mode);
    if (n <= 0) return false;
    if (mode === this.mode) {
      if (n === 1) return false;
      this.variants[mode] = (this.clamped(mode) + 1) % n;
      return true;
    }
    this.mode = mode;
    return true;
  }

  /** Pick variant `index` (0-based) of the active mode. Returns whether it changed. */
  pick(index: number): boolean {
    if (index < 0 || index >= this.count(this.mode) || index === this.variant) return false;
    this.variants[this.mode] = index;
    return true;
  }

  /** Show `mode` at `variant` (a recalled cue). Returns false if the mode has no such look right now. */
  set(mode: Mode, variant: number): boolean {
    if (variant < 0 || variant >= this.count(mode)) return false;
    this.mode = mode;
    this.variants[mode] = variant;
    return true;
  }

  /** The active mode lost its variants (e.g. the last custom shader was removed): fall back to shapes. */
  validate() {
    if (this.count(this.mode) <= 0) this.mode = 'shapes';
  }

  private clamped(mode: Mode) {
    const n = this.count(mode);
    return n > 0 ? Math.min(this.variants[mode], n - 1) : 0;
  }
}
