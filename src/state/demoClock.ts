import { musicState } from './musicState.ts';

/**
 * Dev-only stand-in for the audio pipeline (`?demo=128`, optional `&build=0.8`): a perfect beat clock with a
 * synthetic kick envelope, so scenes can be developed and screenshotted without audio.
 */
export function runDemoClock(bpm: number, now: number, buildProgress = 0) {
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
}
