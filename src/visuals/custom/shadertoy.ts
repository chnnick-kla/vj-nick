// Shadertoy-style custom scenes (PLAN.md Phase 5): wrap a `mainImage(out vec4, in vec2)` shader into a
// complete GLSL ES 3.0 fragment shader with Shadertoy's inputs plus Drop's music uniforms.
// Pure: no three.js, no DOM, so it runs in Node tests.

/** Shadertoy's sound texture: 512 x 2, row 0 = FFT, row 1 = waveform (bytes, 0..255). */
export const SOUND_TEXTURE_WIDTH = 512;

/**
 * Drop's uniform contract, on top of Shadertoy's (iTime, iResolution, iChannel0 = sound, ...).
 * Documented in the custom panel and PLAN.md. All levels are 0..1.
 */
export const MUSIC_UNIFORMS = [
  ['uBpm', 'float', 'tempo (0 = none yet)'],
  ['uBeatPhase', 'float', '0..1 within the beat (0 = on the beat)'],
  ['uBarPhase', 'float', '0..1 within the 4-beat bar'],
  ['uBeatConfidence', 'float', 'is the music on the predicted beats right now'],
  ['uBeatPulse', 'float', '1 on the beat, decays; already faded out when the beat is unclear and limited by the flash limiter'],
  ['uSub', 'float', 'sub level (20-60 Hz), auto-gained'],
  ['uBass', 'float', 'bass level (60-250 Hz)'],
  ['uMid', 'float', 'mid level (250-4000 Hz)'],
  ['uHigh', 'float', 'high level (4 kHz+)'],
  ['uEnergy', 'float', 'overall loudness'],
  ['uBuildProgress', 'float', '0..1 through a buildup'],
  ['uSection', 'int', '0 calm, 1 build, 2 drop, 3 breakdown'],
  ['uDropPulse', 'float', '1 on a drop, decays over ~0.5 s'],
  ['uInhale', 'float', '0..1 the pre-drop break'],
  ['uRoll', 'float', 'build snare-roll steps per beat (1, 2, 4, 8; 0 = none)'],
  ['uIntensity', 'float', "the director's 0..1 intensity"],
] as const;

export type MusicUniform = (typeof MUSIC_UNIFORMS)[number][0];

const HEADER = `precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec3 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform float iFrameRate;
uniform int iFrame;
uniform vec4 iMouse;
uniform vec4 iDate;
uniform float iSampleRate;
uniform float iChannelTime[4];
uniform vec3 iChannelResolution[4];
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform sampler2D iChannel2;
uniform sampler2D iChannel3;
${MUSIC_UNIFORMS.map(([name, type]) => `uniform ${type} ${name};`).join('\n')}
out vec4 dropFragColor;
`;

const FOOTER = `
vec3 dropSrgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
void main() {
  vec4 c = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(c, gl_FragCoord.xy);
  // Shadertoy shaders write display (sRGB) values; Drop renders into a linear target.
  dropFragColor = vec4(dropSrgbToLinear(clamp(c.rgb, 0.0, 1.0)), 1.0);
}
`;

export interface WrappedShader {
  /** Fragment source without `#version` (three.js adds it for GLSL3). */
  fragment: string;
  /** Complete source for a raw compile check. */
  full: string;
}

export interface ShaderProblem {
  /** 1-based line in the user's source, or 0 if it can't be placed. */
  line: number;
  message: string;
}

/** Problems we can spot before compiling (clearer than the driver's messages). */
export function precheck(source: string): ShaderProblem[] {
  const code = stripComments(source);
  const out: ShaderProblem[] = [];
  if (!/\bvoid\s+mainImage\s*\(/.test(code)) {
    out.push({ line: 0, message: 'No mainImage found. Paste a Shadertoy "Image" shader: void mainImage(out vec4 fragColor, in vec2 fragCoord) { ... }' });
  }
  if (/\bvoid\s+main\s*\(\s*(void)?\s*\)/.test(code)) {
    out.push({ line: lineOf(source, /\bvoid\s+main\s*\(/), message: 'Remove main(): Drop calls mainImage itself (Shadertoy format).' });
  }
  if (/^[ \t]*#version/m.test(code)) {
    out.push({ line: lineOf(source, /^[ \t]*#version/m), message: 'Remove the #version line: Drop adds it (GLSL ES 3.0, like Shadertoy).' });
  }
  return out;
}

/** Wrap a Shadertoy Image shader. `#line 1` makes compile errors point at the user's own lines. */
export function wrapShadertoy(source: string): WrappedShader {
  const fragment = `${HEADER}#line 1\n${source}\n${FOOTER}`;
  return { fragment, full: `#version 300 es\n${fragment}` };
}

/**
 * Parse a GLSL info log ("ERROR: 0:12: 'foo' : undeclared identifier") into user-line problems. Lines past
 * the end of the user's source are in our wrapper (usually a missing or wrong mainImage).
 */
export function parseShaderLog(log: string, source: string): ShaderProblem[] {
  const userLines = source.split('\n').length;
  const out: ShaderProblem[] = [];
  for (const raw of log.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const m = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(l);
    if (!m) {
      if (!/^(?:ERROR|WARNING):\s*\d+\s+compilation errors?/.test(l)) out.push({ line: 0, message: l });
      continue;
    }
    const line = Number(m[1]);
    out.push(line >= 1 && line <= userLines ? { line, message: m[2] } : { line: 0, message: `(in Drop's wrapper, check mainImage's signature) ${m[2]}` });
  }
  return out;
}

/**
 * Fill Shadertoy's 512x2 sound texture from an AnalyserNode's byte data. Row 0: the first 512 FFT bins
 * (fftSize 2048: 0 to ~12 kHz at 48 kHz). Row 1: 512 waveform samples. Same layout as Shadertoy's
 * sound input, so music shaders work unchanged.
 */
export function fillSoundTexture(freq: ArrayLike<number>, wave: ArrayLike<number>, out: Uint8Array) {
  const w = SOUND_TEXTURE_WIDTH;
  for (let i = 0; i < w; i++) {
    out[i] = i < freq.length ? freq[i] : 0;
    out[w + i] = i < wave.length ? wave[i] : 128;
  }
}

function stripComments(s: string) {
  // Keep newlines so line numbers survive.
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');
}

function lineOf(source: string, re: RegExp) {
  const code = stripComments(source);
  const m = re.exec(code);
  return m ? code.slice(0, m.index).split('\n').length : 0;
}
