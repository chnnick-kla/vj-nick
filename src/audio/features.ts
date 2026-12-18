import { SPECTRUM_BINS, type Bands, type Feature } from './types.ts';

export interface FeatureExtractorOptions {
  fftSize?: number; // default 2048
  hopSize?: number; // default 512
}

const BAND_EDGES: [keyof Bands, number, number][] = [
  ['sub', 20, 60],
  ['bass', 60, 250],
  ['mid', 250, 4000],
  ['high', 4000, Infinity],
];
const LOW_FLUX_MAX_HZ = 250;
/**
 * DC blocker before the FFT: a one-pole high-pass at this corner. A DC offset (cheap interfaces) leaks
 * into the lowest bins through the window, and the 20-60 Hz band is what the drop detector reads.
 */
const DC_BLOCK_HZ = 5;
const KICK_FLUX_MAX_HZ = 120;

/** Streaming FFT feature extractor. Push mono PCM in any block size; get one Feature per hop. */
export class FeatureExtractor {
  readonly frameRate: number;
  private readonly fftSize: number;
  private readonly hopSize: number;
  private readonly ring: Float32Array; // last fftSize samples, circular
  private ringPos = 0;
  private sinceHop = 0;
  private totalSamples = 0;
  private readonly dcPole: number;
  private dcX = 0;
  private dcY = 0;
  private peak = 0;
  private readonly window: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly mag: Float32Array;
  private readonly prevLog: Float32Array;
  private readonly bitrev: Uint32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly bandBins: [keyof Bands, number, number][];
  private readonly lowFluxBins: [number, number];
  private readonly kickFluxMax: number;
  private readonly specRanges: [number, number][];

  constructor(readonly sampleRate: number, opts: FeatureExtractorOptions = {}) {
    const n = (this.fftSize = opts.fftSize ?? 2048);
    this.hopSize = opts.hopSize ?? 512;
    if (n & (n - 1)) throw new Error('fftSize must be a power of 2');
    this.frameRate = sampleRate / this.hopSize;
    this.dcPole = 1 - (2 * Math.PI * DC_BLOCK_HZ) / sampleRate;
    this.ring = new Float32Array(n);
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.mag = new Float32Array(n / 2 + 1);
    this.prevLog = new Float32Array(n / 2 + 1);
    this.window = new Float32Array(n);
    for (let i = 0; i < n; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);

    const bits = Math.log2(n);
    this.bitrev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.bitrev[i] = r;
    }
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }

    const binHz = sampleRate / n;
    const nyqBin = n / 2;
    const toBin = (hz: number) => Math.min(nyqBin, Math.max(1, Math.round(hz / binHz)));
    this.bandBins = BAND_EDGES.map(([k, lo, hi]) => [k, toBin(lo), Math.max(toBin(lo) + 1, toBin(hi))]);
    this.lowFluxBins = [1, toBin(LOW_FLUX_MAX_HZ)];
    this.kickFluxMax = toBin(KICK_FLUX_MAX_HZ);

    // Log-spaced display bins from 20 Hz to Nyquist.
    const lo = Math.log(20);
    const hi = Math.log(sampleRate / 2);
    this.specRanges = [];
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const a = toBin(Math.exp(lo + ((hi - lo) * i) / SPECTRUM_BINS));
      const b = toBin(Math.exp(lo + ((hi - lo) * (i + 1)) / SPECTRUM_BINS));
      this.specRanges.push([a, Math.max(a + 1, b)]);
    }
  }

  push(samples: Float32Array): Feature[] {
    const out: Feature[] = [];
    const n = this.fftSize;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      this.peak = Math.max(this.peak, Math.abs(x));
      this.dcY = x - this.dcX + this.dcPole * this.dcY;
      this.dcX = x;
      this.ring[this.ringPos] = this.dcY;
      this.ringPos = (this.ringPos + 1) % n;
      this.totalSamples++;
      if (++this.sinceHop === this.hopSize) {
        this.sinceHop = 0;
        out.push(this.analyze());
        this.peak = 0;
      }
    }
    return out;
  }

  private analyze(): Feature {
    const n = this.fftSize;
    const { re, im, mag, window, ring, bitrev } = this;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const s = ring[(this.ringPos + i) % n]; // oldest -> newest
      sumSq += s * s;
      const j = bitrev[i];
      re[j] = s * window[i];
      im[j] = 0;
    }
    this.fft();

    const scale = 4 / n; // full-scale sine with Hann window -> ~1
    for (let k = 0; k <= n / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * scale;

    // Spectral flux on log-compressed magnitudes (robust to level).
    let flux = 0;
    let lowFlux = 0;
    let kickFlux = 0;
    const [lf0, lf1] = this.lowFluxBins;
    for (let k = 1; k <= n / 2; k++) {
      const l = Math.log1p(100 * mag[k]);
      const d = l - this.prevLog[k];
      this.prevLog[k] = l;
      if (d > 0) {
        flux += d;
        if (k >= lf0 && k < lf1) lowFlux += d;
        if (k >= lf0 && k < this.kickFluxMax) kickFlux += d;
      }
    }

    const bands = { sub: 0, bass: 0, mid: 0, high: 0 } as Bands;
    for (const [key, a, b] of this.bandBins) {
      let s = 0;
      for (let k = a; k < b; k++) s += mag[k];
      bands[key] = s / (b - a);
    }

    const spectrum = new Float32Array(SPECTRUM_BINS);
    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const [a, b] = this.specRanges[i];
      let m = 0;
      for (let k = a; k < b; k++) if (mag[k] > m) m = mag[k];
      const db = 20 * Math.log10(m + 1e-9);
      spectrum[i] = Math.min(1, Math.max(0, (db + 80) / 80));
    }

    return {
      time: this.totalSamples / this.sampleRate,
      bands,
      lowFlux,
      kickFlux,
      flux,
      rms: Math.sqrt(sumSq / n),
      peak: this.peak,
      spectrum,
    };
  }

  /** In-place iterative radix-2 FFT on re/im (input already bit-reversed). */
  private fft() {
    const n = this.fftSize;
    const { re, im, cos, sin } = this;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let j = 0; j < half; j++) {
          const wr = cos[j * step];
          const wi = sin[j * step];
          const a = start + j;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}
