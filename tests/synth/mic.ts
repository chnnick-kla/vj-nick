// Simulates playing a track through speakers into a laptop/phone mic: bass roll-off,
// room reverb, background noise. Used to check the tracker on "bad" input.
import { mulberry32 } from './voices.ts';

export interface MicOptions {
  /** High-pass corner (Hz). Laptop mics/speakers lose most energy below ~150 Hz. */
  highpassHz?: number;
  /** Reverb tail RT60 (s). 0 = dry. */
  rt60?: number;
  /** Reverb wet level, 0..1. */
  wet?: number;
  /** White-noise floor amplitude (crowd/room hum). */
  noise?: number;
  seed?: number;
}

/** Returns a new buffer: original -> 2x 2nd-order high-pass -> reverb -> + noise. */
export function throughMic(pcm: Float32Array, sr: number, o: MicOptions = {}): Float32Array {
  const out = Float32Array.from(pcm);
  const hp = o.highpassHz ?? 150;
  for (let pass = 0; pass < 2; pass++) biquadHighpass(out, sr, hp);
  const rt60 = o.rt60 ?? 0.6;
  if (rt60 > 0) reverb(out, sr, rt60, o.wet ?? 0.4);
  const rng = mulberry32(o.seed ?? 99);
  const n = o.noise ?? 0.02;
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] += n * (rng() * 2 - 1);
    peak = Math.max(peak, Math.abs(out[i]));
  }
  for (let i = 0; i < out.length; i++) out[i] *= 0.5 / peak;
  return out;
}

function biquadHighpass(x: Float32Array, sr: number, f: number) {
  const w = (2 * Math.PI * f) / sr, q = Math.SQRT1_2;
  const a = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = (1 + c) / 2, b1 = -(1 + c), b2 = (1 + c) / 2, a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i];
    const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    x[i] = y0;
  }
}

/** Schroeder reverb: 4 parallel combs + 2 allpasses. */
function reverb(x: Float32Array, sr: number, rt60: number, wet: number) {
  const dry = Float32Array.from(x);
  const acc = new Float32Array(x.length);
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round((ms / 1000) * sr);
    const g = Math.pow(10, (-3 * d) / (rt60 * sr));
    const buf = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      buf[i] = dry[i] + (i >= d ? g * buf[i - d] : 0);
      acc[i] += buf[i] / 4;
    }
  }
  for (const [ms, g] of [[5, 0.7], [1.7, 0.7]] as const) {
    const d = Math.round((ms / 1000) * sr);
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const xd = i >= d ? acc[i - d] : 0;
      const yd = i >= d ? y[i - d] : 0;
      y[i] = -g * acc[i] + xd + g * yd;
    }
    acc.set(y);
  }
  for (let i = 0; i < x.length; i++) x[i] = (1 - wet) * dry[i] + wet * acc[i];
}
