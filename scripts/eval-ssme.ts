// Score the section detector against the SSME dataset's expert labels (402 CC-licensed EDM tracks,
// TU Delft, https://osf.io/eydxk/). Dataset lives in datasets/ssme (gitignored).
//
//   npm run eval -- [--split dev|test|all] [--limit N] [--jobs 8] [--out results.json] [--list]
//
// Tracks are split by a hash of the file name: tune on "dev", check on "test" at the end.
// Drops: a detection within MATCH_S of a labelled drop is a hit (each label matches once).
import { execFileSync, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, join } from 'node:path';
import { analyzePcm } from '../src/audio/offline.ts';
import { decodeWav } from '../src/audio/wav.ts';
import { readMat } from './lib/mat.ts';

const ROOT = join(import.meta.dirname, '..', 'datasets', 'ssme');
const AUDIO_DIR = join(ROOT, 'mp3s_soundcloud_cc_event_detection');
const WAV_DIR = join(ROOT, 'wav');
/** A detected drop this close to a labelled one is a hit. Expert labels; our drop is snapped to a beat. */
const MATCH_S = 1.0;
const SAMPLE_RATE = 44100;

export interface TrackResult {
  id: string;
  duration: number;
  labels: { drops: number[]; builds: [number, number][]; breaks: [number, number][] };
  /** Detected drop downbeats, and when each was reported (detector latency). */
  drops: { time: number; reportedAt: number }[];
  /** Detected build segments [start, end] (label time span). */
  builds: [number, number][];
  /** Detected breakdown segments. */
  breakdowns: [number, number][];
  bpm: number;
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

function runTrack(id: string): TrackResult {
  const t0 = performance.now();
  const mat = readMat(readFileSync(join(AUDIO_DIR, `${id}.mat`)));
  const { pcm, sampleRate } = decodeWav(readFileSync(wavFor(id)));
  const r = analyzePcm(pcm, sampleRate);
  const drops: TrackResult['drops'] = [];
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
    if (start >= 0) out.push([start, pcm.length / sampleRate]);
    return out;
  };
  let lastDrop = -1;
  for (const p of r.sectionTimeline) {
    if (p.dropTime >= 0 && p.dropTime !== lastDrop) {
      lastDrop = p.dropTime;
      drops.push({ time: p.dropTime, reportedAt: p.time });
    }
  }
  const bpms = r.bpmTimeline.map((b) => b.bpm).filter((b) => b > 0).sort((a, b) => a - b);
  return {
    id,
    duration: pcm.length / sampleRate,
    // A drop "at 0 s" is a placeholder in a few files (nothing drops before the music starts).
    labels: { drops: (mat.drop ?? []).filter((t) => t >= 1), builds: pairs(mat.build_start, mat.build_end), breaks: pairs(mat.break_start, mat.break_end) },
    drops,
    builds: segs('build'),
    breakdowns: segs('breakdown'),
    bpm: bpms.length ? bpms[bpms.length >> 1] : 0,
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

export function score(results: TrackResult[], tol = MATCH_S) {
  let labels = 0, found = 0, hits = 0;
  const errs: number[] = [];
  const lat: number[] = [];
  for (const r of results) {
    const times = r.drops.map((d) => d.time);
    const m = matchDrops(r.labels.drops, times, tol);
    labels += r.labels.drops.length;
    found += times.length;
    hits += m.hits.length;
    for (const h of m.hits) {
      errs.push(h.found - h.label);
      const d = r.drops.find((x) => x.time === h.found)!;
      lat.push(d.reportedAt - d.time);
    }
  }
  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : NaN);
  const recall = hits / Math.max(1, labels), precision = hits / Math.max(1, found);
  return {
    tracks: results.length, labels, found, hits,
    recall, precision, f1: (2 * recall * precision) / Math.max(1e-9, recall + precision),
    medianError: med(errs), medianAbsError: med(errs.map(Math.abs)), medianLatency: med(lat),
  };
}

const fmt = (s: ReturnType<typeof score>) =>
  `tracks ${s.tracks}  drops: labelled ${s.labels}, found ${s.found}, hits ${s.hits}  ` +
  `recall ${(s.recall * 100).toFixed(1)}%  precision ${(s.precision * 100).toFixed(1)}%  F1 ${(s.f1 * 100).toFixed(1)}  ` +
  `median err ${s.medianError.toFixed(3)} s (|${s.medianAbsError.toFixed(3)}|)  latency ${s.medianLatency.toFixed(2)} s`;

// ---- worker mode: analyse the ids it is sent, reply with results ----
if (process.argv[2] === '--worker') {
  process.on('message', (id: string) => {
    try {
      process.send!({ ok: true, result: runTrack(id) });
    } catch (e) {
      process.send!({ ok: false, id, error: String(e) });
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
  if (!existsSync(AUDIO_DIR)) {
    console.error(`No dataset at ${AUDIO_DIR}. Download it from https://osf.io/eydxk/ and unzip it into datasets/ssme/.`);
    process.exit(1);
  }
  const ids = readdirSync(AUDIO_DIR).filter((f) => f.endsWith('.mp3')).map((f) => basename(f, '.mp3'))
    .filter((id) => existsSync(join(AUDIO_DIR, `${id}.mat`)))
    .filter((id) => which === 'all' || split(id) === which).sort().slice(0, limit);

  const results: TrackResult[] = [];
  const failed: string[] = [];
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: Math.min(jobs, ids.length) }, () => new Promise<void>((done) => {
    const w = fork(import.meta.filename, ['--worker'], { execArgv: ['--import', 'tsx'] });
    const feed = () => (next < ids.length ? w.send(ids[next++]) : (w.kill(), done()));
    w.on('message', (m: { ok: boolean; result?: TrackResult; id?: string; error?: string }) => {
      if (m.ok) results.push(m.result!);
      else failed.push(`${m.id}: ${m.error}`);
      process.stderr.write(`\r${results.length + failed.length}/${ids.length}`);
      feed();
    });
    feed();
  })));
  process.stderr.write(`\n${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
  results.sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(out, JSON.stringify(results));
  for (const f of failed) console.error('FAILED', f);
  console.log(`${which}:`);
  console.log(`  ±${MATCH_S} s  ${fmt(score(results))}`);
  console.log(`  ±3 s    ${fmt(score(results, 3))}`);
  const noDrop = results.filter((r) => r.labels.drops.length && !r.drops.length).length;
  console.log(`  tracks with labelled drops but none found: ${noDrop}/${results.filter((r) => r.labels.drops.length).length}`);
  if (args.includes('--list')) {
    for (const r of results) {
      const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time));
      if (m.misses.length || m.falses.length)
        console.log(`  ${r.id}  ${r.bpm.toFixed(0)} BPM  miss [${m.misses.map((x) => x.toFixed(1))}]  false [${m.falses.map((x) => x.toFixed(1))}]`);
    }
  }
  console.log(`results: ${out}`);
}
