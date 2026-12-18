import { musicState } from './musicState.ts';

/**
 * `?story=1`: calm 8 bars -> build 8 bars -> drop 16 bars -> breakdown 8 bars, repeating. The build
 * has the usual snare-roll ladder (4 bars of quarters, 2 of 8ths, 1 of 16ths, 1 of 32nds) and a
 * one-beat break before the drop.
 */
const STORY: { section: 'calm' | 'build' | 'drop' | 'breakdown'; bars: number }[] = [
  { section: 'calm', bars: 8 },
  { section: 'build', bars: 8 },
  { section: 'drop', bars: 16 },
  { section: 'breakdown', bars: 8 },
];
const STORY_BEATS = STORY.reduce((n, p) => n + p.bars * 4, 0);

/**
 * Dev-only stand-in for the audio pipeline (`?demo=128`, optional `&build=0.8` or `&story=1`): a perfect
 * beat clock with a synthetic kick envelope, so scenes can be developed and screenshotted without audio.
 */
export function runDemoClock(bpm: number, now: number, buildProgress = 0, story = false) {
  const s = musicState;
  const period = 60 / bpm;
  const beats = Math.floor(now / period);
  s.time = now;
  s.bpm = bpm;
  s.confidence = 1;
  s.beatConfidence = 1;
  s.beatIndex = beats;
  s.lastBeatTime = beats * period;
  s.beatPhase = (now / period) % 1;
  s.barPhase = ((beats % 4) + s.beatPhase) / 4;
  s.beatPulse = Math.exp(-s.beatPhase * 6);
  const kick = Math.exp(-s.beatPhase * 10);
  const hat = Math.exp(-((s.beatPhase + 0.5) % 1) * 25);
  s.bands = { sub: 0.4 * kick, bass: 0.3 * kick + 0.05, mid: 0.05 + 0.02 * Math.sin(now), high: 0.02 + 0.05 * hat };
  s.levels = { sub: kick, bass: 0.2 + 0.8 * kick, mid: 0.5 + 0.2 * Math.sin(now), high: 0.3 + 0.7 * hat };
  s.energy = 0.6 + 0.3 * kick;
  s.buildProgress = buildProgress;
  s.section = buildProgress > 0 ? 'build' : 'calm';
  s.rollRate = 0;
  s.expectedDrop = -1;
  s.gap = false;
  s.downbeatIndex = s.downbeatIndex >= 0 ? s.downbeatIndex : 0;
  if (!story) return;

  // Walk the story; sections start on bar lines, the drop on its downbeat.
  let b = ((beats % STORY_BEATS) + STORY_BEATS) % STORY_BEATS;
  const loopStart = beats - b;
  let start = loopStart;
  for (const part of STORY) {
    if (b < part.bars * 4) {
      s.section = part.section;
      s.sectionStart = start * period;
      s.buildProgress = part.section === 'build' ? (b + s.beatPhase) / (part.bars * 4) : 0;
      if (part.section === 'build') {
        const beatsLeft = part.bars * 4 - b;
        const left = (beatsLeft - s.beatPhase) / (part.bars * 4);
        s.expectedDrop = (start + part.bars * 4) * period;
        s.gap = beatsLeft <= 1;
        s.rollRate = s.gap ? 0 : left > 1 / 2 ? 1 : left > 1 / 4 ? 2 : left > 1 / 8 ? 4 : 8;
      }
      if (part.section === 'drop' && s.dropTime !== start * period) {
        s.dropTime = start * period;
        s.dropConfidence = 1;
        s.downbeatIndex = start;
      }
      break;
    }
    b -= part.bars * 4;
    start += part.bars * 4;
  }
  if (s.section === 'build' || s.section === 'breakdown') {
    // No kick: drop the kick from the bands, keep hats (rising in a build).
    const rise = s.section === 'build' ? s.buildProgress : 0;
    s.bands.sub = 0;
    s.levels.sub = 0;
    s.levels.bass = 0.1;
    s.levels.high = 0.3 + 0.7 * rise + 0.3 * hat;
    s.energy = s.gap ? 0.05 : 0.3 + 0.4 * rise;
  }
}
