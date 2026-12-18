import { describe, expect, it } from 'vitest';
import { FeatureExtractor } from '../../src/audio/features.ts';
import { SPECTRUM_BINS, type Bands, type Feature } from '../../src/audio/types.ts';
import { GROOVES, makeTrack } from '../synth/tracks.ts';
import { addHat, mulberry32 } from '../synth/voices.ts';

const SR = 48000;
const FFT = 2048;
const HOP = 512;
const BANDS: (keyof Bands)[] = ['sub', 'bass', 'mid', 'high'];

function sine(freq: number, seconds: number, amp = 0.5, sr = SR): Float32Array {
  const out = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return out;
}

/** Feed pcm in blocks of the given sizes (cycled), collect all features. */
function extract(pcm: Float32Array, blockSizes: number[] = [pcm.length], sr = SR): Feature[] {
  const fx = new FeatureExtractor(sr);
  const out: Feature[] = [];
  for (let pos = 0, k = 0; pos < pcm.length; k++) {
    const n = blockSizes[k % blockSizes.length];
    out.push(...fx.push(pcm.subarray(pos, pos + n)));
    pos += n;
  }
  return out;
}

/** Frames whose window is completely filled with signal. */
const warm = (fs: Feature[]) => fs.filter((f) => f.time >= FFT / SR);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const argmax = (xs: ArrayLike<number>) => {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[best]) best = i;
  return best;
};

