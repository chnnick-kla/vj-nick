import * as THREE from 'three';
import { Director, type DirectorFrame } from '../director/director.ts';
import type { MusicState, Section } from '../state/musicState.ts';
import { BeatGate } from './beatGate.ts';
import { FlashLimiter } from './flashLimiter.ts';
import { PALETTES, toneColors, type Rgb } from './palettes.ts';
import { Params } from '../params.ts';
import { PostChain } from './post.ts';
import type { SceneFactory, VisualScene } from './scenes/types.ts';
import { Strobe } from './strobe.ts';

const BLACKOUT_TAU = 0.08;
/** Output brightness lost at full inhale (pre-drop break), so the drop lands from near-dark. */
const INHALE_DIM = 0.6;
/** Trails at full: the previous output fades with this time constant (s). */
const TRAIL_TAU = 0.8;
/** RGB split at full: channel offset as a fraction of the width. */
const SPLIT_MAX = 0.015;
/** A scene's dt is capped here after the Speed parameter scales it. */
const MAX_SCENE_DT = 0.25;

/** A scene the renderer can show. `sections: []` keeps the auto director from ever picking it (camera). */
export interface SceneEntry {
  name: string;
  create: SceneFactory;
  /** Looks it has for the manual VJ's 1-9 keys (default 1). */
  variants?: number;
  sections?: readonly Section[];
}

/**
 * Owns the WebGL canvas, the active scene and the output chain:
 * director (scene, palette, intensity, drop flash) -> scene -> post (strobe, blackout, flash limiter).
 */
