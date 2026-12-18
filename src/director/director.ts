import type { MusicState, Section } from '../state/musicState.ts';
import { palettesFor } from '../visuals/palettes.ts';

/** What the renderer should show this frame. */
export interface DirectorFrame {
  sceneIndex: number;
  paletteIndex: number;
  /** True on the frame the scene changes (a hard cut). */
  cut: boolean;
  /**
   * Layout cue for scenes (shapes: polygon and arrangement). Steps on drops, every 8 bars in a drop and
   * every 16 bars in calm; never in builds or breakdowns. Scenes change their look on this, not on their own bar clock.
   */
  variation: number;
  /** Colour cue: step to the next palette colour. Every bar in drops and builds, every 4 bars otherwise. */
  colorStep: number;
  /** 0..1 overall intensity (feeds the scenes' flowAmount). */
  intensity: number;
  /**
   * 0..1 white overlay for the drop hit (decays in ~0.25 s); 0 when the drop comes out of a break (the
   * inhale's release is the hit). The flash limiter still has the last word.
   */
  dropFlash: number;
  /** Build only: snare-roll steps per beat for scene motion (0 = none). */
  subdivision: number;
  /** 0..1, the pre-drop break: everything holds its breath until the drop (or eases back on a fake). */
  inhale: number;
  /**
   * 0..1 scale on beat-locked brightness pulses: 0 for the last ~2 s before an expected drop and in a
   * break, so the flash limiter has recovered and the drop hit gets a fresh budget.
   */
  beatScale: number;
}

export interface DirectorOptions {
  sceneCount: number;
  /** Optional per-scene section tags; untagged scenes can play anywhere. */
  sceneSections?: (readonly Section[] | undefined)[];
  /** Random source (tests pass a seeded one). */
  random?: () => number;
}

/**
 * How often the look changes, counted from the last drop's downbeat. Everything used to run on short fixed
 * clocks (polygon every bar, layout and palette every 4 bars), so calm sections never sat still.
 * - Palette every 16 bars; scene every 32 bars (calm only). Drops always cut.
 * - Variation (layout) every 8 bars in a drop, 16 in calm, never in builds/breakdowns.
 * - Colour step every bar in drops and builds, every 4 bars otherwise.
 */
const PALETTE_PHRASE_BEATS = 64;
const SCENE_PHRASE_BEATS = 128;
const VARIATION_BARS: Record<Section, number> = { calm: 16, build: 0, drop: 8, breakdown: 0 };
const COLOR_BARS: Record<Section, number> = { calm: 4, build: 1, drop: 1, breakdown: 4 };
/** A section change brings a new palette only if the old section lasted this long (stops calm/breakdown flicker repainting). */
const SECTION_PALETTE_MIN_BARS = 4;
/** Without a tempo there are no phrases: change on a timer instead. */
const NO_TEMPO_PALETTE_SECONDS = 30;
const NO_TEMPO_COLOR_SECONDS = 7.5;
const INTENSITY: Record<Section, number> = { calm: 0.75, build: 0.6, drop: 1, breakdown: 0.45 };
const INTENSITY_TAU = 0.6;
const DROP_FLASH_TAU = 0.25;
const DROP_FLASH_PEAK = 0.85;
/** The inhale comes in fast (breaks are 1-4 beats) and lets go gently after a fake drop. */
const INHALE_ATTACK_TAU = 0.06;
const INHALE_RELEASE_TAU = 0.25;
/** Inhale above this at the drop = the drop came out of a break (no white flash). */
const INHALE_HIT = 0.3;
/**
 * Quiet the beat pulses this long before the expected drop: the limiter's 1 s window must empty and its
 * damping (0.6 s) and pulse softening (~0.7 s) recover before the hit asks for a flash. ~1 bar at 128.
 */
const PRE_DROP_QUIET_SECONDS = 2;
const BEAT_SCALE_TAU = 0.15;
/**
 * dropConfidence tiers (src/audio/sections.ts). High: cut + white flash (and the strobe, which has its own
 * gate). Mid: cut only. Low: a drop palette and the intensity swell only, so a false drop doesn't slam.
 */
export const DROP_TIER_MID = 0.4;
export const DROP_TIER_HIGH = 0.7;

