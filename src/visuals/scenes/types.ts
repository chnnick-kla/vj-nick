import type * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';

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
  /** dt in seconds since the previous frame (clamped to <= 0.1). */
  update(state: Readonly<MusicState>, dt: number): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

export type SceneFactory = () => VisualScene;
