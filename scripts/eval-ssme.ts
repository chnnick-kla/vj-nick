// Score the section detector against the SSME dataset's expert labels (402 CC-licensed EDM tracks,
// TU Delft, https://osf.io/eydxk/). Dataset lives in datasets/ssme (gitignored).
//
//   npm run eval -- [--split dev|test|all] [--aug clean,dip,...|all] [--limit N] [--jobs 8] [--out results.json] [--list]
//
// Tracks are split by a hash of the file name: tune on "dev", check on "test" at the end.
// Drops: a detection within MATCH_S of a labelled drop is a hit (each label matches once).
//
// Augmentations (--aug, default clean), each a copy of the track with one stage problem:
//   clean   the file as is
//   dip     a DJ fader dip: -12 dB for 6 s (0.3 s ramps), away from labelled drops. Is the return a "drop"?
//   quiet   the whole track at -40 dB (a quiet line-in)
//   dc      +0.05 DC offset (a cheap interface): it leaks into the 20-60 Hz band the drop detector uses
//   noise   white noise 20 dB under the track's RMS (a loud room)
//   hp150   2x 2nd-order high-pass at 150 Hz (laptop speakers into a laptop mic: no sub at all)
//   splice  a track change: the first half of this track, then the next track of the split from its start
import { execFileSync, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, join } from 'node:path';
import { analyzePcm, type OfflineResult } from '../src/audio/offline.ts';
import { decodeWav } from '../src/audio/wav.ts';
import { throughMic } from '../tests/synth/mic.ts';
import { mulberry32 } from '../tests/synth/voices.ts';
import { readMat } from './lib/mat.ts';

const ROOT = join(import.meta.dirname, '..', 'datasets', 'ssme');
const AUDIO_DIR = join(ROOT, 'mp3s_soundcloud_cc_event_detection');
const WAV_DIR = join(ROOT, 'wav');
/** A detected drop this close to a labelled one is a hit. Expert labels; our drop is snapped to a beat. */
const MATCH_S = 1.0;
const SAMPLE_RATE = 44100;
export const AUGS = ['clean', 'dip', 'quiet', 'dc', 'noise', 'hp150', 'splice'] as const;
export type Aug = (typeof AUGS)[number];
/** Beat quality in drops: beatConfidence over this window after each labelled drop (the drop's groove). */
const DROP_BEAT_FROM = 4, DROP_BEAT_TO = 24;
/** The strobe's gate (src/visuals/strobe.ts): beatConfidence, or the drop landing this close to the predicted one. */
const STROBE_GATE = 0.75, STROBE_PREDICTED_BEATS = 1.5;
/** Fader dip: depth (-12 dB), length, ramps. */
const DIP_GAIN = 0.25, DIP_SECONDS = 6, DIP_RAMP = 0.3;
/** dropConfidence tier lines (src/audio/sections.ts). */
const TIER_MID = 0.4, TIER_HIGH = 0.7;

export interface TrackResult {
  id: string;
  /** Augmentation this result was run under. */
  cond: Aug;
  duration: number;
  labels: { drops: number[]; builds: [number, number][]; breaks: [number, number][] };
  /**
   * Detected drop downbeats, and when each was reported (detector latency). `beatConf` is the tracker's
   * beatConfidence when it was reported; `strobe` whether the strobe's gate would pass (that, or the drop
   * landed near the build's expected drop); `conf` is the detector's dropConfidence.
   */
  drops: { time: number; reportedAt: number; via: string; strength: number; lift: number; bassLift: number; beatConf: number; strobe: boolean; conf: number }[];
  /** Detected build segments [start, end] (label time span). */
  builds: [number, number][];
  /** Detected breakdown segments. */
  breakdowns: [number, number][];
  bpm: number;
  /** Per labelled drop: mean beatConfidence DROP_BEAT_FROM..DROP_BEAT_TO s after it. */
  beatInDrops: number[];
  /** dip: when the fader is back up; splice: the cut to the next track. -1 otherwise. */
  event: number;
  /** splice: seconds from the cut until the tracker holds the new track's tempo (-1 = never). */
  relock: number;
  /** ...and its tempo with beatConfidence >= 0.4 (the beat itself). */
  beatRelock: number;
  seconds: number;
}