/**
 * Picks the scene and palette per section and drives the intensity curve (PLAN.md "Director").
 * - Drop: cut to a different scene and a drop palette on the drop's downbeat, flash, full intensity.
 * - Other section changes: new palette for the section on the next bar line.
 * - Steady sections: new palette every 16-beat phrase, new scene every 64 beats while calm.
 * - Build: the snare roll's subdivision for scene motion, and the "inhale" on a pre-drop break.
 * Pure: reads MusicState, no three.js or DOM.
 */
export class Director {
  sceneIndex = 0;
  paletteIndex = 0;
  /** P: keep the palette (drops, sections and phrases no longer change it; a cue or a direct set still does). */
  paletteLocked = false;
  /** Set when the user picks a scene by hand; auto scene changes (including drop cuts) stop. */
  sceneLocked = false;
  private readonly random: () => number;
  private intensity = INTENSITY.calm;
  private lastSection: Section = 'calm';
  private lastDropTime = -1;
  private lastBeat = -Infinity;
  private pendingPalette = false;
  private paletteTimer = 0;
  private colorTimer = 0;
  private flashStart = -Infinity;
  private inhale = 0;
  private variation = 0;
  private colorStep = 0;
  private sectionSince = 0;
  private flashFromInhale = false;
  /** The last drop's tier: no white flash (mid and low), and no snap to full intensity (low). */
  private flashNone = false;
  private swellOnly = false;
  private beatScale = 1;

  constructor(private readonly opts: DirectorOptions) {
    this.random = opts.random ?? Math.random;
  }

  /** Manual scene pick (keyboard). Locks the scene until `unlockScene`. */
  setScene(index: number) {
    this.sceneIndex = index;
    this.sceneLocked = true;
  }

  unlockScene() {
    this.sceneLocked = false;
  }

  /** Scenes were added or removed (custom scenes). */
  setSceneCount(n: number, tags?: (readonly Section[] | undefined)[]) {
    this.opts.sceneCount = n;
    if (tags) this.opts.sceneSections = tags;
    if (this.sceneIndex >= n) this.sceneIndex = 0;
  }

