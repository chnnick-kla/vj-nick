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

/** Output brightness lost at full inhale (pre-drop break), so the drop lands from near-dark. */
const INHALE_DIM = 0.6;
/** Trails at full: the previous output fades with this time constant (s). */
const TRAIL_TAU = 0.8;
/** RGB split at full: channel offset as a fraction of the width. */
const SPLIT_MAX = 0.015;
/** A scene's dt is capped here after the Speed parameter scales it. */
const MAX_SCENE_DT = 0.25;
/** Built scenes kept alive (the showing one included), so switching back compiles no shaders. */
const SCENE_CACHE = 4;
/** A custom shader showing at two context losses this close together (s) is taken to be the cause. */
const LOSS_REPEAT_S = 60;
/** The browser restores a lost context within a second or two; past this, say a reload is needed. */
const RESTORE_WAIT_MS = 5000;
/** Momentary trails (V held): at least this much of the Trails fader. */
const FX_TRAILS = 0.9;
/** Momentary glitch: how often its slices re-roll (per second). */
const GLITCH_RATE = 16;

/** Momentary FX, on while their key or pad is held (main.ts). */
export interface Fx {
  /** Hold the scene's last frame (the strobe, blackout and mix still work on top). */
  freeze: boolean;
  glitch: boolean;
  trails: boolean;
  invert: boolean;
}

