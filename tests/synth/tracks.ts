// Synthetic EDM tracks with ground truth.
//
// Ground-truth conventions:
// - A "beat" is a quarter note. Its time is the onset sample of whatever is on that grid point
//   (the first sample of the kick when there is one): sampleIndex / sampleRate, in seconds from
//   the start of the buffer. Beats with no kick (half-time, DnB, build) are still listed.
// - `beats[0]` is a downbeat; `downbeats` is every 4th beat starting at beats[0].
// - `tempo` lists {time, bpm}: the bpm from that beat time on.
// - `sections` (build/drop track only) are [start, end) in seconds. Labels use the app's names
//   (calm | build | drop | breakdown); the opening groove with a kick is labelled 'calm'.

import { addBass, addCrash, addHat, addKick, addNoise, addPad, addRiser, addSnare, mulberry32, type Rng } from './voices.ts';

export type SectionLabel = 'calm' | 'build' | 'drop' | 'breakdown';
export interface Section {
  label: SectionLabel;
  start: number;
  end: number;
}
export interface TempoPoint {
  time: number;
  bpm: number;
}
export interface SynthTrack {
  name: string;
  sampleRate: number;
  duration: number;
  pcm: Float32Array;
  beats: number[];
  downbeats: number[];
  tempo: TempoPoint[];
  sections: Section[];
  /** Named instants, e.g. buildStart / drop. */
  markers: Record<string, number>;
}

/** One instrument in a 16-step (one bar of 16th notes) pattern. */
export interface Part {
  steps: number[];
  amp: number;
}
export interface Groove {
  kick?: Part;
  snare?: Part;
  hats?: Part;
  ghostHats?: Part;
  bass?: Part & { freq: number; lengthSteps: number; wobblePerBeat?: number };
}

export const GROOVES = {
  kickOnly: { kick: { steps: [0, 4, 8, 12], amp: 0.9 } },
  kickHats: {
    kick: { steps: [0, 4, 8, 12], amp: 0.9 },
    hats: { steps: [2, 6, 10, 14], amp: 0.3 },
    ghostHats: { steps: [1, 3, 5, 7, 9, 11, 13, 15], amp: 0.1 },
  },
  house: {
    kick: { steps: [0, 4, 8, 12], amp: 0.9 },
    hats: { steps: [2, 6, 10, 14], amp: 0.3 },
    ghostHats: { steps: [1, 3, 5, 7, 9, 11, 13, 15], amp: 0.1 },
    bass: { steps: [2, 6, 10, 14], amp: 0.3, freq: 55, lengthSteps: 1.5 },
  },
  /** Half-time: kick on 1, snare on 3, hats on 8ths. */
  halfTime: {
    kick: { steps: [0], amp: 0.9 },
    snare: { steps: [8], amp: 0.6 },
    hats: { steps: [0, 2, 4, 6, 8, 10, 12, 14], amp: 0.25 },
  },
  /** Dubstep-ish: half-time drums plus a sustained wobble sub (2 wobbles per beat). */
  dubstep: {
    kick: { steps: [0], amp: 0.9 },
    snare: { steps: [8], amp: 0.6 },
    hats: { steps: [0, 2, 4, 6, 8, 10, 12, 14], amp: 0.2 },
    bass: { steps: [0], amp: 0.25, freq: 49, lengthSteps: 16, wobblePerBeat: 2 },
  },
  /** DnB two-step: kick on 1 and 3-and, snare on 2 and 4, hats on 8ths. */
  dnb: {
    kick: { steps: [0, 10], amp: 0.9 },
    snare: { steps: [4, 12], amp: 0.6 },
    hats: { steps: [0, 2, 4, 6, 8, 10, 12, 14], amp: 0.2 },
  },
} satisfies Record<string, Groove>;

/** Beat times starting at `offset`. Each tempo segment lasts `beats` beats (last one runs to the end). */
export function beatGrid(segments: { bpm: number; beats?: number }[], offset: number, untilTime: number): { beats: number[]; tempo: TempoPoint[] } {
  const beats: number[] = [];
  const tempo: TempoPoint[] = [];
  let t = offset;
  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    tempo.push({ time: t, bpm: seg.bpm });
    const last = si === segments.length - 1;
    for (let b = 0; last ? t < untilTime : b < (seg.beats ?? 0); b++) {
      beats.push(t);
      t += 60 / seg.bpm;
    }
  }
  beats.push(t); // one extra grid point so the last beat has a length
  return { beats, tempo };
}

export function bpmAt(track: Pick<SynthTrack, 'tempo'>, t: number): number {
  let bpm = track.tempo[0].bpm;
  for (const p of track.tempo) if (p.time <= t) bpm = p.bpm;
  return bpm;
}

