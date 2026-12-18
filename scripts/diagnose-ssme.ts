// Why does the detector miss SSME drops? For each missed labelled drop in a results file, re-run the
// pipeline and report what the audio and the detector did around it.
//   npx tsx scripts/diagnose-ssme.ts [results-dev.json] [--limit N]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzePcm } from '../src/audio/offline.ts';
import { decodeWav } from '../src/audio/wav.ts';
import { matchDrops, type TrackResult } from './eval-ssme.ts';

const ROOT = join(import.meta.dirname, '..', 'datasets', 'ssme');
const args = process.argv.slice(2);
const file = args.find((a) => a.endsWith('.json')) ?? join(ROOT, 'results-dev.json');
const li = args.indexOf('--limit');
const limit = li >= 0 ? Number(args[li + 1]) : Infinity;
// Clean runs only: the WAV re-read below is the unaugmented track.
const results: TrackResult[] = (JSON.parse(readFileSync(file, 'utf8')) as TrackResult[]).filter((r) => (r.cond ?? 'clean') === 'clean');

const counts: Record<string, number> = {};
let n = 0;
for (const r of results) {
  const m = matchDrops(r.labels.drops, r.drops.map((d) => d.time), 3);
  if (!m.misses.length) continue;
  const { pcm, sampleRate } = decodeWav(readFileSync(join(ROOT, 'wav', `${r.id}.wav`)));
  const a = analyzePcm(pcm, sampleRate);
  const F = a.features, tl = a.sectionTimeline;
  const mean = (t0: number, t1: number, f: (x: (typeof F)[number]) => number) => {
    const xs = F.filter((x) => x.time >= t0 && x.time < t1).map(f);
    return xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  };
  for (const d of m.misses) {
    if (n++ >= limit) break;
    // Sub (20-60 Hz) and bass (60-250 Hz) levels: 4 s before vs 4 s after; the quietest 1 s in the 8 s before.
    const subBefore = mean(d - 4, d - 0.2, (x) => x.bands.sub), subAfter = mean(d + 0.2, d + 4, (x) => x.bands.sub);
    let subMin = Infinity, bassMin = Infinity;
    for (let t = d - 8; t < d - 0.5; t += 0.5) {
      subMin = Math.min(subMin, mean(t, t + 1, (x) => x.bands.sub));
      bassMin = Math.min(bassMin, mean(t, t + 1, (x) => x.bands.bass));
    }
    const groove = mean(d + 1, d + 8, (x) => x.bands.sub), bassGroove = mean(d + 1, d + 8, (x) => x.bands.bass);
    const rmsBefore = mean(d - 2, d - 0.2, (x) => x.rms), rmsAfter = mean(d + 0.2, d + 2, (x) => x.rms);
    const secs = [...new Set(tl.filter((p) => p.time > d - 20 && p.time < d + 4).map((p) => p.section))].join('>');
    const near = r.drops.map((x) => x.time).filter((t) => Math.abs(t - d) < 20).map((t) => (t - d).toFixed(1));
    const subDip = subMin / Math.max(1e-9, groove), bassDip = bassMin / Math.max(1e-9, bassGroove);
    const cause =
      near.length ? 'found but >3 s off'
      : subDip > 0.5 && bassDip > 0.5 ? 'no low-end cut before the drop'
      : subDip > 0.5 ? 'sub stays, only the bass dips'
      : !secs.includes('build') ? 'kick-out seen but never labelled build'
      : 'build labelled, kick return not counted as a drop';
    counts[cause] = (counts[cause] ?? 0) + 1;
    if (args.includes('--timeline')) {
      // One char per 0.5 s from -24 s to +4 s: section letter (c b D k) over a sub level digit (vs the drop's groove).
      let secLine = '', subLine = '';
      for (let t = d - 24; t < d + 4; t += 0.5) {
        const p = tl.find((x) => x.time >= t);
        secLine += t <= d && t + 0.5 > d ? '|' : p ? { calm: 'c', build: 'b', drop: 'D', breakdown: 'k' }[p.section] : ' ';
        subLine += Math.min(9, Math.round((10 * mean(t, t + 0.5, (x) => x.bands.sub)) / Math.max(1e-9, groove)));
      }
      console.log(`    ${secLine}\n    ${subLine}`);
    }
    console.log(`${r.id} drop@${d}  ${cause}  sections ${secs}  sub dip ${subDip.toFixed(2)} bass dip ${bassDip.toFixed(2)}  ` +
      `sub after/before ${(subAfter / Math.max(1e-9, subBefore)).toFixed(1)}x  rms after/before ${(rmsAfter / Math.max(1e-9, rmsBefore)).toFixed(1)}x  ` +
      `bpm ${r.bpm.toFixed(0)}  nearby detections [${near}]`);
  }
}
console.log(counts);
