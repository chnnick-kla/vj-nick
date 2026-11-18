// AudioWorklet: runs the pure analysis pipeline on the audio thread so rendering jank
// can't delay beat detection. Posts one message per feature frame (~94/s at 48 kHz).
import { BeatTracker } from './beat.ts';
import { FeatureExtractor } from './features.ts';
import type { AnalysisFrame } from './messages.ts';

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class AnalyzerProcessor extends AudioWorkletProcessor {
  private fx = new FeatureExtractor(sampleRate);
  private bt = new BeatTracker({ frameRate: this.fx.frameRate });
  /** Context time of sample 0 of the extractor; feature times are relative to it. */
  private offset = -1;
  private samples = 0;
  /** True after a block with no input: re-anchor `offset` so later times aren't early by the gap. */
  private gap = false;
  private mono = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (e) => {
      if (e.data?.type === 'reset') {
        this.fx = new FeatureExtractor(sampleRate);
        this.bt = new BeatTracker({ frameRate: this.fx.frameRate });
        this.offset = -1;
        this.samples = 0;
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
    this.samples += len;

    for (const f of this.fx.push(mono)) {
      const beats = this.bt.process(f).map((b) => ({ ...b, time: b.time + this.offset }));
      const s = this.bt.state();
      const msg: AnalysisFrame = {
        type: 'frame',
        feature: { ...f, time: f.time + this.offset },
        beats,
        beat: { ...s, lastBeatTime: s.lastBeatTime + this.offset },
      };
      this.port.postMessage(msg, [f.spectrum.buffer]);
    }
    return true;
  }
}

registerProcessor('drop-analyzer', AnalyzerProcessor);
