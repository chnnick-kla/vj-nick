import * as THREE from 'three';

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Scene (zoom, RGB split, hue shift: the mix parameters; glitch, invert: momentary FX) + overlay (drop flash /
 * strobe), dimmed, trails (max against the decayed previous output), whiteout, then low-passed against the
 * previous output (flash limiter).
 * The mix parameters touch the scene only: the strobe and drop flash stay their own colour.
 */
const compositeShader = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uPrev;
uniform vec3 uOverlayColor; // linear
uniform float uOverlay;
uniform float uSceneDim;    // the scene only (strobe gaps, the inhale); the overlay stays full
uniform float uDim;         // everything (0 = blackout)
uniform float uBlend;       // 1 = new frame as is; < 1 = flash limiter damping
uniform float uZoom;        // >= 1, about the centre
uniform float uSplit;       // RGB split offset (UV units)
uniform mat3 uHue;          // hue rotation (identity = none)
uniform float uTrail;       // previous output kept this frame (0 = no trails)
uniform float uWhite;       // > 0: whiteout, solid white at this level (wins over everything but the limiter)
uniform float uInvert;      // 1 = invert the scene (momentary FX)
uniform float uGlitch;      // 1 = glitch: shifted slices and extra RGB split (momentary FX)
uniform float uSeed;        // the glitch's slices re-roll when this changes
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  vec2 uv = 0.5 + (vUv - 0.5) / uZoom;
  float split = uSplit;
  if (uGlitch > 0.0) {
    float band = floor(vUv.y * 24.0);
    if (hash(band + uSeed * 13.1) > 0.6) uv.x = fract(uv.x + (hash(band * 7.3 + uSeed) - 0.5) * 0.2 * uGlitch);
    split += 0.01 * uGlitch;
  }
  vec3 c;
  if (split > 0.0) {
    vec2 o = vec2(split, 0.0);
    c = vec3(texture2D(uScene, uv + o).r, texture2D(uScene, uv).g, texture2D(uScene, uv - o).b);
  } else c = texture2D(uScene, uv).rgb;
  c = max(uHue * c, 0.0);
  if (uInvert > 0.5) c = 1.0 - min(c, 1.0);
  c = mix(c * uSceneDim, uOverlayColor, uOverlay) * uDim;
  vec3 p = texture2D(uPrev, vUv).rgb;
  c = max(c, p * uTrail);
  if (uWhite > 0.0) c = vec3(uWhite);
  gl_FragColor = vec4(mix(p, c, uBlend), 1.0);
}
`;

/** Hue rotation about the grey axis (Rodrigues; Matrix3.set takes row-major arguments). */
export function hueMatrix(radians: number, out = new THREE.Matrix3()) {
  const c = Math.cos(radians), s = Math.sin(radians), k = (1 - c) / 3, r = Math.sqrt(1 / 3) * s;
  return out.set(
    c + k, k - r, k + r,
    k + r, c + k, k - r,
    k - r, k + r, c + k,
  );
}

/** Linear output to the screen. colorspace_fragment encodes to the renderer's sRGB output. */
const blitShader = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
void main() {
  gl_FragColor = vec4(clamp(texture2D(uSrc, vUv).rgb, 0.0, 1.0), 1.0);
  #include <colorspace_fragment>
}
`;

