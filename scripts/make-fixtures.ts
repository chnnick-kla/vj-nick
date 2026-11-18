// Writes WAV fixtures (48 kHz mono 16-bit) + ground-truth JSON for the Playwright fake-mic test.
// Run: npm run fixtures
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GROOVES, groundTruth, makeBuildDrop, makeTrack, type SynthTrack } from '../tests/synth/tracks.ts';
import { writeWav } from '../tests/synth/wav.ts';

const outDir = join(import.meta.dirname, '..', 'tests', 'fixtures');

function save(name: string, track: SynthTrack): void {
  writeWav(join(outDir, `${name}.wav`), track.pcm, track.sampleRate);
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(groundTruth(track), null, 2));
  console.log(`wrote ${name}.wav (${track.duration.toFixed(2)} s, ${track.beats.length} beats) + ${name}.json`);
}

save('kick128', makeTrack({ name: 'kick128', duration: 30, tempo: [{ bpm: 128 }], groove: GROOVES.house, seed: 1 }));
save('build-drop', makeBuildDrop());
