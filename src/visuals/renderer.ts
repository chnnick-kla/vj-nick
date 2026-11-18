import * as THREE from 'three';
import type { MusicState } from '../state/musicState.ts';
import { BeatGate } from './beatGate.ts';
import type { SceneFactory, VisualScene } from './scenes/types.ts';

/** Owns the WebGL canvas and the active scene. Post FX and layering come in Phase 4. */
export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: THREE.WebGLRenderer;
  private active: VisualScene | null = null;
  private activeIndex = -1;
  readonly beatGate = new BeatGate();

  constructor(
    container: HTMLElement,
    readonly scenes: { name: string; create: SceneFactory }[],
  ) {
    this.gl = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.gl.setClearColor(0x000000, 1);
    this.canvas = this.gl.domElement;
    this.canvas.id = 'output';
    container.prepend(this.canvas);
    window.addEventListener('resize', () => this.resize());
  }

  get sceneName() {
    return this.active?.name ?? '';
  }

  setScene(index: number) {
    if (index === this.activeIndex || index < 0 || index >= this.scenes.length) return;
    this.active?.dispose();
    this.active = this.scenes[index].create();
    this.activeIndex = index;
    this.resize();
  }

  setSceneByName(name: string) {
    this.setScene(this.scenes.findIndex((s) => s.name === name));
  }

  render(state: Readonly<MusicState>, dt: number) {
    if (!this.active) return;
    dt = Math.min(dt, 0.1);
    this.active.beatAmount = this.beatGate.update(state, dt);
    this.active.update(state, dt);
    this.gl.render(this.active.scene, this.active.camera);
  }

  /** Draw calls etc. of the last frame, for the debug overlay and perf checks. */
  get stats() {
    return { calls: this.gl.info.render.calls, triangles: this.gl.info.render.triangles };
  }

  private resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.gl.setSize(w, h);
    this.active?.resize(w, h);
  }
}