function split(id: string): 'dev' | 'test' {
  return createHash('sha1').update(id).digest()[0] % 2 === 0 ? 'dev' : 'test';
}

function pairs(a: number[] = [], b: number[] = []): [number, number][] {
  return a.map((s, i) => [s, b[i] ?? s] as [number, number]);
}

function wavFor(id: string): string {
  mkdirSync(WAV_DIR, { recursive: true });
  const wav = join(WAV_DIR, `${id}.wav`);
  if (!existsSync(wav)) execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${SAMPLE_RATE}`, '-c', '1', join(AUDIO_DIR, `${id}.mp3`), wav]);
  return wav;
}

function load(id: string) {
  const mat = readMat(readFileSync(join(AUDIO_DIR, `${id}.mat`)));
  const { pcm, sampleRate } = decodeWav(readFileSync(wavFor(id)));
  // A drop "at 0 s" is a placeholder in a few files (nothing drops before the music starts).
  const labels = { drops: (mat.drop ?? []).filter((t) => t >= 1), builds: pairs(mat.build_start, mat.build_end), breaks: pairs(mat.break_start, mat.break_end) };
  return { pcm, sampleRate, labels };
}

const rmsOf = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length));

/** Apply one augmentation: the new PCM, its labels, and the event time (dip return / splice cut, else -1). */
function augment(cond: Aug, t: ReturnType<typeof load>, partner: string): { pcm: Float32Array; labels: TrackResult['labels']; event: number } {
  const { sampleRate: sr, labels } = t;
  const pcm = Float32Array.from(t.pcm);
  const dur = pcm.length / sr;
  if (cond === 'quiet') for (let i = 0; i < pcm.length; i++) pcm[i] *= 0.01;
  if (cond === 'dc') for (let i = 0; i < pcm.length; i++) pcm[i] += 0.05;
  if (cond === 'noise') {
    const rng = mulberry32(7), a = 0.1 * rmsOf(pcm) * Math.sqrt(3); // uniform noise: rms = a / sqrt(3)
    for (let i = 0; i < pcm.length; i++) pcm[i] += a * (2 * rng() - 1);
  }
  if (cond === 'hp150') return { pcm: throughMic(pcm, sr, { highpassHz: 150, rt60: 0, noise: 0 }), labels, event: -1 };
  if (cond === 'dip') {
    // Away from labelled drops: the dip and the 8 s after the fader comes back up are drop-free.
    let start = -1;
    for (const f of [0.35, 0.5, 0.65, 0.25, 0.75, 0.15, 0.85]) {
      const s0 = f * dur;
      if (s0 + DIP_SECONDS + 8 < dur && !labels.drops.some((d) => d > s0 - 2 && d < s0 + DIP_SECONDS + 8)) {
        start = s0;
        break;
      }
    }
    if (start < 0) return { pcm, labels, event: -1 };
    for (let i = Math.floor(start * sr); i < Math.min(pcm.length, (start + DIP_SECONDS) * sr); i++) {
      const tt = i / sr - start;
      const ramp = Math.max(0, Math.min(1, tt / DIP_RAMP, (DIP_SECONDS - tt) / DIP_RAMP));
      pcm[i] *= 1 - (1 - DIP_GAIN) * ramp;
    }
    return { pcm, labels, event: start + DIP_SECONDS - DIP_RAMP };
  }
  if (cond === 'splice') {
    const b = load(partner);
    const cut = Math.round((dur / 2) * sr), fade = Math.round(0.05 * sr);
    const out = new Float32Array(cut + b.pcm.length);
    out.set(pcm.subarray(0, cut));
    out.set(b.pcm, cut);
    for (let i = 0; i < fade; i++) out[cut - fade + i] *= 1 - i / fade; // no click at the cut
    const c = cut / sr, keep = (x: number) => x < c - 1, shift = (x: number) => x + c;
    const seg = (a: [number, number][], b2: [number, number][]) => [...a.filter(([x]) => keep(x)), ...b2.map(([x, y]) => [shift(x), shift(y)] as [number, number])];
    return {
      pcm: out,
      event: c,
      labels: { drops: [...labels.drops.filter(keep), ...b.labels.drops.map(shift)], builds: seg(labels.builds, b.labels.builds), breaks: seg(labels.breaks, b.labels.breaks) },
    };
  }
  return { pcm, labels, event: -1 };
}

/** splice: time from the cut until the tempo sits within 2% of the new track's settled tempo (and, with `beat`, beatConfidence >= 0.4) for 4 s. */
function relockTime(r: OfflineResult, cut: number, beat: boolean): number {
  const after = r.bpmTimeline.filter((p) => p.time > cut + 30).map((p) => p.bpm).filter((b) => b > 0).sort((a, b) => a - b);
  if (!after.length) return -1;
  const target = after[after.length >> 1];
  let since = -1;
  for (const p of r.bpmTimeline) {
    if (p.time < cut) continue;
    if (!(Math.abs(p.bpm - target) <= 0.02 * target && (!beat || p.beatConfidence >= 0.4))) since = -1;
    else if (since < 0) since = p.time;
    else if (p.time - since >= 4) return since - cut;
  }
  return -1;
}

function runTrack(id: string, cond: Aug, partner: string): TrackResult {
  const t0 = performance.now();
  const { pcm, labels, event } = augment(cond, load(id), partner);
  const sampleRate = SAMPLE_RATE;
  const r = analyzePcm(pcm, sampleRate);
  const end = pcm.length / sampleRate;
  const segs = (label: string) => {
    const out: [number, number][] = [];
    let start = -1;
    for (const p of r.sectionTimeline) {
      if (p.section === label && start < 0) start = p.sectionStart;
      else if (p.section !== label && start >= 0) {
        out.push([start, p.time]);
        start = -1;
      }
    }
    if (start >= 0) out.push([start, end]);
    return out;
  };
  // Offline features of each detection, to find what separates real drops from false ones.
  const F = r.features;
  const mean = (t0: number, t1: number, f: (x: (typeof F)[number]) => number) => {
    let s = 0, n = 0;
    for (const x of F) if (x.time >= t0 && x.time < t1) { s += f(x); n++; }
    return n ? s / n : 0;
  };
  const windows: number[] = [];
  for (let t = 0; t + 1 < end; t += 1) windows.push(mean(t, t + 1, (x) => x.bands.sub));
  windows.sort((a, b) => a - b);
  const p90 = windows[Math.floor(windows.length * 0.9)] || 1e-9;
  const dropStats = (t: number) => ({
    strength: mean(t + 0.2, t + 2, (x) => x.bands.sub) / p90,
    lift: mean(t, t + 2, (x) => x.rms) / Math.max(1e-9, mean(t - 4, t - 0.5, (x) => x.rms)),
    bassLift: mean(t, t + 2, (x) => x.bands.sub + x.bands.bass) / Math.max(1e-9, mean(t - 4, t - 0.5, (x) => x.bands.sub + x.bands.bass)),
  });
  const bt = r.bpmTimeline;
  const drops: TrackResult['drops'] = [];
  let lastDrop = -1, expected = -1;
  r.sectionTimeline.forEach((p, i) => {
    if (p.section === 'build' && p.expectedDrop >= 0) expected = p.expectedDrop;
    if (p.dropTime >= 0 && p.dropTime !== lastDrop) {
      lastDrop = p.dropTime;
      const b = bt[i], predicted = b.bpm > 0 && expected >= 0 && Math.abs(p.dropTime - expected) <= (STROBE_PREDICTED_BEATS * 60) / b.bpm;
      drops.push({ time: p.dropTime, reportedAt: p.time, via: p.dropVia, ...dropStats(p.dropTime), beatConf: b.beatConfidence, strobe: b.beatConfidence >= STROBE_GATE || predicted, conf: p.dropConfidence });
      expected = -1;
    }
  });
  const beatMean = (t0: number, t1: number) => {
    let s = 0, n = 0;
    for (const p of bt) if (p.time >= t0 && p.time < t1) { s += p.beatConfidence; n++; }
    return n ? s / n : 0;
  };
  const beatInDrops = labels.drops.filter((d) => d + DROP_BEAT_FROM + 4 < end).map((d) => beatMean(d + DROP_BEAT_FROM, Math.min(end, d + DROP_BEAT_TO)));
  const bpms = bt.map((b) => b.bpm).filter((b) => b > 0).sort((a, b) => a - b);
  return {
    id, cond, duration: end, labels, drops,
    builds: segs('build'),
    breakdowns: segs('breakdown'),
    bpm: bpms.length ? bpms[bpms.length >> 1] : 0,
    beatInDrops,
    event,
    relock: cond === 'splice' ? relockTime(r, event, false) : -1,
    beatRelock: cond === 'splice' ? relockTime(r, event, true) : -1,
    seconds: (performance.now() - t0) / 1000,
  };
}

/** Greedy one-to-one matching of detections to labels within tol. */
export function matchDrops(labels: number[], found: number[], tol = MATCH_S) {
  const used = new Set<number>();
  const hits: { label: number; found: number }[] = [];
  for (const l of [...labels].sort((a, b) => a - b)) {
    let best = -1;
    for (let i = 0; i < found.length; i++) {
      if (used.has(i) || Math.abs(found[i] - l) > tol) continue;
      if (best < 0 || Math.abs(found[i] - l) < Math.abs(found[best] - l)) best = i;
    }
    if (best >= 0) {
      used.add(best);
      hits.push({ label: l, found: found[best] });
    }
  }
  return { hits, misses: labels.filter((l) => !hits.some((h) => h.label === l)), falses: found.filter((_, i) => !used.has(i)) };
}

const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : NaN);

export function score(results: TrackResult[], tol = MATCH_S) {
  let labels = 0, found = 0, hits = 0, wrong = 0;
  const errs: number[] = [];
  const lat: number[] = [];
  for (const r of results) {
    const times = r.drops.map((d) => d.time);
    const m = matchDrops(r.labels.drops, times, tol);
    labels += r.labels.drops.length;
    found += times.length;
    hits += m.hits.length;
    // Definitely wrong: a detection inside a labelled build or break (1 s in from its ends, labels are coarse)
    // and not near any labelled drop.
    for (const f of m.falses) {
      const inside = [...r.labels.builds, ...r.labels.breaks].some(([a, b]) => f > a + 1 && f < b - 1);
      if (inside && !r.labels.drops.some((d) => Math.abs(d - f) < 3)) wrong++;
    }
    for (const h of m.hits) {
      errs.push(h.found - h.label);
      const d = r.drops.find((x) => x.time === h.found)!;
      lat.push(d.reportedAt - d.time);
    }
  }
  const recall = hits / Math.max(1, labels), precision = hits / Math.max(1, found);
  return {
    tracks: results.length, labels, found, hits, wrong,
    recall, precision, f1: (2 * recall * precision) / Math.max(1e-9, recall + precision),
    medianError: med(errs), medianAbsError: med(errs.map(Math.abs)), medianLatency: med(lat),
  };
}

/**
 * Stage metrics at ±3 s: false drops per track; beatConfidence in labelled drops (median, share >= 0.4);
 * share of hits that would strobe (high tier and the strobe's gate) and false drops that would; precision per dropConfidence tier; false drops in each
 * track's first 16 bars; and per augmentation: false drops within 8 s of the dip's return, or within
 * 16 bars of a splice, and the median re-lock time after a splice.
 */
export function stage(results: TrackResult[]) {
  const beat = results.flatMap((r) => r.beatInDrops);
  const tiers = { low: [0, 0], mid: [0, 0], high: [0, 0] };
  let falses = 0, falseCut = 0, hitN = 0, strobeOk = 0, falseStrobe = 0, early = 0, earlyCut = 0, atEvent = 0, atEventCut = 0;
  for (const r of results) {
    const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time), 3);
    falses += m.falses.length;
    const bar = 240 / (r.bpm || 128);
    for (const d of r.drops) {
      const hit = m.hits.some((h) => h.found === d.time);
      const t = d.conf >= TIER_HIGH ? tiers.high : d.conf >= TIER_MID ? tiers.mid : tiers.low;
      t[0]++;
      if (hit) {
        t[1]++;
        hitN++;
        if (d.strobe && d.conf >= TIER_HIGH) strobeOk++;
      } else {
        const cuts = d.conf >= TIER_MID ? 1 : 0;
        falseCut += cuts;
        if (d.strobe && d.conf >= TIER_HIGH) falseStrobe++;
        if (d.time < 16 * bar) {
          early++;
          earlyCut += cuts;
        }
        const atDip = r.cond === 'dip' && r.event >= 0 && d.time > r.event - 1 && d.time < r.event + 8;
        if (atDip || (r.cond === 'splice' && d.time > r.event && d.time < r.event + 16 * bar)) {
          atEvent++;
          atEventCut += cuts;
        }
      }
    }
  }
  const never = (x: number) => (x < 0 ? Infinity : x);
  const relocks = results.filter((r) => r.cond === 'splice').map((r) => never(r.relock));
  const beatRelocks = results.filter((r) => r.cond === 'splice').map((r) => never(r.beatRelock));
  return {
    falsePerTrack: falses / Math.max(1, results.length), falseCutPerTrack: falseCut / Math.max(1, results.length), earlyCut, atEventCut,
    beatMedian: med(beat), beatShare: beat.filter((b) => b >= 0.4).length / Math.max(1, beat.length),
    strobeShare: strobeOk / Math.max(1, hitN), falseStrobe,
    tiers: Object.fromEntries(Object.entries(tiers).map(([k, [n, h]]) => [k, { n, precision: h / Math.max(1, n) }])),
    early, atEvent, relock: med(relocks), neverRelock: relocks.filter((x) => x === Infinity).length,
    beatRelock: med(beatRelocks), neverBeatRelock: beatRelocks.filter((x) => x === Infinity).length,
  };
}

const fmt = (s: ReturnType<typeof score>) =>
  `tracks ${s.tracks}  drops: labelled ${s.labels}, found ${s.found}, hits ${s.hits}  ` +
  `recall ${(s.recall * 100).toFixed(1)}%  precision ${(s.precision * 100).toFixed(1)}%  F1 ${(s.f1 * 100).toFixed(1)}  ` +
  `wrong (in a labelled build/break) ${s.wrong}  median err ${s.medianError.toFixed(3)} s (|${s.medianAbsError.toFixed(3)}|)  latency ${s.medianLatency.toFixed(2)} s`;

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

// ---- worker mode: analyse the jobs it is sent, reply with results ----
if (process.argv[2] === '--worker') {
  process.on('message', (j: { id: string; cond: Aug; partner: string }) => {
    try {
      process.send!({ ok: true, result: runTrack(j.id, j.cond, j.partner) });
    } catch (e) {
      process.send!({ ok: false, id: `${j.id} (${j.cond})`, error: String(e) });
    }
  });
} else if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (name: string, def: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const which = opt('split', 'dev');
  const limit = Number(opt('limit', '0')) || Infinity;
  const jobs = Number(opt('jobs', String(Math.max(1, cpus().length - 2))));
  const out = opt('out', join(ROOT, `results-${which}.json`));
  const augArg = opt('aug', 'clean');
  const conds = (augArg === 'all' ? [...AUGS] : augArg.split(',')) as Aug[];
  for (const c of conds) if (!AUGS.includes(c)) throw new Error(`unknown --aug ${c} (one of ${AUGS.join(', ')}, or all)`);
  if (!existsSync(AUDIO_DIR)) {
    console.error(`No dataset at ${AUDIO_DIR}. Download it from https://osf.io/eydxk/ and unzip it into datasets/ssme/.`);
    process.exit(1);
  }
  const ids = readdirSync(AUDIO_DIR).filter((f) => f.endsWith('.mp3')).map((f) => basename(f, '.mp3'))
    .filter((id) => existsSync(join(AUDIO_DIR, `${id}.mat`)))
    .filter((id) => which === 'all' || split(id) === which).sort().slice(0, limit);
  // Splice partner: the next track of the same list.
  const work = conds.flatMap((cond) => ids.map((id, i) => ({ id, cond, partner: ids[(i + 1) % ids.length] })));

  const results: TrackResult[] = [];
  const failed: string[] = [];
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: Math.min(jobs, work.length) }, () => new Promise<void>((done) => {
    const w = fork(import.meta.filename, ['--worker'], { execArgv: ['--import', 'tsx'] });
    const feed = () => (next < work.length ? w.send(work[next++]) : (w.kill(), done()));
    w.on('message', (m: { ok: boolean; result?: TrackResult; id?: string; error?: string }) => {
      if (m.ok) results.push(m.result!);
      else failed.push(`${m.id}: ${m.error}`);
      process.stderr.write(`\r${results.length + failed.length}/${work.length}`);
      feed();
    });
    feed();
  })));
  process.stderr.write(`\n${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
  results.sort((a, b) => a.cond.localeCompare(b.cond) || a.id.localeCompare(b.id));
  writeFileSync(out, JSON.stringify(results));
  for (const f of failed) console.error('FAILED', f);

  for (const cond of conds) {
    const rs = results.filter((r) => r.cond === cond);
    const st = stage(rs);
    console.log(`${which} / ${cond}:`);
    console.log(`  ±${MATCH_S} s  ${fmt(score(rs))}`);
    console.log(`  ±3 s    ${fmt(score(rs, 3))}`);
    console.log(`  stage: false drops/track ${st.falsePerTrack.toFixed(2)} (that cut: ${st.falseCutPerTrack.toFixed(2)})  beatConfidence in drops median ${st.beatMedian.toFixed(2)}, >= 0.4 ${pct(st.beatShare)}` +
      `  hits that strobe ${pct(st.strobeShare)}, false drops that strobe ${st.falseStrobe}  false in first 16 bars ${st.early} (cut ${st.earlyCut})` +
      (cond === 'dip' ? `  false at the dip's return ${st.atEvent} (cut ${st.atEventCut})` : '') +
      (cond === 'splice' ? `  false in 16 bars after the cut ${st.atEvent} (cut ${st.atEventCut})  tempo re-lock median ${st.relock.toFixed(1)} s (never ${st.neverRelock}), beat ${st.beatRelock.toFixed(1)} s (never ${st.neverBeatRelock})` : ''));
    console.log(`  tiers (precision ±3 s): ${Object.entries(st.tiers).map(([k, v]) => `${k} ${v.n} @ ${pct(v.precision)}`).join(', ')}`);
    if (cond !== 'clean') continue;
    const noDrop = rs.filter((r) => r.labels.drops.length && !r.drops.length).length;
    // Per route: hits and definite errors (inside a labelled build/break).
    const routes: Record<string, { found: number; hits: number; wrong: number }> = {};
    for (const r of rs) {
      const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time), 3);
      for (const d of r.drops) {
        const k = (routes[d.via || '?'] ??= { found: 0, hits: 0, wrong: 0 });
        k.found++;
        if (m.hits.some((h) => h.found === d.time)) k.hits++;
        else if ([...r.labels.builds, ...r.labels.breaks].some(([a, b]) => d.time > a + 1 && d.time < b - 1) &&
          !r.labels.drops.some((x) => Math.abs(x - d.time) < 3)) k.wrong++;
      }
    }
    if (args.includes('--features')) {
      const groups: Record<string, number[][]> = {};
      for (const r of rs) {
        const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time), 3);
        for (const d of r.drops) {
          const hit = m.hits.some((h) => h.found === d.time);
          const wrong = !hit && [...r.labels.builds, ...r.labels.breaks].some(([a, b]) => d.time > a + 1 && d.time < b - 1) && !r.labels.drops.some((x) => Math.abs(x - d.time) < 3);
          const g = `${d.via}/${hit ? 'hit' : wrong ? 'wrong' : 'other'}`;
          (groups[g] ??= []).push([d.strength, d.lift, d.bassLift, d.conf]);
        }
      }
      const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)]?.toFixed(2);
      const qs = (rows: number[][], k: number) => [0.25, 0.5, 0.75].map((p) => q(rows.map((r) => r[k]), p)).join('/');
      for (const [g, rows] of Object.entries(groups).sort())
        console.log(`  ${g.padEnd(16)} n=${String(rows.length).padStart(3)}  strength q25/50/75 ${qs(rows, 0)}  lift ${qs(rows, 1)}  bassLift ${qs(rows, 2)}  conf ${qs(rows, 3)}`);
    }
    console.log(`  by route (±3 s): ${Object.entries(routes).map(([k, v]) => `${k} ${v.hits}/${v.found} hit, ${v.wrong} wrong`).join('; ')}`);
    console.log(`  tracks with labelled drops but none found: ${noDrop}/${rs.filter((r) => r.labels.drops.length).length}`);
    if (args.includes('--list')) {
      for (const r of rs) {
        const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time));
        if (m.misses.length || m.falses.length)
          console.log(`  ${r.id}  ${r.bpm.toFixed(0)} BPM  miss [${m.misses.map((x) => x.toFixed(1))}]  false [${m.falses.map((x) => x.toFixed(1))}]`);
      }
    }
  }
  console.log(`results: ${out}`);
}