/** Render `groove` over grid beats [fromBeat, toBeat). `grid` must contain toBeat + 1 entries. */
export function renderGroove(buf: Float32Array, sr: number, rng: Rng, grid: number[], fromBeat: number, toBeat: number, groove: Groove): void {
  const stepTime = (beat: number, sub: number) => grid[beat] + (sub / 4) * (grid[beat + 1] - grid[beat]);
  for (let b = fromBeat; b < toBeat; b++) {
    const barStep = (b % 4) * 4;
    for (let sub = 0; sub < 4; sub++) {
      const step = barStep + sub;
      const t = stepTime(b, sub);
      const stepDur = (grid[b + 1] - grid[b]) / 4;
      if (groove.kick?.steps.includes(step)) addKick(buf, sr, t, groove.kick.amp);
      if (groove.snare?.steps.includes(step)) addSnare(buf, sr, rng, t, groove.snare.amp);
      if (groove.hats?.steps.includes(step)) addHat(buf, sr, rng, t, groove.hats.amp);
      if (groove.ghostHats?.steps.includes(step)) addHat(buf, sr, rng, t, groove.ghostHats.amp);
      const bass = groove.bass;
      if (bass?.steps.includes(step)) {
        const wobbleHz = bass.wobblePerBeat ? bass.wobblePerBeat / (stepDur * 4) : 0;
        addBass(buf, sr, t, bass.lengthSteps * stepDur * 0.95, bass.freq, bass.amp, wobbleHz);
      }
    }
  }
}

function normalize(pcm: Float32Array, peak = 0.95): void {
  let max = 0;
  for (const v of pcm) max = Math.max(max, Math.abs(v));
  if (max > peak) for (let i = 0; i < pcm.length; i++) pcm[i] *= peak / max;
}

export interface TrackOptions {
  name?: string;
  sampleRate?: number;
  duration: number;
  /** Tempo segments; e.g. [{bpm: 124, beats: 32}, {bpm: 130}]. */
  tempo: { bpm: number; beats?: number }[];
  groove: Groove;
  /** Constant white-noise amplitude added over the whole track. */
  noise?: number;
  seed?: number;
  /** Time of the first beat (s). */
  offset?: number;
}

export function makeTrack(o: TrackOptions): SynthTrack {
  const sr = o.sampleRate ?? 48000;
  const rng = mulberry32(o.seed ?? 1);
  const pcm = new Float32Array(Math.round(o.duration * sr));
  const { beats: grid, tempo } = beatGrid(o.tempo, o.offset ?? 0.25, o.duration);
  const beatCount = grid.length - 1;
  renderGroove(pcm, sr, rng, grid, 0, beatCount, o.groove);
  if (o.noise) addNoise(pcm, sr, rng, o.noise);
  normalize(pcm);
  const beats = grid.slice(0, beatCount);
  return {
    name: o.name ?? 'track',
    sampleRate: sr,
    duration: o.duration,
    pcm,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    tempo,
    sections: [],
    markers: {},
  };
}

/** Silence or white noise only: no tempo. */
export function makeNoTempo(kind: 'silence' | 'noise', duration: number, sampleRate = 48000, seed = 7): SynthTrack {
  const pcm = new Float32Array(Math.round(duration * sampleRate));
  if (kind === 'noise') addNoise(pcm, sampleRate, mulberry32(seed), 0.3);
  return { name: kind, sampleRate, duration, pcm, beats: [], downbeats: [], tempo: [{ time: 0, bpm: 0 }], sections: [], markers: {} };
}

export interface BuildDropOptions {
  bpm?: number;
  sampleRate?: number;
  grooveBars?: number;
  buildBars?: number;
  dropBars?: number;
  /** Pre-drop break: the last N beats of the build are silent (default 0). */
  breakBeats?: number;
  seed?: number;
}

/**
 * Groove (house) -> build (kick and bass cut, hats stay, rising riser, snare roll that speeds up
 * from quarters to 8ths to 16ths to 32nds while getting louder) -> drop on a downbeat (kick + bass
 * back, crash). markers.buildStart / markers.drop are the first beat of the build / drop.
 */
