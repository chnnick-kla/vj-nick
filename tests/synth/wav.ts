import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeWav } from '../../src/audio/wav.ts';

/** Write mono float PCM (-1..1, clamped) as a 16-bit PCM WAV file. */
export function writeWav(path: string, pcm: Float32Array, sampleRate: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encodeWav(pcm, sampleRate));
}
