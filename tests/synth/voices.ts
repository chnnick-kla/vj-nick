// Deterministic drum/synth voices. Each add* function mixes one sound into `buf`
// starting at audio time t0 (seconds). The onset of every sound is exactly sample round(t0 * sr).

export type Rng = () => number;

/** Seeded PRNG (mulberry32), returns values in [0, 1). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function span(buf: Float32Array, sr: number, t0: number, dur: number): [number, number] {
  const start = Math.max(0, Math.round(t0 * sr));
  return [start, Math.min(buf.length, start + Math.round(dur * sr))];
}

/** Short fade at the end of a voice so it does not click. */
function tailFade(i: number, len: number, sr: number): number {
  const fade = 0.01 * sr;
  return i > len - fade ? (len - i) / fade : 1;
}

/** Kick: sine sweep ~150 -> 50 Hz with a fast exponential decay, 350 ms long. */
export function addKick(buf: Float32Array, sr: number, t0: number, amp = 0.9): void {
  const [s, e] = span(buf, sr, t0, 0.35);
  const len = 0.35 * sr;
  let phase = 0;
  for (let n = s; n < e; n++) {
    const i = n - s;
    const t = i / sr;
    phase += (2 * Math.PI * (50 + 100 * Math.exp(-t / 0.03))) / sr;
    const env = Math.exp(-t / 0.12) * Math.min(1, i / (0.0005 * sr)) * tailFade(i, len, sr);
    buf[n] += amp * env * Math.sin(phase);
  }
}

/** Closed hat: white noise through a 2nd-order difference (high-pass), ~50 ms decay. */
export function addHat(buf: Float32Array, sr: number, rng: Rng, t0: number, amp = 0.3, dur = 0.05): void {
  const [s, e] = span(buf, sr, t0, dur);
  let x1 = 0;
  let x2 = 0;
  for (let n = s; n < e; n++) {
    const t = (n - s) / sr;
    const x = rng() * 2 - 1;
    const hp = 0.25 * (x - 2 * x1 + x2);
    x2 = x1;
    x1 = x;
    buf[n] += amp * Math.exp(-t / (dur * 0.3)) * hp;
  }
}

/** Snare/clap: 190 Hz body plus high-passed noise, 200 ms. */
export function addSnare(buf: Float32Array, sr: number, rng: Rng, t0: number, amp = 0.5): void {
  const [s, e] = span(buf, sr, t0, 0.2);
  const len = 0.2 * sr;
  let x1 = 0;
  for (let n = s; n < e; n++) {
    const i = n - s;
    const t = i / sr;
    const x = rng() * 2 - 1;
    const noise = 0.5 * (x - x1);
    x1 = x;
    const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t / 0.04);
    buf[n] += amp * (0.5 * body + 0.7 * noise * Math.exp(-t / 0.06)) * tailFade(i, len, sr);
  }
}

/** Sub/bass note: sine with 5 ms attack, optional amplitude wobble (Hz). */
export function addBass(buf: Float32Array, sr: number, t0: number, dur: number, freq: number, amp = 0.35, wobbleHz = 0): void {
  const [s, e] = span(buf, sr, t0, dur);
  const len = e - s;
  for (let n = s; n < e; n++) {
    const i = n - s;
    const t = i / sr;
    const attack = Math.min(1, t / 0.005);
    const release = Math.min(1, (len - i) / (0.02 * sr));
    const wob = wobbleHz > 0 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * wobbleHz * t) : 1;
    buf[n] += amp * attack * release * wob * Math.sin(2 * Math.PI * freq * t);
  }
}

/** Uniform white noise between t0 and t1. */
export function addNoise(buf: Float32Array, sr: number, rng: Rng, amp: number, t0 = 0, t1 = buf.length / sr): void {
  const [s, e] = span(buf, sr, t0, t1 - t0);
  for (let n = s; n < e; n++) buf[n] += amp * (rng() * 2 - 1);
}

/** Riser: high-passed noise swelling in (quadratic) plus an upward sine sweep 300 -> 3000 Hz. */
export function addRiser(buf: Float32Array, sr: number, rng: Rng, t0: number, t1: number, amp = 0.4): void {
  const [s, e] = span(buf, sr, t0, t1 - t0);
  let x1 = 0;
  let phase = 0;
  for (let n = s; n < e; n++) {
    const p = (n - s) / (e - s);
    const x = rng() * 2 - 1;
    const hp = 0.5 * (x - x1);
    x1 = x;
    phase += (2 * Math.PI * 300 * Math.pow(10, p)) / sr;
    buf[n] += amp * (p * p * hp + 0.25 * p * Math.sin(phase));
  }
}

/** Crash: long high-passed noise burst (used on the drop). */
export function addCrash(buf: Float32Array, sr: number, rng: Rng, t0: number, amp = 0.3): void {
  addHat(buf, sr, rng, t0, amp, 1.2);
}

/** Pad: sustained C-major triad (262/330/392 Hz, all in the mid band) with slow attack and release. */
export function addPad(buf: Float32Array, sr: number, t0: number, t1: number, amp = 0.2): void {
  const [s, e] = span(buf, sr, t0, t1 - t0);
  const len = e - s;
  for (let n = s; n < e; n++) {
    const i = n - s;
    const t = i / sr;
    const env = Math.min(1, t / 0.5, (len - i) / (0.3 * sr));
    const v = Math.sin(2 * Math.PI * 262 * t) + Math.sin(2 * Math.PI * 330 * t) + Math.sin(2 * Math.PI * 392 * t);
    buf[n] += (amp / 3) * env * v;
  }
}
