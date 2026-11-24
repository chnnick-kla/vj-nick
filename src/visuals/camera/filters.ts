/**
 * Camera-mode filters (PLAN.md Phase 7): one GLSL function `vec4 filt(vec2 uv)` each, in display (sRGB)
 * values. Written for this project; virtual-vj (no licence) was only a list of effect ideas.
 *
 * Feedback filters read their own previous output (`uPrev`) and run at half resolution in an off-screen
 * pass; the rest draw straight to the scene target. Everything reacts to the same inputs as the other
 * scenes: `uBeat` (beat pulse, already gated by beat confidence), `uBuild`, `uStep` (beat/roll counter),
 * `uSpin` (integrated rotation that holds still through the inhale), and the palette.
 */
export interface CameraFilter {
  name: string;
  feedback: boolean;
  glsl: string;
}

export const COMMON = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uCam;
uniform vec2 uCamSize;
uniform float uReady;
uniform float uMirror;
uniform sampler2D uPrev;
uniform sampler2D uGlyphs;
uniform vec2 uRes;
uniform float uAspect;
uniform float uTime;
uniform float uBeat;
uniform float uBuild;
uniform float uStep;
uniform float uSpin;
uniform float uEnergy;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;

const float TAU = 6.2831853;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Screen uv (0..1) -> camera uv, cropped to fill the screen (cover), mirrored like a selfie view.
vec2 coverUv(vec2 uv) {
  float ca = uCamSize.x / max(uCamSize.y, 1.0);
  vec2 p = uv - 0.5;
  if (uAspect > ca) p.y *= ca / uAspect; else p.x *= uAspect / ca;
  p += 0.5;
  if (uMirror > 0.5) p.x = 1.0 - p.x;
  return p;
}

// Until the camera runs (or if it's denied): soft drifting blobs, so every filter still has something to chew on.
vec3 fallback(vec2 uv) {
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  float v = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 c = 0.38 * vec2(sin(uTime * (0.31 + 0.17 * fi) + fi * 2.1), cos(uTime * (0.23 + 0.13 * fi) + fi * 1.3));
    v += 0.1 / (length(p - c) + 0.1);
  }
  float field = 0.28 + 0.14 * sin(p.x * 2.3 + uTime * 0.4) * cos(p.y * 2.9 - uTime * 0.3);
  return vec3(clamp(field + v * 0.3 - 0.15, 0.0, 1.0));
}

