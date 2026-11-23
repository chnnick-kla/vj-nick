// Replay a recording (or any 16-bit WAV) through the analysis pipeline and compare with marks.
//   npm run analyze -- rec.wav [rec-marks.json] [--offset S] [--table]
// Marks: the "-marks.json" saved by the in-app recorder (marks carry wavTime), or a plain
// "Export marks" file with --offset S (wav time = audioTime - S). --table prints band levels every 2 s.
import { readFileSync } from 'node:fs';
import { analyzePcm } from '../src/audio/offline.ts';
import { decodeWav } from '../src/audio/wav.ts';

const args = process.argv.slice(2);
const flag = (name: string) => args.indexOf(name);
const offsetAt = flag('--offset');
const offset = offsetAt >= 0 ? Number(args[offsetAt + 1]) : undefined;
const table = flag('--table') >= 0;
const files = args.filter((a, i) => !a.startsWith('--') && (offsetAt < 0 || i !== offsetAt + 1));
if (!files[0]) {
  console.error('usage: npm run analyze -- <file.wav> [marks.json] [--offset S] [--table]');
  process.exit(1);
}

const { pcm, sampleRate } = decodeWav(readFileSync(files[0]));
const r = analyzePcm(pcm, sampleRate);
console.log(`${files[0]}: ${(pcm.length / sampleRate).toFixed(1)} s @ ${sampleRate} Hz\n`);

interface MarkIn { wavTime?: number; audioTime: number; state: { section: string; bpm: number; beatConfidence: number } }
let marks: { t: number; live: MarkIn['state'] }[] = [];
if (files[1]) {
  const json = JSON.parse(readFileSync(files[1], 'utf8'));
  const list: MarkIn[] = Array.isArray(json) ? json : json.marks;
  marks = list.map((m) => {
    const t = m.wavTime ?? (offset !== undefined ? m.audioTime - offset : NaN);
    if (Number.isNaN(t)) throw new Error('marks have no wavTime: pass --offset S');
    return { t, live: m.state };
  });
}

const at = (t: number) => {
  let i = r.features.findIndex((f) => f.time >= t);
  if (i < 0) i = r.features.length - 1;
  return i;
};

console.log('Sections (offline replay):');
let prev = '';
r.sectionTimeline.forEach((s, i) => {
  if (s.section === prev) return;
  prev = s.section;
  const b = r.bpmTimeline[i];
  const extra = s.section === 'drop' ? `  dropTime ${s.dropTime.toFixed(2)}` : '';
  console.log(`  ${s.time.toFixed(2).padStart(7)}  ${s.section.padEnd(9)} (from ${s.sectionStart.toFixed(2)})  ${b.bpm.toFixed(1)} BPM${extra}`);
});

if (marks.length) {
  console.log('\nMarks:');
  marks.forEach((m, n) => {
    const i = at(m.t);
    const s = r.sectionTimeline[i], b = r.bpmTimeline[i];
    console.log(`  #${n + 1} ${m.t.toFixed(2).padStart(7)}  replay: ${s.section.padEnd(9)} ${b.bpm.toFixed(1)} BPM, beat conf ${(b.beatConfidence * 100).toFixed(0)}%` +
      `   live: ${m.live.section}, ${m.live.bpm.toFixed(1)} BPM, beat conf ${(m.live.beatConfidence * 100).toFixed(0)}%`);
  });
}

if (table) {
  console.log('\n   t     sub     bass     mid     high    flux    rms    bpm  conf  beat  section');
  let acc = { sub: 0, bass: 0, mid: 0, high: 0, flux: 0, rms: 0 }, n = 0, next = 2;
  r.features.forEach((f, i) => {
    acc.sub += f.bands.sub; acc.bass += f.bands.bass; acc.mid += f.bands.mid; acc.high += f.bands.high; acc.flux += f.flux; acc.rms += f.rms; n++;
    if (f.time < next) return;
    next += 2;
    const b = r.bpmTimeline[i], s = r.sectionTimeline[i];
    const v = Object.values(acc).map((x) => (x / n).toExponential(1).padStart(8)).join('');
    console.log(`${f.time.toFixed(0).padStart(5)} ${v}  ${b.bpm.toFixed(1).padStart(5)} ${b.confidence.toFixed(2)} ${b.beatConfidence.toFixed(2)}  ${s.section}${s.section === 'build' ? ` ${s.buildProgress.toFixed(2)}` : ''}`);
    acc = { sub: 0, bass: 0, mid: 0, high: 0, flux: 0, rms: 0 };
    n = 0;
  });
}
