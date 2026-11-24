import * as THREE from 'three';
import type { MusicState } from '../../state/musicState.ts';
import { CAMERA_FILTERS, COMMON, COPY_FRAGMENT, MAIN_DIRECT, MAIN_STORE, VERTEX } from '../camera/filters.ts';
import type { CameraSource } from '../camera/source.ts';
import { PALETTES, toneColors } from '../palettes.ts';
import type { VisualScene } from './types.ts';

/** Glyphs for the ASCII filter, darkest to brightest. */
const GLYPHS = ' .:-=+*#%@';
/** Feedback buffers run at this fraction of the output size (trails are soft anyway). */
const FEEDBACK_SCALE = 0.5;
const DEFAULT_PALETTE = toneColors(PALETTES[0], 'drop');

/**
 * Camera mode (PLAN.md Phase 7): the webcam through one of CAMERA_FILTERS, picked by `variation` (the
 * manual VJ's 1-9). Not in auto rotation (tagged `sections: []`): auto must never turn a camera on.
 */
export function createCameraScene(source: CameraSource): VisualScene {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geometry = new THREE.PlaneGeometry(2, 2);

  const video = new THREE.VideoTexture(source.video);
  video.colorSpace = THREE.NoColorSpace; // filters work on display values; the output converts to linear
  video.minFilter = video.magFilter = THREE.LinearFilter;
  video.generateMipmaps = false;
  const glyphs = glyphAtlas();

  const rtOptions = { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  let rtA = new THREE.WebGLRenderTarget(2, 2, rtOptions);
  let rtB = new THREE.WebGLRenderTarget(2, 2, rtOptions);

  const uniforms = {
    uCam: { value: video as THREE.Texture },
    uCamSize: { value: new THREE.Vector2(16, 9) },
    uReady: { value: 0 },
    uMirror: { value: 1 },
    uPrev: { value: rtA.texture as THREE.Texture },
    uGlyphs: { value: glyphs as THREE.Texture },
    uRes: { value: new THREE.Vector2(1280, 720) },
    uAspect: { value: 16 / 9 },
    uTime: { value: 0 },
    uBeat: { value: 0 },
    uBuild: { value: 0 },
    uStep: { value: 0 },
    uSpin: { value: 0 },
    uEnergy: { value: 0 },
    uColA: { value: new THREE.Vector3(1, 0.1, 0.66) },
    uColB: { value: new THREE.Vector3(0, 0.9, 1) },
    uColC: { value: new THREE.Vector3(0.3, 0.1, 0.8) },
  };
  // Shared uniform objects, separate uRes per pass (the feedback pass runs at its buffer's size).
  const fbRes = { value: new THREE.Vector2(640, 360) };
  const materials = CAMERA_FILTERS.map((f) => {
    const m = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: COMMON + f.glsl + (f.feedback ? MAIN_STORE : MAIN_DIRECT),
      uniforms: f.feedback ? { ...uniforms, uRes: fbRes } : uniforms,
      depthTest: false,
      depthWrite: false,
    });
    return m;
  });
  const copy = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: COPY_FRAGMENT,
    uniforms: { uPrev: { value: rtA.texture as THREE.Texture } },
    depthTest: false,
    depthWrite: false,
  });

  const quad = new THREE.Mesh(geometry, materials[0]);
  quad.frustumCulled = false;
  scene.add(quad);
  // The feedback pass draws its filter into a buffer through its own scene.
  const fbScene = new THREE.Scene();
  const fbQuad = new THREE.Mesh(geometry, materials[1]);
  fbQuad.frustumCulled = false;
  fbScene.add(fbQuad);

  let clock = 0;
  let spin = 0;
  let index = 0;
  let lastIndex = -1;
  let warmed = false;
  let outW = 1280, outH = 720;

  const self: VisualScene = {
    name: 'camera',
    scene,
    camera,
    beatAmount: 1,
    flowAmount: 1,

    update(state: Readonly<MusicState>, dt: number) {
      clock += dt;
      const beatAmt = state.bpm > 0 ? clamp01(self.beatAmount ?? 1) : 0;
      const flow = clamp01(self.flowAmount ?? 1);
      const build = clamp01(state.buildProgress);
      const inhale = clamp01(self.inhale ?? 0);
      const n = CAMERA_FILTERS.length;
      index = ((Math.floor(self.variation ?? 0) % n) + n) % n;

      const ready = source.ready;
      uniforms.uReady.value = ready ? 1 : 0;
      if (ready) uniforms.uCamSize.value.set(source.video.videoWidth, source.video.videoHeight);
      uniforms.uTime.value = clock % 1000;
      uniforms.uBeat.value = state.beatPulse * beatAmt;
      uniforms.uBuild.value = build;
      uniforms.uEnergy.value = state.energy * flow;
      // Beat counter for "once per beat" changes; per roll step in a build (capped at 4 per beat).
      const roll = Math.min(4, self.subdivision || 1);
      const beats = state.bpm > 0 ? state.beatIndex + state.beatPhase : clock * 2;
      uniforms.uStep.value = (beats * roll) % 4096;
      spin = (spin + dt * (0.05 + 0.25 * state.energy * flow) * (1 + 2 * build) * (1 - inhale)) % (Math.PI * 2 * 64);
      uniforms.uSpin.value = spin;

      const pal = self.palette?.length ? self.palette : DEFAULT_PALETTE;
      const step = self.colorStep ?? 0;
      const k = 1 - Math.exp(-dt * 5);
      const at = (i: number) => pal[(((step + i) % pal.length) + pal.length) % pal.length];
      lerpTo(uniforms.uColA.value, at(0), k);
      lerpTo(uniforms.uColB.value, at(1), k);
      lerpTo(uniforms.uColC.value, at(2), k);
    },

    prerender(gl: THREE.WebGLRenderer) {
      if (!warmed) {
        // Compile every filter now, so switching looks mid-set never hitches.
        warmed = true;
        const warm = new THREE.Scene();
        for (const m of [...materials, copy]) {
          const mesh = new THREE.Mesh(geometry, m);
          mesh.frustumCulled = false;
          warm.add(mesh);
        }
        gl.compile(warm, camera);
      }
      const f = CAMERA_FILTERS[index];
      if (index !== lastIndex) {
        lastIndex = index;
        // A fresh feedback filter starts from black, not from another filter's trails.
        if (f.feedback) for (const rt of [rtA, rtB]) clearTarget(gl, rt);
      }
      if (!f.feedback) {
        quad.material = materials[index];
        return;
      }
      uniforms.uPrev.value = rtA.texture;
      fbQuad.material = materials[index];
      gl.setRenderTarget(rtB);
      gl.render(fbScene, camera);
      [rtA, rtB] = [rtB, rtA];
      copy.uniforms.uPrev.value = rtA.texture;
      quad.material = copy;
    },

    resize(width: number, height: number, pixelRatio?: number) {
      uniforms.uAspect.value = width / Math.max(1, height);
      const dpr = pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
      outW = Math.max(2, Math.round(width * dpr));
      outH = Math.max(2, Math.round(height * dpr));
      uniforms.uRes.value.set(outW, outH);
      const fw = Math.max(2, Math.round(outW * FEEDBACK_SCALE)), fh = Math.max(2, Math.round(outH * FEEDBACK_SCALE));
      fbRes.value.set(fw, fh);
      rtA.setSize(fw, fh);
      rtB.setSize(fw, fh);
      lastIndex = -1; // buffers were reallocated: clear them
    },

    dispose() {
      geometry.dispose();
      for (const m of materials) m.dispose();
      copy.dispose();
      video.dispose();
      glyphs.dispose();
      rtA.dispose();
      rtB.dispose();
      // The stream itself stays open (cameraSource): coming back to camera mode is instant.
    },
  };
  return self;
}

function clearTarget(gl: THREE.WebGLRenderer, rt: THREE.WebGLRenderTarget) {
  gl.setRenderTarget(rt);
  gl.setClearColor(0x000000, 0);
  gl.clear(true, false, false);
  gl.setClearColor(0x000000, 1);
}

/** GLYPHS in one row of 32x32 white-on-black cells. */
function glyphAtlas(): THREE.CanvasTexture {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size * GLYPHS.length;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${size - 4}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < GLYPHS.length; i++) ctx.fillText(GLYPHS[i], i * size + size / 2, size / 2 + 1);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

function lerpTo(v: THREE.Vector3, c: readonly number[], k: number) {
  v.x += (c[0] - v.x) * k;
  v.y += (c[1] - v.y) * k;
  v.z += (c[2] - v.z) * k;
}

function clamp01(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