describe('FeatureExtractor', () => {
  it('frameRate = sampleRate / hopSize', () => {
    expect(new FeatureExtractor(48000).frameRate).toBeCloseTo(48000 / 512, 9);
    expect(new FeatureExtractor(44100).frameRate).toBeCloseTo(44100 / 512, 9);
    expect(new FeatureExtractor(48000, { fftSize: 1024, hopSize: 256 }).frameRate).toBeCloseTo(48000 / 256, 9);
  });

  it('emits one feature per hop, timed at the newest sample of the frame', () => {
    const n = SR; // 1 s
    const fs = extract(sine(440, 1));
    // Implementations may or may not emit frames before the first full FFT window.
    expect(fs.length).toBeGreaterThanOrEqual(Math.floor((n - FFT) / HOP) + 1);
    expect(fs.length).toBeLessThanOrEqual(Math.floor(n / HOP));
    for (let i = 1; i < fs.length; i++) expect(fs[i].time - fs[i - 1].time).toBeCloseTo(HOP / SR, 9);
    for (const f of fs) {
      // newest sample index is k*HOP - 1 (time = index/sr) or k*HOP (time = samples consumed / sr): allow 1 sample
      const samples = f.time * SR;
      const off = Math.abs(samples - Math.round(samples / HOP) * HOP);
      expect(off).toBeLessThanOrEqual(1 + 1e-6);
    }
    expect(fs[fs.length - 1].time).toBeLessThanOrEqual(n / SR + 1e-9);
    expect(fs[fs.length - 1].time).toBeGreaterThan(n / SR - HOP / SR - 1e-9);
  });

  it('routes sine tones to the right band (target band >= 2x every other band)', () => {
    const cases: [number, keyof Bands][] = [
      [40, 'sub'],
      [100, 'bass'],
      [1000, 'mid'],
      [8000, 'high'],
    ];
    for (const [freq, band] of cases) {
      const fs = warm(extract(sine(freq, 1)));
      const avg = Object.fromEntries(BANDS.map((b) => [b, mean(fs.map((f) => f.bands[b]))])) as unknown as Bands;
      for (const other of BANDS) {
        if (other === band) continue;
        expect(avg[band], `${freq} Hz: ${band}=${avg[band]} vs ${other}=${avg[other]}`).toBeGreaterThanOrEqual(2 * avg[other]);
      }
    }
  });

  it('spectrum has SPECTRUM_BINS finite non-negative values, ordered low to high', () => {
    const peakBin = (freq: number) => {
      const fs = warm(extract(sine(freq, 0.5)));
      const f = fs[Math.floor(fs.length / 2)];
      expect(f.spectrum).toBeInstanceOf(Float32Array);
      expect(f.spectrum.length).toBe(SPECTRUM_BINS);
      for (const v of f.spectrum) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }
      return argmax(f.spectrum);
    };
    const bins = [100, 1000, 8000].map(peakBin);
    expect(bins[0]).toBeLessThan(bins[1]);
    expect(bins[1]).toBeLessThan(bins[2]);
  });

  it('rms of a 0.5-amplitude sine is ~0.354 (within 3%)', () => {
    for (const f of warm(extract(sine(1000, 0.5)))) {
      expect(f.rms).toBeGreaterThan(0.3536 * 0.97);
      expect(f.rms).toBeLessThan(0.3536 * 1.03);
    }
  });

  it('silence gives zero energy, zero flux, no NaN', () => {
    for (const f of extract(new Float32Array(SR / 2))) {
      expect(f.rms).toBe(0);
      expect(f.flux).toBe(0);
      expect(f.lowFlux).toBe(0);
      for (const b of BANDS) expect(f.bands[b]).toBe(0);
      for (const v of f.spectrum) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('a DC offset is blocked before the FFT: the sub band and RMS read as without it; peak sees the raw input', () => {
    const clean = sine(40, 1, 0.3);
    const offset = clean.map((x) => x + 0.1);
    // After the blocker settles (its 5 Hz pole: ~32 ms) on the offset that starts at sample 0.
    const settled = (fs: Feature[]) => fs.filter((f) => f.time > 0.25);
    const a = settled(extract(clean)), b = settled(extract(offset));
    for (let i = 0; i < a.length; i++) {
      expect(Math.abs(b[i].bands.sub - a[i].bands.sub)).toBeLessThan(0.02 * a[i].bands.sub);
      expect(Math.abs(b[i].rms - a[i].rms)).toBeLessThan(0.02 * a[i].rms);
    }
    expect(Math.max(...b.map((f) => f.peak))).toBeCloseTo(0.4, 2);
  });

  it('is independent of block size (one block vs 128-sample blocks vs random blocks)', () => {
    const { pcm } = makeTrack({ duration: 3, tempo: [{ bpm: 128 }], groove: GROOVES.house, noise: 0.05 });
    const rng = mulberry32(42);
    const randomSizes = Array.from({ length: 64 }, () => 1 + Math.floor(rng() * 997));
    const ref = extract(pcm);
    const close = (a: number, b: number) => Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a), Math.abs(b));
    for (const sizes of [[128], randomSizes]) {
      const got = extract(pcm, sizes);
      expect(got.length).toBe(ref.length);
      const bad: string[] = [];
      got.forEach((f, i) => {
        const r = ref[i];
        if (!close(f.time, r.time)) bad.push(`time@${i}`);
        if (!close(f.rms, r.rms) || !close(f.flux, r.flux) || !close(f.lowFlux, r.lowFlux)) bad.push(`scalar@${i}`);
        for (const b of BANDS) if (!close(f.bands[b], r.bands[b])) bad.push(`${b}@${i}`);
        for (let k = 0; k < SPECTRUM_BINS; k++) if (!close(f.spectrum[k], r.spectrum[k])) bad.push(`spec${k}@${i}`);
      });
      expect(bad.slice(0, 10)).toEqual([]);
    }
  });

  it('lowFlux spikes on every kick and stays quiet between kicks', () => {
    const track = makeTrack({ duration: 8, tempo: [{ bpm: 128 }], groove: GROOVES.kickOnly });
    const fs = extract(track.pcm, [128]);
    const maxIn = (from: number, to: number) => Math.max(0, ...fs.filter((f) => f.time >= from && f.time <= to).map((f) => f.lowFlux));
    const kicks = track.beats.filter((b) => b + 0.5 < track.duration);
    // A kick must show up within the frames whose window contains its onset (+2 hops of slack).
    const peaks = kicks.map((b) => maxIn(b, b + (FFT + 2 * HOP) / SR));
    const quiet = kicks.map((b) => maxIn(b + 0.2, b + 0.42));
    const med = median(peaks);
    expect(med).toBeGreaterThan(0);
    for (const p of peaks) expect(p).toBeGreaterThanOrEqual(0.5 * med);
    for (const q of quiet) expect(q).toBeLessThanOrEqual(0.1 * med);

    // Hats at the same level barely move lowFlux, but do move overall flux.
    const hats = new Float32Array(track.pcm.length);
    const rng = mulberry32(5);
    for (let t = 0.25; t < 7.5; t += 60 / 128 / 2) addHat(hats, SR, rng, t, 0.9);
    const hf = extract(hats, [128]);
    const hatLow = Math.max(...hf.map((f) => f.lowFlux));
    expect(hatLow).toBeLessThanOrEqual(0.2 * med);
    expect(Math.max(...hf.map((f) => f.flux))).toBeGreaterThan(5 * hatLow);
  });
});