export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: THREE.WebGLRenderer;
  private readonly post: PostChain;
  private active: VisualScene | null = null;
  private activeIndex = -1;
  readonly beatGate = new BeatGate();
  readonly director: Director;
  readonly strobe = new Strobe();
  readonly limiter = new FlashLimiter();
  /** Fade to black (B). */
  blackout = false;
  private dim = 1;
  private palette: Rgb[] = [];
  private paletteKey = '';
  private dropFlashAllowed = false;
  private lastDropFlash = 0;
  private readonly white = new THREE.Color(1, 1, 1);
  private readonly strobeColor = new THREE.Color(1, 1, 1);
  /** Last director output, for the debug overlay. */
  frame: DirectorFrame | null = null;
  /** What the last frame's composite was given (tests, debug): overlay strength, scene and overall dim. */
  readonly output = { overlay: 0, sceneDim: 1, dim: 1, trail: 0 };
  /** Mix parameters (faders, knobs, the Mix panel): applied to every scene. */
  readonly params = new Params();
  private lastOutDim = 1;
  /** Manual VJ: the look (variation) to show, instead of the director's cue. */
  variationOverride: number | null = null;

  /** The window the canvas lives in: this one, or the pop-out output window (sizes and DPR come from it). */
  private host: Window = window;
  private readonly onResize = () => this.resize();

  constructor(
    container: HTMLElement,
    readonly scenes: SceneEntry[],
  ) {
    this.gl = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.gl.setClearColor(0x000000, 1);
    this.canvas = this.gl.domElement;
    this.canvas.id = 'output';
    container.prepend(this.canvas);
    this.post = new PostChain(this.gl);
    this.director = new Director({ sceneCount: scenes.length, sceneSections: scenes.map((e) => e.sections) });
    window.addEventListener('resize', this.onResize);
    this.resize();
  }

  /**
   * Move the canvas (and its live WebGL context) into `container` in window `win`: the pop-out output on a
   * projector, or back home. Rendering continues without a rebuild; size and pixel ratio follow the new window.
   */
  moveTo(win: Window, container: HTMLElement) {
    this.host.removeEventListener('resize', this.onResize);
    this.host = win;
    container.prepend(win.document.adoptNode(this.canvas));
    win.addEventListener('resize', this.onResize);
    this.resize();
  }

  get sceneName() {
    return this.active?.name ?? '';
  }

  get paletteName() {
    return PALETTES[this.director.paletteIndex].name;
  }

  /** Manual pick: locks the scene (auto-switching and drop cuts stop) until `autoScene()`. */
  setScene(index: number) {
    if (index < 0 || index >= this.scenes.length) return;
    this.director.setScene(index);
    this.show(index);
  }

  setSceneByName(name: string) {
    this.setScene(this.scenes.findIndex((s) => s.name === name));
  }

  autoScene() {
    this.director.unlockScene();
  }

  /** Add a scene (custom shaders). Returns its index. */
  addScene(entry: SceneEntry) {
    this.scenes.push(entry);
    this.syncDirector();
    return this.scenes.length - 1;
  }

  /** Swap a scene's factory (an edited custom shader); rebuilt at once if it is showing. */
  replaceScene(index: number, entry: SceneEntry) {
    if (index < 0 || index >= this.scenes.length) return;
    this.scenes[index] = entry;
    if (index === this.activeIndex) {
      this.active?.dispose();
      this.active = null;
      this.activeIndex = -1;
    }
  }

  /** Remove a scene by index; if it is showing, fall back to the first one. */
  removeScene(index: number) {
    if (index < 0 || index >= this.scenes.length) return;
    this.scenes.splice(index, 1);
    if (index === this.activeIndex) {
      this.active?.dispose();
      this.active = null;
      this.activeIndex = -1;
    } else if (index < this.activeIndex) this.activeIndex--;
    if (this.director.sceneIndex === index) this.director.sceneIndex = 0;
    else if (this.director.sceneIndex > index) this.director.sceneIndex--;
    this.syncDirector();
  }

  /** The raw WebGL2 context (compile checks for custom shaders). */
  get context(): WebGL2RenderingContext {
    return this.gl.getContext() as WebGL2RenderingContext;
  }

  /** Render-target size in device pixels. */
  get drawingSize() {
    return { x: this.post.sceneTarget.width, y: this.post.sceneTarget.height };
  }

  /**
   * Live mode at rest (no hold, no drop): the scene holds still between presses. Level-driven motion
   * (drift, breathing, jitter) fades out, so only the VJ's hits, the build and the drop move it.
   */
  restStill = false;
  /** 1 = the director's flow, 0 = still; eased so a settle or a build never snaps. */
  private flowMix = 1;

  render(state: Readonly<MusicState>, dt: number) {
    dt = Math.min(dt, 0.1);
    const now = performance.now() / 1000;
    const p = this.params;
    p.update(dt);
    const f = (this.frame = this.director.update(state, dt));
    this.show(f.sceneIndex);
    if (!this.active) return;

    const key = `${f.paletteIndex}:${state.section}`;
    if (key !== this.paletteKey) {
      this.paletteKey = key;
      this.palette = toneColors(PALETTES[f.paletteIndex], state.section);
    }
    this.active.palette = this.palette;
    // Limiter first, so this frame's beat pulses are already softened if the flash budget is tight.
    const blend = this.limiter.blend(now, dt);
    this.active.beatAmount = this.beatGate.update(state, dt) * this.limiter.pulseScale() * f.beatScale * p.value('pulse');
    const flowTo = this.restStill ? 0 : 1;
    this.flowMix += (flowTo - this.flowMix) * (1 - Math.exp(-dt / 0.25));
    if (Math.abs(flowTo - this.flowMix) < 0.005) this.flowMix = flowTo; // still means still
    this.active.flowAmount = f.intensity * this.flowMix;
    this.active.spin = p.value('spin') / 60;
    this.active.subdivision = f.subdivision;
    this.active.variation = this.variationOverride ?? f.variation;
    this.active.colorStep = f.colorStep;
    this.active.inhale = f.inhale;
    this.active.update(state, Math.min(dt * p.value('speed'), MAX_SCENE_DT));
    this.active.prerender?.(this.gl);
    this.gl.setRenderTarget(this.post.sceneTarget);
    this.gl.render(this.active.scene, this.active.camera);

    // The strobe runs on audio time, the limiter on performance time.
    const toLimiter = now - state.time;
    const s = this.strobe.update(state, {
      canStart: () => this.limiter.stats().damping === 0,
      recent: () => this.limiter.recentTimes().map((t) => t - toLimiter),
    });
    if (s.started !== null) {
      this.limiter.hold(s.started + toLimiter + 0.05);
      this.strobeColor.copy(brightest(this.palette)).lerp(this.white, 0.35);
    }
    if (s.finished) this.limiter.inject(s.finished.map((t) => ({ time: t.time + toLimiter, dir: t.dir })));
    // The drop hit asks the limiter once at its start; during a strobe burst the strobe is the hit.
    if (f.dropFlash > 0 && this.lastDropFlash === 0) this.dropFlashAllowed = !s.active && this.limiter.canFlash();
    this.lastDropFlash = f.dropFlash;
    const overlay = s.active ? s.overlay : this.dropFlashAllowed ? f.dropFlash : 0;
    this.dim += ((this.blackout ? 0 : 1) - this.dim) * (1 - Math.exp(-dt / BLACKOUT_TAU));

    // Blackout hides everything except the strobe: strobing on a black screen is a classic look, so while a
    // burst or flash runs the blackout only darkens the scene and the flashes punch through.
    const sceneDim = (1 - INHALE_DIM * f.inhale) * s.scene;
    const out = this.output;
    out.overlay = overlay;
    out.sceneDim = s.active ? sceneDim * this.dim : sceneDim;
    const master = p.value('master');
    out.dim = (s.active ? 1 : this.dim) * master;
    // Trails smear the scene. They pause while an overlay shows (a strobe burst's gaps stay dark, the drop
    // flash doesn't linger), and follow the output level: the previous frame is scaled by this frame's
    // dim / master change, so blackout and the master fader still fade in their own time.
    const trails = p.value('trails');
    const dimRatio = this.lastOutDim > 1e-4 ? Math.min(1, out.dim / this.lastOutDim) : 0;
    this.lastOutDim = out.dim;
    // Squared: the lower half of the fader is subtle smear, the top half long streaks.
    out.trail = s.active || overlay > 1e-3 || trails < 1e-3 ? 0 : Math.exp(-dt / (TRAIL_TAU * trails * trails)) * dimRatio;
    this.post.render({
      overlay, overlayColor: s.active ? this.strobeColor : this.white, sceneDim: out.sceneDim, dim: out.dim, blend,
      zoom: p.value('zoom'), split: p.value('split') * SPLIT_MAX, hue: (p.value('hue') * Math.PI) / 180, trail: out.trail,
    });
    void this.measure(now);
  }

  /** Draw calls etc. of the last frame, for the debug overlay and perf checks. */
  get stats() {
    return { calls: this.gl.info.render.calls, triangles: this.gl.info.render.triangles };
  }

  private syncDirector() {
    this.director.setSceneCount(this.scenes.length, this.scenes.map((e) => e.sections));
  }

  private show(index: number) {
    if (index === this.activeIndex || index < 0 || index >= this.scenes.length) return;
    this.active?.dispose();
    this.active = this.scenes[index].create();
    this.activeIndex = index;
    this.resize();
  }

  private async measure(time: number) {
    const m = await this.post.readMeasure();
    if (!m) return;
    this.limiter.measure(m.pixels, time);
    this.post.release(m.pixels);
  }

  private resize() {
    const w = Math.max(1, this.host.innerWidth);
    const h = Math.max(1, this.host.innerHeight);
    const dpr = Math.min(this.host.devicePixelRatio || 1, 2);
    if (dpr !== this.gl.getPixelRatio()) this.gl.setPixelRatio(dpr);
    this.gl.setSize(w, h);
    const size = this.gl.getDrawingBufferSize(new THREE.Vector2());
    this.post?.setSize(size.x, size.y);
    this.active?.resize(w, h, dpr);
  }
}

/** The palette colour with the highest luminance, as a linear THREE.Color (white if none). */
function brightest(palette: readonly Rgb[]): THREE.Color {
  const c = new THREE.Color(1, 1, 1);
  let best = -1;
  for (const [r, g, b] of palette) {
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (l > best) {
      best = l;
      c.setRGB(r, g, b, THREE.SRGBColorSpace);
    }
  }
  return c;
}
