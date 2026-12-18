// AudioWorklet: runs the pure analysis pipeline on the audio thread so rendering jank
// can't delay beat detection. Posts one message per feature frame (~94/s at 48 kHz).
import { BeatTracker } from './beat.ts';
import { FeatureExtractor } from './features.ts';
import type { AnalysisFrame, AudioChunk } from './messages.ts';
import { SectionDetector } from './sections.ts';

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function // (methods of AnalyzerProcessor are above; recording helpers below)
registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class AnalyzerProcessor extends AudioWorkletProcessor {
  private fx = new FeatureExtractor(sampleRate);
  private bt = new BeatTracker({ frameRate: this.fx.frameRate });
  private sd = new SectionDetector(this.fx.frameRate);
  /** Context time of sample 0 of the extractor; feature times are relative to it. */
  private offset = -1;
  private samples = 0;
  /** True after a block with no input: re-anchor `offset` so later times aren't early by the gap. */
  private gap = false;
  private mono = new Float32Array(128);
  /** Recording: samples are copied into `rec` and posted about once a second. */
  private recording = false;
  private rec = new Float32Array(sampleRate);
  private recLen = 0;
  private recTime = 0;
  /** The Gain slider's value (the input arrives after it). */
  private gain = 1;

  constructor() {
    super();
    this.port.onmessage = (e) => {
      if (e.data?.type === 'reset') {
        this.fx = new FeatureExtractor(sampleRate);
        this.bt = new BeatTracker({ frameRate: this.fx.frameRate });
        this.sd = new SectionDetector(this.fx.frameRate);
        this.offset = -1;
        this.samples = 0;
      }
      if (e.data?.type === 'gain') {
        this.sd.gainChanged(this.gain, e.data.value);
        this.gain = e.data.value;
      }
      if (e.data?.type === 'record') {
        if (!e.data.on && this.recording) this.flushRecording(true);
        this.recording = !!e.data.on;
        this.recLen = 0;
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) {
      this.gap = true;
      return true;
    }
    const len = input[0].length;
    if (this.mono.length !== len) this.mono = new Float32Array(len);
    const mono = this.mono;
    mono.set(input[0]);
    for (let c = 1; c < input.length; c++) for (let i = 0; i < len; i++) mono[i] += input[c][i];
    if (input.length > 1) for (let i = 0; i < len; i++) mono[i] /= input.length;
    if (this.offset < 0 || this.gap) this.offset = currentTime - this.samples / sampleRate;
    this.gap = false;
    if (this.recording) this.record(mono, this.offset + this.samples / sampleRate);
    this.samples += len;

    for (const f of this.fx.push(mono)) {
      const beats = this.bt.process(f).map((b) => ({ ...b, time: b.time + this.offset }));
      const s = this.bt.state();
      const sec = this.sd.process(f, s);
      const shift = (t: number) => (t < 0 ? t : t + this.offset);
      const msg: AnalysisFrame = {
        type: 'frame',
        feature: { ...f, time: f.time + this.offset },
        beats,
        beat: { ...s, lastBeatTime: s.lastBeatTime + this.offset },
        section: { ...sec, sectionStart: shift(sec.sectionStart), dropTime: shift(sec.dropTime), expectedDrop: shift(sec.expectedDrop) },
      };
      this.port.postMessage(msg, [f.spectrum.buffer]);
    }
    return true;
  }

  private record(block: Float32Array, time: number) {
    if (this.recLen === 0) this.recTime = time;
    for (let i = 0; i < block.length; i++) {
      this.rec[this.recLen++] = block[i];
      if (this.recLen === this.rec.length) {
        this.flushRecording();
        this.recTime = time + (i + 1) / sampleRate;
      }
    }
  }

  private flushRecording(last = false) {
    if (this.recLen === 0 && !last) return;
    const pcm = this.rec.slice(0, this.recLen);
    const msg: AudioChunk = { type: 'audio', time: this.recTime, sampleRate, pcm, last };
    this.port.postMessage(msg, [pcm.buffer]);
    this.recLen = 0;
  }
}

registerProcessor('drop-analyzer', AnalyzerProcessor);