/** A scene the renderer can show. `sections: []` keeps the auto director from ever picking it (camera). */
export interface SceneEntry {
  name: string;
  create: SceneFactory;
  /** Looks it has for the manual VJ's 1-9 keys (default 1). */
  variants?: number;
  sections?: readonly Section[];
  /** A user's custom shader: replaced by a built-in scene if it loses the GPU again or fails to recompile. */
  custom?: boolean;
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
  /** Built scenes by entry, least recently shown first (the active one is last). */
  private readonly built = new Map<SceneEntry, VisualScene>();
  /** The WebGL context is lost: nothing draws until the browser restores it. */
  contextLost = false;
  /** GPU status for the message line: text while lost or after a fallback (`ms`: how long), null = fine. */
  onContextStatus: (text: string | null, ms?: number) => void = () => {};
  /** A custom shader was replaced by a built-in scene after a graphics reset. */
  onFallback: () => void = () => {};
  private lostAt = -Infinity;
  private lostEntry: SceneEntry | null = null;
  private repeatLoss = false;
  private checkCompile = false;
  private restoreTimer = 0;
  readonly beatGate = new BeatGate();
  readonly director: Director;
  readonly strobe = new Strobe();
  readonly limiter = new FlashLimiter();
  /**
   * Blackout (B) and whiteout (N) cut the output on the very next frame, both ways (no fade). main.ts keeps
   * them exclusive. The flash limiter still low-passes the final output, so fast toggling is damped.
   * - Blackout: everything black except the strobe, which punches through (a classic look).
   * - Whiteout: solid white at the Master level; it wins over the scene, the strobe and the drop flash.
   */
  blackout = false;
  whiteout = false;
  readonly fx: Fx = { freeze: false, glitch: false, trails: false, invert: false };
  /** Last frame's blackout / whiteout (0 none, 1 black, 2 white): a change is a cut the limiter is told of. */
  private lastCut = 0;
  private palette: Rgb[] = [];
  private paletteKey = '';
  private dropFlashAllowed = false;
  private lastDropFlash = 0;
  private readonly white = new THREE.Color(1, 1, 1);
  private readonly strobeColor = new THREE.Color(1, 1, 1);
  /** Last director output, for the debug overlay. */
  frame: DirectorFrame | null = null;
  /** What the last frame's composite was given (tests, debug): overlay strength, scene and overall dim. */
  readonly output = { overlay: 0, sceneDim: 1, dim: 1, trail: 0, white: 0 };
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
    // The canvas keeps its listeners when it moves to the pop-out, so one pair covers both windows.
    this.canvas.addEventListener('webglcontextlost', this.onLost);
    this.canvas.addEventListener('webglcontextrestored', this.onRestored);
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
    this.evict(this.scenes[index]);
    this.scenes[index] = entry;
    if (index === this.activeIndex) {
      this.active = null;
      this.activeIndex = -1;
    }
  }

  /** Remove a scene by index; if it is showing, fall back to the first one. */
  removeScene(index: number) {
    if (index < 0 || index >= this.scenes.length) return;
    this.evict(this.scenes.splice(index, 1)[0]);
    if (index === this.activeIndex) {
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
    if (this.contextLost) return;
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
    // Limiter first, so this frame's beat pulses are already softened if the flash budget is tight. A blackout
    // or whiteout toggle is a deliberate cut: fast toggling holds the damping on (FlashLimiter.cut).
    const cutState = this.whiteout ? 2 : this.blackout ? 1 : 0;
    if (cutState !== this.lastCut) this.limiter.cut(now);
    const afterWhite = this.lastCut === 2 && cutState !== 2;
    this.lastCut = cutState;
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
    // Freeze: the scene target keeps its last frame (no update, no render).
    if (!this.fx.freeze) {
      this.active.update(state, Math.min(dt * p.value('speed'), MAX_SCENE_DT));
      this.active.prerender?.(this.gl);
      this.gl.setRenderTarget(this.post.sceneTarget);
      this.gl.render(this.active.scene, this.active.camera);
      if (this.checkCompile) {
        // First frame after a restore: a custom shader that no longer compiles gives way to a built-in scene.
        this.checkCompile = false;
        const broken = (this.gl.info.programs ?? []).some((p) => (p as { diagnostics?: { runnable: boolean } }).diagnostics?.runnable === false);
        if (broken && this.scenes[this.activeIndex]?.custom) return this.fallback('did not compile after the graphics reset');
      }
    }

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
    const dim = this.blackout ? 0 : 1;

    // Blackout hides everything except the strobe: strobing on a black screen is a classic look, so while a
    // burst or flash runs the blackout only darkens the scene and the flashes punch through.
    const sceneDim = (1 - INHALE_DIM * f.inhale) * s.scene;
    const out = this.output;
    out.overlay = overlay;
    out.sceneDim = s.active ? sceneDim * dim : sceneDim;
    const master = p.value('master');
    out.dim = (s.active ? 1 : dim) * master;
    out.white = this.whiteout ? master : 0;
    // Trails smear the scene. They pause while an overlay shows (a strobe burst's gaps stay dark, the drop
    // flash doesn't linger), and follow the output level: the previous frame is scaled by this frame's
    // dim / master change, so a blackout cuts clean and the master fader still fades in its own time. The
    // frame after a whiteout keeps nothing of it (the white must not smear out).
    const trails = this.fx.trails ? Math.max(FX_TRAILS, p.value('trails')) : p.value('trails');
    const dimRatio = this.lastOutDim > 1e-4 ? Math.min(1, out.dim / this.lastOutDim) : 0;
    this.lastOutDim = out.dim;
    // Squared: the lower half of the fader is subtle smear, the top half long streaks.
    out.trail = s.active || overlay > 1e-3 || trails < 1e-3 || afterWhite ? 0 : Math.exp(-dt / (TRAIL_TAU * trails * trails)) * dimRatio;
    this.post.render({
      overlay, overlayColor: s.active ? this.strobeColor : this.white, sceneDim: out.sceneDim, dim: out.dim, blend,
      zoom: p.value('zoom'), split: p.value('split') * SPLIT_MAX, hue: (p.value('hue') * Math.PI) / 180, trail: out.trail,
      white: out.white, invert: this.fx.invert, glitch: this.fx.glitch ? 1 : 0, seed: Math.floor(now * GLITCH_RATE) % 997,
    });
    void this.measure(now);
  }

  /** Draw calls etc. of the last frame, for the debug overlay and perf checks. */
  get stats() {
    return { calls: this.gl.info.render.calls, triangles: this.gl.info.render.triangles, programs: this.gl.info.programs?.length ?? 0 };
  }

  private syncDirector() {
    this.director.setSceneCount(this.scenes.length, this.scenes.map((e) => e.sections));
  }

  private show(index: number) {
    if (index === this.activeIndex || index < 0 || index >= this.scenes.length) return;
    const entry = this.scenes[index];
    const scene = this.built.get(entry) ?? entry.create();
    this.built.delete(entry);
    this.built.set(entry, scene); // most recent last
    for (const [e, s] of this.built) {
      if (this.built.size <= SCENE_CACHE) break;
      s.dispose();
      this.built.delete(e);
    }
    this.active = scene;
    this.activeIndex = index;
    this.resize();
  }

  /** Drop an entry's built scene (edited, removed, or the context is gone). */
  private evict(entry: SceneEntry | undefined) {
    if (!entry) return;
    this.built.get(entry)?.dispose();
    this.built.delete(entry);
  }

  private readonly onLost = (e: Event) => {
    e.preventDefault(); // asks the browser to restore the context
    this.contextLost = true;
    const entry = this.scenes[this.activeIndex] ?? null;
    const now = performance.now() / 1000;
    this.repeatLoss = !!entry?.custom && entry === this.lostEntry && now - this.lostAt < LOSS_REPEAT_S;
    this.lostEntry = entry;
    this.lostAt = now;
    // Everything on the GPU is gone: built scenes are rebuilt from their factories after the restore.
    for (const s of this.built.values()) s.dispose();
    this.built.clear();
    this.active = null;
    this.activeIndex = -1;
    this.post.reset();
    this.onContextStatus('Graphics reset by the browser: restoring the output…');
    clearTimeout(this.restoreTimer);
    this.restoreTimer = window.setTimeout(() => {
      if (this.contextLost) this.onContextStatus('Graphics lost and not coming back: reload the page (Cmd/Ctrl+R)');
    }, RESTORE_WAIT_MS);
  };

  /** three.js re-creates its GL state on restore; render targets, programs and textures re-upload on next use. */
  private readonly onRestored = () => {
    clearTimeout(this.restoreTimer);
    this.contextLost = false;
    this.post.reset();
    this.resize();
    this.onContextStatus(null);
    if (this.repeatLoss && this.lostEntry) {
      this.repeatLoss = false;
      this.activeIndex = this.scenes.indexOf(this.lostEntry);
      this.fallback('lost the graphics twice');
    } else this.checkCompile = true;
  };

  /** Replace the showing custom shader with the first built-in scene, and say why. */
  private fallback(why: string) {
    const entry = this.scenes[this.activeIndex];
    const to = this.scenes.findIndex((s) => !s.custom);
    if (!entry || to < 0) return;
    this.evict(entry);
    this.active = null;
    this.activeIndex = -1;
    this.setScene(to);
    this.onContextStatus(`Custom shader "${entry.name}" ${why}: switched to ${this.scenes[to].name}`, 10_000);
    this.onFallback();
  }

  private async measure(time: number) {
    const m = await this.post.readMeasure().catch(() => null); // fails while the context is lost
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