  update(state: Readonly<MusicState>, dt: number): DirectorFrame {
    let cut = false;
    const keptPalette = this.paletteIndex;
    const section = state.section;

    if (state.dropTime >= 0 && state.dropTime !== this.lastDropTime) {
      this.lastDropTime = state.dropTime;
      const tier = state.dropConfidence >= DROP_TIER_HIGH ? 2 : state.dropConfidence >= DROP_TIER_MID ? 1 : 0;
      if (!this.sceneLocked && tier >= 1) cut = this.changeScene('drop');
      this.paletteIndex = this.pick(palettesFor('drop'), this.paletteIndex);
      if (tier >= 1) this.variation++;
      this.flashStart = state.time;
      this.pendingPalette = false;
      // Out of a break the drop is the exhale: the dim snapping back to full brightness (plus the cut) is
      // the hit, and the break already spent a transition, so no white flash on top.
      this.flashFromInhale = this.inhale > INHALE_HIT;
      this.flashNone = tier < 2;
      this.swellOnly = tier === 0;
      this.inhale = 0;
    } else if (section !== this.lastSection && section !== 'drop') {
      const bar = state.bpm > 0 ? 240 / state.bpm : 2;
      if (state.time - this.sectionSince >= SECTION_PALETTE_MIN_BARS * bar) this.pendingPalette = true; // land it on the next bar line
    }
    if (section !== this.lastSection) this.sectionSince = state.time;
    this.lastSection = section;

    // Beat-clock events: bar lines and phrase boundaries, counted from the last drop's downbeat.
    const beat = this.absoluteBeat(state);
    if (beat !== null && beat !== this.lastBeat) {
      const fresh = beat > this.lastBeat && beat - this.lastBeat < 8; // not a jump after a reset
      this.lastBeat = beat;
      const rel = beat - Math.max(0, state.downbeatIndex);
      const afterDrop = state.time - this.flashStart > 60 / state.bpm; // the drop's own cut already changed things
      if (fresh && rel % 4 === 0 && afterDrop) {
        const barIndex = rel / 4;
        if (barIndex % COLOR_BARS[section] === 0) this.colorStep++;
        const v = VARIATION_BARS[section];
        if (v && barIndex % v === 0) this.variation++;
      }
      if (fresh && rel % 4 === 0 && this.pendingPalette) {
        this.pendingPalette = false;
        this.paletteIndex = this.pick(palettesFor(section), this.paletteIndex);
      } else if (fresh && rel % PALETTE_PHRASE_BEATS === 0 && section !== 'build' && afterDrop) {
        // (not right after a drop: its cut already changed the palette)
        this.paletteIndex = this.pick(palettesFor(section), this.paletteIndex);
        if (rel % SCENE_PHRASE_BEATS === 0 && section === 'calm' && !this.sceneLocked) cut = this.changeScene(section) || cut;
      }
    } else if (beat === null) {
      this.paletteTimer += dt;
      this.colorTimer += dt;
      if (this.colorTimer >= NO_TEMPO_COLOR_SECONDS) {
        this.colorTimer = 0;
        this.colorStep++;
      }
      if (this.pendingPalette || this.paletteTimer >= NO_TEMPO_PALETTE_SECONDS) {
        if (!this.pendingPalette) this.variation++;
        this.pendingPalette = false;
        this.paletteTimer = 0;
        this.paletteIndex = this.pick(palettesFor(section), this.paletteIndex);
      }
    }

    const target = section === 'build' ? INTENSITY.build + (1 - INTENSITY.build) * state.buildProgress : INTENSITY[section];
    this.intensity += (target - this.intensity) * (1 - Math.exp(-dt / INTENSITY_TAU));
    if (section === 'drop' && state.time - this.flashStart < 0.05 && !this.swellOnly) this.intensity = 1;

    const since = state.time - this.flashStart;
    const dropFlash = since >= 0 && since < 2 && !this.flashFromInhale && !this.flashNone ? DROP_FLASH_PEAK * Math.exp(-since / DROP_FLASH_TAU) : 0;

    const breath = section === 'build' && state.gap ? 1 : 0;
    this.inhale += (breath - this.inhale) * (1 - Math.exp(-dt / (breath > this.inhale ? INHALE_ATTACK_TAU : INHALE_RELEASE_TAU)));
    const subdivision = section === 'build' && state.bpm > 0 ? state.rollRate : 0;
    const quiet = section === 'build' && (state.gap || (state.expectedDrop >= 0 && state.expectedDrop - state.time < PRE_DROP_QUIET_SECONDS));
    this.beatScale += ((quiet ? 0 : 1) - this.beatScale) * (1 - Math.exp(-dt / BEAT_SCALE_TAU));
    if (section === 'drop' && state.time - this.flashStart < 0.05) this.beatScale = 1;
    if (this.paletteLocked) this.paletteIndex = keptPalette;
    return {
      sceneIndex: this.sceneIndex, paletteIndex: this.paletteIndex, cut, intensity: this.intensity, dropFlash,
      variation: this.variation, colorStep: this.colorStep, subdivision, inhale: this.inhale, beatScale: this.beatScale,
    };
  }

  /** Beat number at state.time (the tracker's index plus beats since its last beat), or null with no tempo. */
  private absoluteBeat(state: Readonly<MusicState>): number | null {
    if (state.bpm <= 0 || state.beatIndex < 0) return null;
    const period = 60 / state.bpm;
    return state.beatIndex + Math.floor(Math.max(0, state.time - state.lastBeatTime) / period + 1e-6);
  }

  /** Switch to a different scene allowed in `section`. Returns whether it changed. */
  private changeScene(section: Section): boolean {
    const n = this.opts.sceneCount;
    const tags = this.opts.sceneSections ?? [];
    let ids = Array.from({ length: n }, (_, i) => i).filter((i) => !tags[i] || tags[i]!.includes(section));
    if (ids.length === 0) ids = Array.from({ length: n }, (_, i) => i);
    const next = this.pick(ids, this.sceneIndex);
    const changed = next !== this.sceneIndex;
    this.sceneIndex = next;
    return changed;
  }

  /** Random choice from ids, avoiding `current` when there is another option. */
  private pick(ids: number[], current: number): number {
    const others = ids.filter((i) => i !== current);
    const pool = others.length ? others : ids;
    return pool[Math.floor(this.random() * pool.length) % pool.length];
  }
}
