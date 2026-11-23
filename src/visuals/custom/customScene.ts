import * as THREE from 'three';
import type { MusicState, Section } from '../../state/musicState.ts';
import type { VisualScene } from '../scenes/types.ts';
import { SOUND_TEXTURE_WIDTH, wrapShadertoy } from './shadertoy.ts';

/** A saved custom shader (see library.ts). */
export interface CustomShaderDef {
  id: string;
  name: string;
  /** Shadertoy "Image" source: mainImage(out vec4 fragColor, in vec2 fragCoord). */
  source: string;
  /** Author / licence (Shadertoy shaders default to CC BY-NC-SA 3.0). */
  credit?: string;
  added: number;
}

/** Everything a custom scene reads from outside: the sound texture bytes, output size, pointer. */
export interface CustomSceneDeps {
  /** Fill 512x2 bytes (row 0 FFT, row 1 waveform). */
  fillSound(out: Uint8Array): void;
  sampleRate: number;
  /** Render-target size in device pixels (what gl_FragCoord spans). */
  size(): { x: number; y: number };
  /** Shadertoy iMouse, device pixels, y up. */
  mouse(): readonly [number, number, number, number];
}

const SECTION_ID: Record<Section, number> = { calm: 0, build: 1, drop: 2, breakdown: 3 };
const DROP_PULSE_TAU = 0.5;

const vertexShader = /* glsl */ `
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Compile a wrapped shader on its own first, so errors come back as text instead of a broken scene.
 * Returns the info log, or null if it compiled.
 */
export function compileCheck(gl: WebGL2RenderingContext, fullSource: string): string | null {
  const sh = gl.createShader(gl.FRAGMENT_SHADER);
  if (!sh) return 'Could not create a shader (WebGL context lost?)';
  try {
    gl.shaderSource(sh, fullSource);
    gl.compileShader(sh);
    return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? null : gl.getShaderInfoLog(sh) || 'Compile failed (no log)';
  } finally {
    gl.deleteShader(sh);
  }
}

/** A Shadertoy-style shader as a VisualScene: one full-screen quad, iChannel0 = the sound texture. */
export function createCustomScene(def: CustomShaderDef, deps: CustomSceneDeps): VisualScene {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const soundBytes = new Uint8Array(SOUND_TEXTURE_WIDTH * 2);
  const sound = new THREE.DataTexture(soundBytes, SOUND_TEXTURE_WIDTH, 2, THREE.RedFormat, THREE.UnsignedByteType);
  sound.magFilter = sound.minFilter = THREE.LinearFilter;
  sound.needsUpdate = true;
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  black.needsUpdate = true;

  const uniforms: Record<string, THREE.IUniform> = {
    iResolution: { value: new THREE.Vector3(1, 1, 1) },
    iTime: { value: 0 },
    iTimeDelta: { value: 0 },
    iFrameRate: { value: 60 },
    iFrame: { value: 0 },
    iMouse: { value: new THREE.Vector4() },
    iDate: { value: new THREE.Vector4() },
    iSampleRate: { value: deps.sampleRate },
    iChannelTime: { value: [0, 0, 0, 0] },
    iChannelResolution: { value: [new THREE.Vector3(SOUND_TEXTURE_WIDTH, 2, 1), new THREE.Vector3(1, 1, 1), new THREE.Vector3(1, 1, 1), new THREE.Vector3(1, 1, 1)] },
    iChannel0: { value: sound },
    iChannel1: { value: black },
    iChannel2: { value: black },
    iChannel3: { value: black },
    uBpm: { value: 0 },
    uBeatPhase: { value: 0 },
    uBarPhase: { value: 0 },
    uBeatConfidence: { value: 0 },
    uBeatPulse: { value: 0 },
    uSub: { value: 0 },
    uBass: { value: 0 },
    uMid: { value: 0 },
    uHigh: { value: 0 },
    uEnergy: { value: 0 },
    uBuildProgress: { value: 0 },
    uSection: { value: 0 },
    uDropPulse: { value: 0 },
    uInhale: { value: 0 },
    uRoll: { value: 0 },
    uIntensity: { value: 1 },
  };

  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader: wrapShadertoy(def.source).fragment,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  let clock = 0;
  let frame = 0;
  let fps = 60;
  const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

  const self: VisualScene = {
    name: def.name,
    scene,
    camera,
    beatAmount: 1,
    flowAmount: 1,

    update(state: Readonly<MusicState>, dt: number) {
      clock += dt;
      fps += (1 / Math.max(dt, 1e-3) - fps) * 0.05;
      const u = uniforms;
      const size = deps.size();
      (u.iResolution.value as THREE.Vector3).set(size.x, size.y, 1);
      u.iTime.value = clock;
      u.iTimeDelta.value = dt;
      u.iFrameRate.value = fps;
      u.iFrame.value = frame++;
      (u.iMouse.value as THREE.Vector4).set(...deps.mouse());
      const d = new Date();
      (u.iDate.value as THREE.Vector4).set(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000);
      u.iChannelTime.value[0] = clock;

      deps.fillSound(soundBytes);
      sound.needsUpdate = true;

      const beatAmount = state.bpm > 0 ? clamp01(self.beatAmount ?? 1) : 0;
      u.uBpm.value = state.bpm;
      u.uBeatPhase.value = state.beatPhase;
      u.uBarPhase.value = state.barPhase;
      u.uBeatConfidence.value = state.beatConfidence;
      u.uBeatPulse.value = state.beatPulse * beatAmount;
      u.uSub.value = clamp01(state.levels.sub);
      u.uBass.value = clamp01(state.levels.bass);
      u.uMid.value = clamp01(state.levels.mid);
      u.uHigh.value = clamp01(state.levels.high);
      u.uEnergy.value = clamp01(state.energy);
      u.uBuildProgress.value = state.buildProgress;
      u.uSection.value = SECTION_ID[state.section];
      const sinceDrop = state.time - state.dropTime;
      u.uDropPulse.value = state.dropTime >= 0 && sinceDrop >= 0 ? Math.exp(-sinceDrop / DROP_PULSE_TAU) : 0;
      u.uInhale.value = clamp01(self.inhale ?? 0);
      u.uRoll.value = self.subdivision ?? 0;
      u.uIntensity.value = clamp01(self.flowAmount ?? 1);
    },

    resize() {
      // iResolution is read from deps.size() every frame (device pixels, like gl_FragCoord).
    },

    dispose() {
      scene.remove(quad);
      geometry.dispose();
      material.dispose();
      sound.dispose();
      black.dispose();
    },
  };
  return self;
}