export function makeBuildDrop(o: BuildDropOptions = {}): SynthTrack {
  const bpm = o.bpm ?? 128;
  const sr = o.sampleRate ?? 48000;
  const grooveBars = o.grooveBars ?? 16;
  const buildBars = o.buildBars ?? 8;
  const dropBars = o.dropBars ?? 4;
  const offset = 0.25;
  const totalBeats = (grooveBars + buildBars + dropBars) * 4;
  const period = 60 / bpm;
  const grid = Array.from({ length: totalBeats + 1 }, (_, i) => offset + i * period);
  const duration = grid[totalBeats] + 0.5;
  const rng = mulberry32(o.seed ?? 3);
  const pcm = new Float32Array(Math.round(duration * sr));

  const buildBeat = grooveBars * 4;
  const dropBeat = buildBeat + buildBars * 4;
  const buildStart = grid[buildBeat];
  const drop = grid[dropBeat];

  renderGroove(pcm, sr, rng, grid, 0, buildBeat, GROOVES.house);
  const breakBeats = o.breakBeats ?? 0;
  const soundEnd = dropBeat - breakBeats;
  renderGroove(pcm, sr, rng, grid, buildBeat, soundEnd, { hats: { steps: [0, 2, 4, 6, 8, 10, 12, 14], amp: 0.25 } });
  addRiser(pcm, sr, rng, buildStart, grid[soundEnd], 0.4);
  for (let bar = 0; bar < buildBars; bar++) {
    const p = bar / buildBars;
    const perBeat = bar === buildBars - 1 ? 8 : p < 0.5 ? 1 : p < 0.75 ? 2 : 4;
    const amp = 0.2 + 0.4 * p;
    for (let beat = 0; beat < 4; beat++) {
      if (buildBeat + bar * 4 + beat >= soundEnd) continue;
      const t0 = grid[buildBeat + bar * 4 + beat];
      for (let k = 0; k < perBeat; k++) addSnare(pcm, sr, rng, t0 + (k / perBeat) * period, amp);
    }
  }
  const dropGroove: Groove = { ...GROOVES.house, kick: { steps: [0, 4, 8, 12], amp: 1 }, bass: { ...GROOVES.house.bass, amp: 0.4 } };
  renderGroove(pcm, sr, rng, grid, dropBeat, totalBeats, dropGroove);
  addCrash(pcm, sr, rng, drop, 0.3);
  normalize(pcm);

  const beats = grid.slice(0, totalBeats);
  return {
    name: 'build-drop',
    sampleRate: sr,
    duration,
    pcm,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    tempo: [{ time: offset, bpm }],
    sections: [
      { label: 'calm', start: 0, end: buildStart },
      { label: 'build', start: buildStart, end: drop },
      { label: 'drop', start: drop, end: duration },
    ],
    markers: breakBeats ? { buildStart, drop, breakStart: grid[soundEnd] } : { buildStart, drop },
  };
}

export interface BreakdownOptions {
  bpm?: number;
  sampleRate?: number;
  introBars?: number;
  breakdownBars?: number;
  outroBars?: number;
  seed?: number;
}

/**
 * House groove -> kickless breakdown (no kick, no bass: a sustained pad plus off-beat hats on
 * steps 2/6/10/14 only) -> house groove again. markers.breakdownStart / markers.kickReturn are
 * the first beat of the breakdown / of the returning groove.
 */
export function makeBreakdown(o: BreakdownOptions = {}): SynthTrack {
  const bpm = o.bpm ?? 128;
  const sr = o.sampleRate ?? 48000;
  const introBars = o.introBars ?? 16;
  const breakdownBars = o.breakdownBars ?? 16;
  const outroBars = o.outroBars ?? 8;
  const offset = 0.25;
  const totalBeats = (introBars + breakdownBars + outroBars) * 4;
  const period = 60 / bpm;
  const grid = Array.from({ length: totalBeats + 1 }, (_, i) => offset + i * period);
  const duration = grid[totalBeats] + 0.5;
  const rng = mulberry32(o.seed ?? 5);
  const pcm = new Float32Array(Math.round(duration * sr));

  const bdBeat = introBars * 4;
  const returnBeat = bdBeat + breakdownBars * 4;
  const breakdownStart = grid[bdBeat];
  const kickReturn = grid[returnBeat];

  renderGroove(pcm, sr, rng, grid, 0, bdBeat, GROOVES.house);
  renderGroove(pcm, sr, rng, grid, bdBeat, returnBeat, { hats: { steps: [2, 6, 10, 14], amp: 0.3 } });
  addPad(pcm, sr, breakdownStart, kickReturn, 0.25);
  renderGroove(pcm, sr, rng, grid, returnBeat, totalBeats, GROOVES.house);
  normalize(pcm);

  const beats = grid.slice(0, totalBeats);
  return {
    name: 'breakdown',
    sampleRate: sr,
    duration,
    pcm,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    tempo: [{ time: offset, bpm }],
    sections: [
      { label: 'calm', start: 0, end: breakdownStart },
      { label: 'breakdown', start: breakdownStart, end: kickReturn },
      { label: 'calm', start: kickReturn, end: duration },
    ],
    markers: { breakdownStart, kickReturn },
  };
}

/** JSON-serializable ground truth (everything except the PCM). */
export function groundTruth(track: SynthTrack) {
  const { pcm: _pcm, ...rest } = track;
  return rest;
}
