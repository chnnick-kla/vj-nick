import type { AudioChunk } from './messages.ts';
import { encodeWav } from './wav.ts';

/** Stop on our own after this long (mono float in memory: ~11.5 MB per minute at 48 kHz). */
export const MAX_RECORD_SECONDS = 15 * 60;

export interface Recording {
  wav: Uint8Array;
  sampleRate: number;
  /** AudioContext time of the first sample: a mark at audioTime t is at t - startTime in the WAV. */
  startTime: number;
  duration: number;
}

/** Collects the analyzer's input chunks (see AudioInput.setRecording) into one WAV. */
export class InputRecorder {
  private chunks: Float32Array[] = [];
  private length = 0;
  private sampleRate = 48000;
  private startTime = -1;
  active = false;

  get seconds() {
    return this.length / this.sampleRate;
  }

  start() {
    this.chunks = [];
    this.length = 0;
    this.startTime = -1;
    this.active = true;
  }

  /** Returns false once the length cap is reached (the caller should stop). */
  push(c: AudioChunk): boolean {
    if (!this.active) return false;
    if (this.startTime < 0 && c.pcm.length) {
      this.startTime = c.time;
      this.sampleRate = c.sampleRate;
    }
    this.chunks.push(c.pcm);
    this.length += c.pcm.length;
    return this.seconds < MAX_RECORD_SECONDS;
  }

  /** Call with the worklet's `last` chunk already pushed. Null if nothing was recorded. */
  finish(): Recording | null {
    this.active = false;
    if (this.length === 0) return null;
    const pcm = new Float32Array(this.length);
    let o = 0;
    for (const c of this.chunks) {
      pcm.set(c, o);
      o += c.length;
    }
    this.chunks = [];
    return { wav: encodeWav(pcm, this.sampleRate), sampleRate: this.sampleRate, startTime: this.startTime, duration: this.seconds };
  }
}