/** Exact 8x8 box average: 16 bilinear taps, each the mean of a 2x2 texel block. */
const downsampleShader = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uSrcTexel;
void main() {
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      vec2 o = vec2(float(x) * 2.0 - 3.0, float(y) * 2.0 - 3.0);
      sum += texture2D(uSrc, vUv + o * uSrcTexel).rgb;
    }
  }
  gl_FragColor = vec4(clamp(sum / 16.0, 0.0, 1.0), 1.0);
}
`;

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false });
  const scene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  scene.add(quad);
  return { scene, material, uniforms };
}

const linearTarget = () =>
  new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, colorSpace: THREE.LinearSRGBColorSpace });

export interface PostFrame {
  overlay: number;
  overlayColor: THREE.Color;
  /** Scene brightness under the overlay (strobe gaps, inhale). */
  sceneDim: number;
  /** Everything, overlay included (blackout). */
  dim: number;
  blend: number;
  /** Mix parameters (scene only). Defaults: no zoom, split, hue shift or trails. */
  zoom?: number;
  split?: number;
  hue?: number;
  trail?: number;
  /** Whiteout level (0 = off) and the momentary FX. */
  white?: number;
  invert?: boolean;
  glitch?: number;
  seed?: number;
}

/**
 * Final output chain: scene RT -> composite (overlay, blackout, limiter low-pass) -> output RT ->
 * screen. Each frame the output is also box-downsampled twice (8x8, 8x8) to ~1/64 size and read
 * back asynchronously for the flash limiter.
 */
export class PostChain {
  // No MSAA: scenes are full-screen quads that anti-alias in the shader, so it would only cost fill rate.
  readonly sceneTarget = linearTarget();
  private out = [linearTarget(), linearTarget()];
  private outIndex = 0;
  private readonly mid = linearTarget();
  readonly measureTarget = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly composite = pass(compositeShader, {
    uScene: { value: null },
    uPrev: { value: null },
    uOverlayColor: { value: new THREE.Color(1, 1, 1) },
    uOverlay: { value: 0 },
    uSceneDim: { value: 1 },
    uDim: { value: 1 },
    uBlend: { value: 1 },
    uZoom: { value: 1 },
    uSplit: { value: 0 },
    uHue: { value: new THREE.Matrix3() },
    uTrail: { value: 0 },
    uWhite: { value: 0 },
    uInvert: { value: 0 },
    uGlitch: { value: 0 },
    uSeed: { value: 0 },
  });
  private lastHue = 0;
  private readonly blit = pass(blitShader, { uSrc: { value: null } });
  private readonly down = pass(downsampleShader, { uSrc: { value: null }, uSrcTexel: { value: new THREE.Vector2() } });
  private readonly buffers: Uint8Array[] = [];
  private inFlight = 0;
  /** Bumped by reset(): reads started before it no longer count as in flight. */
  private generation = 0;
  private first = true;

  constructor(private readonly gl: THREE.WebGLRenderer) {}

  setSize(width: number, height: number) {
    this.sceneTarget.setSize(width, height);
    for (const t of this.out) t.setSize(width, height);
    const mw = Math.ceil(width / 8), mh = Math.ceil(height / 8);
    this.mid.setSize(mw, mh);
    this.measureTarget.setSize(Math.ceil(mw / 8), Math.ceil(mh / 8));
    this.buffers.length = 0;
    this.first = true;
  }

  /** Composite the scene target to the screen. Returns the measure size for readback. */
  render(f: PostFrame) {
    const gl = this.gl;
    const prev = this.out[this.outIndex];
    const next = this.out[1 - this.outIndex];
    const u = this.composite.uniforms;
    u.uScene.value = this.sceneTarget.texture;
    u.uPrev.value = prev.texture;
    (u.uOverlayColor.value as THREE.Color).copy(f.overlayColor);
    u.uOverlay.value = f.overlay;
    u.uSceneDim.value = f.sceneDim;
    u.uDim.value = f.dim;
    u.uBlend.value = this.first ? 1 : f.blend;
    u.uZoom.value = Math.max(1, f.zoom ?? 1);
    u.uSplit.value = f.split ?? 0;
    const hue = f.hue ?? 0;
    if (hue !== this.lastHue) {
      hueMatrix(hue, u.uHue.value as THREE.Matrix3);
      this.lastHue = hue;
    }
    u.uTrail.value = this.first ? 0 : (f.trail ?? 0);
    u.uWhite.value = f.white ?? 0;
    u.uInvert.value = f.invert ? 1 : 0;
    u.uGlitch.value = f.glitch ?? 0;
    u.uSeed.value = f.seed ?? 0;
    this.first = false;
    gl.setRenderTarget(next);
    gl.render(this.composite.scene, this.camera);
    this.outIndex = 1 - this.outIndex;

    this.downsample(next, this.mid);
    this.downsample(this.mid, this.measureTarget);

    this.blit.uniforms.uSrc.value = next.texture;
    gl.setRenderTarget(null);
    gl.render(this.blit.scene, this.camera);
  }

  /** Read the measured frame back without stalling. Resolves to null if too many reads are pending. */
  async readMeasure(): Promise<{ pixels: Uint8Array; width: number; height: number } | null> {
    const { width, height } = this.measureTarget;
    if (this.inFlight >= 3) return null;
    const buf = this.buffers.pop() ?? new Uint8Array(width * height * 4);
    const gen = this.generation;
    this.inFlight++;
    try {
      await this.gl.readRenderTargetPixelsAsync(this.measureTarget, 0, 0, width, height, buf);
      return gen === this.generation ? { pixels: buf, width, height } : null;
    } finally {
      if (gen === this.generation) this.inFlight--;
    }
  }

  /**
   * After a context loss: reads in flight belong to the old context (they may never settle), so stop
   * waiting for them, and start the next frame without blending against the (now undefined) previous output.
   */
  reset() {
    this.generation++;
    this.inFlight = 0;
    this.buffers.length = 0;
    this.first = true;
  }

  /** Hand a buffer from readMeasure back for reuse. */
  release(buf: Uint8Array) {
    if (buf.length === this.measureTarget.width * this.measureTarget.height * 4) this.buffers.push(buf);
  }

  private downsample(src: THREE.WebGLRenderTarget, dst: THREE.WebGLRenderTarget) {
    this.down.uniforms.uSrc.value = src.texture;
    (this.down.uniforms.uSrcTexel.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
    this.gl.setRenderTarget(dst);
    this.gl.render(this.down.scene, this.camera);
  }

  dispose() {
    for (const t of [this.sceneTarget, ...this.out, this.mid, this.measureTarget]) t.dispose();
    for (const p of [this.composite, this.blit, this.down]) p.material.dispose();
  }
}