vec3 cam(vec2 uv) {
  vec3 c = uReady > 0.5 ? texture2D(uCam, coverUv(uv)).rgb : fallback(uv);
  // Webcams in a dark room: lift and stretch a little.
  return clamp((c - 0.02) * 1.2, 0.0, 1.0);
}
`;

const ascii = /* glsl */ `
vec4 filt(vec2 uv) {
  float cols = floor(mix(110.0, 64.0, uBuild));
  vec2 grid = vec2(cols, floor(cols / uAspect * 0.62)); // cells taller than wide, like text
  vec2 cell = floor(uv * grid);
  vec2 f = fract(uv * grid);
  float l = clamp(luma(cam((cell + 0.5) / grid)) * 1.3 + 0.12 * uBeat, 0.0, 1.0);
  float g = floor(l * 9.999);
  float glyph = texture2D(uGlyphs, vec2((g + f.x) / 10.0, f.y)).r;
  vec3 col = mix(uColA, mix(uColB, vec3(1.0), 0.6 * uBuild), l);
  return vec4(col * glyph * (0.3 + 0.9 * l), 1.0);
}
`;

const edges = /* glsl */ `
vec4 filt(vec2 uv) {
  vec2 px = 1.2 / uRes;
  float tl = luma(cam(uv + px * vec2(-1.0, 1.0))), t = luma(cam(uv + px * vec2(0.0, 1.0))), tr = luma(cam(uv + px * vec2(1.0, 1.0)));
  float l = luma(cam(uv + px * vec2(-1.0, 0.0))), r = luma(cam(uv + px * vec2(1.0, 0.0)));
  float bl = luma(cam(uv + px * vec2(-1.0, -1.0))), b = luma(cam(uv + px * vec2(0.0, -1.0))), br = luma(cam(uv + px * vec2(1.0, -1.0)));
  float gx = tr + 2.0 * r + br - tl - 2.0 * l - bl;
  float gy = tl + 2.0 * t + tr - bl - 2.0 * b - br;
  float e = smoothstep(0.1, 0.45, length(vec2(gx, gy)));
  vec3 hue = mix(uColA, uColB, 0.5 + 0.5 * sin(atan(gy, gx) * 2.0 + uTime * 0.7));
  vec3 now = hue * e * (1.0 + 0.5 * uBeat);
  // Trails drift outward a little, faster in a build.
  vec3 prev = texture2D(uPrev, uv - (uv - 0.5) * (0.004 + 0.012 * uBuild)).rgb;
  return vec4(max(now, prev * (0.84 + 0.1 * uBuild)), 1.0);
}
`;

const thermal = /* glsl */ `
vec3 heat(float t) {
  vec3 c = mix(vec3(0.0, 0.0, 0.08), vec3(0.12, 0.0, 0.6), smoothstep(0.0, 0.25, t));
  c = mix(c, vec3(0.8, 0.0, 0.6), smoothstep(0.2, 0.45, t));
  c = mix(c, vec3(1.0, 0.15, 0.0), smoothstep(0.4, 0.65, t));
  c = mix(c, vec3(1.0, 0.85, 0.0), smoothstep(0.6, 0.85, t));
  return mix(c, vec3(1.0), smoothstep(0.88, 1.0, t));
}
vec4 filt(vec2 uv) {
  float l = luma(cam(uv));
  l = clamp((l - 0.06) * 1.3 + 0.07 * uBeat + 0.25 * uBuild, 0.0, 1.0);
  return vec4(heat(l), 1.0);
}
`;

const glitch = /* glsl */ `
vec4 filt(vec2 uv) {
  float amt = 0.003 + 0.01 * uBeat + 0.02 * uBuild;
  // Torn rows change once per beat (or roll step), never per frame: they move the image, not its brightness.
  float seed = floor(uStep);
  float row = floor(uv.y * 24.0);
  float h = hash(vec2(row, seed));
  float shift = h > 0.82 - 0.3 * uBuild ? (hash(vec2(seed, row + 7.0)) - 0.5) * 0.12 * (0.3 + uBeat + uBuild) : 0.0;
  vec2 q = vec2(uv.x + shift, uv.y);
  vec3 c = vec3(cam(q + vec2(amt, 0.0)).r, cam(q).g, cam(q - vec2(amt, 0.0)).b);
  c *= 0.85 + 0.15 * sin(uv.y * uRes.y * 1.4);
  c = mix(c, c * mix(uColA, vec3(1.0), 0.5) * 1.4, 0.35);
  return vec4(c, 1.0);
}
`;

const kaleido = /* glsl */ `
vec4 filt(vec2 uv) {
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  float n = uBuild > 0.5 ? 8.0 : 6.0;
  float a = atan(p.y, p.x) + uSpin;
  float r = length(p);
  float w = TAU / n;
  a = abs(mod(a, w) - 0.5 * w);
  // The wedge we sample turns through the source image too (not just the output pattern).
  float sa = a + uSpin * 0.6;
  vec2 q = vec2(cos(sa), sin(sa)) * r * (1.0 - 0.08 * uBeat) * 0.75;
  // The wedge pans slowly across the image, so different parts flow through the mirrors.
  vec2 pan = 0.18 * vec2(sin(uSpin * 0.7), cos(uSpin * 0.5));
  vec3 c = cam(q / vec2(uAspect, 1.0) + 0.5 + pan);
  c = mix(c, c * mix(uColA, uColB, clamp(r * 1.5, 0.0, 1.0)) * 1.6, 0.45);
  return vec4(c * smoothstep(1.25, 0.25, r), 1.0);
}
`;

const halftone = /* glsl */ `
vec4 filt(vec2 uv) {
  float cells = mix(64.0, 96.0, uBuild);
  mat2 rot = mat2(0.7071, -0.7071, 0.7071, 0.7071);
  vec2 p = rot * (uv * vec2(uAspect, 1.0) * cells);
  vec2 cid = floor(p) + 0.5;
  vec2 f = p - cid;
  mat2 inv = mat2(0.7071, 0.7071, -0.7071, 0.7071);
  vec2 cuv = (inv * cid) / cells / vec2(uAspect, 1.0);
  float l = luma(cam(cuv));
  float rad = sqrt(clamp(l * 1.2, 0.0, 1.0)) * 0.56 * (1.0 + 0.2 * uBeat);
  float d = length(f);
  float aa = 1.5 * cells / uRes.y;
  float dotMask = smoothstep(rad, rad - aa, d);
  vec3 col = mix(uColA, uColB, l);
  return vec4(col * dotMask, 1.0);
}
`;

const mosaic = /* glsl */ `
vec4 filt(vec2 uv) {
  float cells = mix(44.0, 16.0, uBuild) * (1.0 - 0.2 * uBeat);
  vec2 g = vec2(floor(cells * uAspect), floor(cells));
  vec2 c = (floor(uv * g) + 0.5) / g;
  float l = luma(cam(c));
  // Posterize to the palette: shadows, mids, highlights.
  vec3 col = l < 0.3 ? uColC * (0.25 + l) : l < 0.6 ? uColB : mix(uColA, vec3(1.0), (l - 0.6) * 1.2);
  vec2 f = fract(uv * g);
  float gap = smoothstep(0.0, 0.07, min(min(f.x, f.y), min(1.0 - f.x, 1.0 - f.y)));
  return vec4(col * (0.45 + 0.6 * l) * gap, 1.0);
}
`;

const aura = /* glsl */ `
vec4 filt(vec2 uv) {
  vec3 c = cam(uv);
  float l = luma(c);
  vec4 prev = texture2D(uPrev, uv + vec2(0.0, 0.002)); // trails rise like smoke
  float m = smoothstep(0.035, 0.18, abs(l - prev.a));
  vec3 hue = mix(uColA, uColB, fract(uTime * 0.08 + uv.y * 0.7));
  vec3 trail = max(prev.rgb * (0.9 + 0.06 * uBuild), hue * m * (1.0 + 0.6 * uBeat));
  // alpha keeps this frame's luma for the next frame's motion test
  return vec4(max(trail, c * 0.2), l);
}
`;

const echo = /* glsl */ `
vec4 filt(vec2 uv) {
  vec2 p = uv - 0.5;
  float a = 0.006 + 0.02 * uBeat;
  p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p * (1.035 + 0.04 * uBuild);
  vec2 s = p + 0.5;
  float inside = step(0.0, s.x) * step(s.x, 1.0) * step(0.0, s.y) * step(s.y, 1.0);
  vec3 prev = texture2D(uPrev, s).rgb * inside;
  vec3 c = cam(uv);
  float key = smoothstep(0.3, 0.55, luma(c)); // the bright parts of the image (you) stay live
  vec3 tint = mix(uColA, uColB, 0.5 + 0.5 * sin(uTime * 0.6));
  vec3 trail = prev * 0.9 * mix(vec3(1.0), tint * 1.3, 0.1);
  return vec4(mix(max(trail, c * 0.3), c * 1.05, key), 1.0);
}
`;

/** Order = the 1-9 keys. */
export const CAMERA_FILTERS: readonly CameraFilter[] = [
  { name: 'ascii', feedback: false, glsl: ascii },
  { name: 'neon edges', feedback: true, glsl: edges },
  { name: 'thermal', feedback: false, glsl: thermal },
  { name: 'glitch', feedback: false, glsl: glitch },
  { name: 'kaleido', feedback: false, glsl: kaleido },
  { name: 'halftone', feedback: false, glsl: halftone },
  { name: 'mosaic', feedback: false, glsl: mosaic },
  { name: 'aura', feedback: true, glsl: aura },
  { name: 'echo', feedback: true, glsl: echo },
];

/** Draw straight to the scene target (linear). */
export const MAIN_DIRECT = /* glsl */ `
void main() {
  vec4 c = filt(vUv);
  gl_FragColor = vec4(srgbToLinear(clamp(c.rgb, 0.0, 1.0)), 1.0);
}
`;
/** Feedback pass: store display values (and alpha) for the next frame. */
export const MAIN_STORE = /* glsl */ `
void main() {
  gl_FragColor = clamp(filt(vUv), 0.0, 1.0);
}
`;
export const COPY_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uPrev;
vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  gl_FragColor = vec4(srgbToLinear(texture2D(uPrev, vUv).rgb), 1.0);
}
`;
export const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
