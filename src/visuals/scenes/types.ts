import type * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';
import type { Rgb } from '../palettes.ts';

/**
 * A visual scene. The renderer owns the WebGLRenderer and calls these every frame.
 * Scenes read musicState only; they never touch audio or the DOM.
 */
export interface VisualScene {
  readonly name: string;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** 0..1 scale for beat-locked motion (pulses, flashes). The renderer sets it every frame from beat confidence (see beatGate.ts). */
  beatAmount?: number;
  /** 0..1 scale for continuous, energy-driven motion. */
  flowAmount?: number;
  /**
   * Build only: the snare-roll grid, as steps per beat (1/2/4/8; 0 = none). Predicted from the phrase
   * position (see SectionState.rollRate), so it runs on the tempo grid even while beatAmount is muted
   * (no kick in a build). Drive geometry with it (steps, surges), never brightness: 8 per beat is ~18 Hz.
   */
  subdivision?: number;
  /** Layout cue from the director (shapes: polygon + arrangement). Change the look when it changes, not per bar. */
  variation?: number;
  /** Colour cue from the director: step to the next palette colour when it changes. */
  colorStep?: number;
  /** 0..1 pre-drop break ("the inhale"): hold still, pull in. The renderer also dims the output. */
  inhale?: number;
  /** Mix "Spin": a steady extra rotation in turns per second (signed; 0 = none). */
  spin?: number;
  /** Current palette (sRGB 0..1), set by the renderer from the director. Step through neighbours per bar. */
  palette?: readonly Rgb[];
  /**
   * Scenes render into a linear render target. Built-in chunks (`#include <colorspace_fragment>`)
   * handle that; a shader that writes display (sRGB) values must convert them to linear itself.
   */
  /** dt in seconds since the previous frame (clamped to <= 0.1). */
  update(state: Readonly<MusicState>, dt: number): void;
  /**
   * Optional off-screen passes (feedback buffers), run after update and before the scene is drawn. The
   * renderer sets its own render target again afterwards.
   */
  prerender?(gl: THREE.WebGLRenderer): void;
  /** CSS size of the output, and its pixel ratio (the output may be on another screen than this window). */
  resize(width: number, height: number, pixelRatio?: number): void;
  dispose(): void;
}

export type SceneFactory = () => VisualScene;
