import workletUrl from './analyzer.worklet.ts?worker&url';
import type { AnalysisFrame, AudioChunk, WorkletMessage } from './messages.ts';

export interface InputDevice {
  deviceId: string;
  label: string;
}

/** Thrown when a newer useMic/useFile call replaced this one while it was still loading. */
export class SupersededError extends Error {
  constructor() {
    super('superseded by a newer source');
  }
}

const DEFAULT_INPUT_LATENCY = 0.01;

/**
 * Owns the AudioContext and routes one source (mic/interface or a file) through a gain
 * stage into the analyzer worklet. Mic input is never sent to the speakers (feedback).
 */
export class AudioInput {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' });
  private node!: AudioWorkletNode;
  private readonly gain = this.ctx.createGain();
  /** Main-thread FFT + waveform for custom shaders' Shadertoy sound texture (fftSize 2048, like Shadertoy). */
  private readonly analyser = this.ctx.createAnalyser();
  private readonly freq: Uint8Array<ArrayBuffer>;
  private readonly wave: Uint8Array<ArrayBuffer>;
  private stopCurrent: (() => void) | null = null;
  private request = 0;
  private mode: 'none' | 'mic' | 'file' = 'none';
  private inputLatency = DEFAULT_INPUT_LATENCY;
  onFrame: (f: AnalysisFrame) => void = () => {};
  /** Recorded audio while `setRecording(true)`. */
  onAudio: (c: AudioChunk) => void = () => {};
  /** Called after every source switch (after the analyzer was reset). */
  onSourceChange: () => void = () => {};
  sourceLabel = '';
  /** deviceId of the mic actually opened (may differ from the one asked for, e.g. ''). */
  activeDeviceId = '';

  constructor() {
    this.analyser.fftSize = 2048;
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this.wave = new Uint8Array(this.analyser.fftSize);
    this.gain.connect(this.analyser);
  }

  /** Current FFT bytes (0..~24 kHz) and waveform bytes (128 = silence) of the input after gain. */
  soundBytes(): { freq: Uint8Array; wave: Uint8Array } {
    this.analyser.getByteFrequencyData(this.freq);
    this.analyser.getByteTimeDomainData(this.wave);
    return { freq: this.freq, wave: this.wave };
  }

  async init() {
    await this.ctx.audioWorklet.addModule(workletUrl);
    this.node = new AudioWorkletNode(this.ctx, 'drop-analyzer', { numberOfOutputs: 1 });
    this.node.port.onmessage = (e: MessageEvent<WorkletMessage>) => {
      if (e.data.type === 'audio') this.onAudio(e.data);
      else this.onFrame(e.data);
    };
    this.gain.connect(this.node);
    // Output is silent; connecting it keeps the node pulled by the graph in every browser.
    this.node.connect(this.ctx.destination);
    await this.ctx.resume();
  }

  async listDevices(): Promise<InputDevice[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Input ${i + 1}` }));
  }

  async useMic(deviceId?: string) {
    const req = ++this.request;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        // All three must be off or the browser strips the bass and the beats.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    if (req !== this.request) {
      stream.getTracks().forEach((t) => t.stop());
      throw new SupersededError();
    }
    const track = stream.getAudioTracks()[0];
    const settings = (track?.getSettings() ?? {}) as MediaTrackSettings & { latency?: number };
    const src = this.ctx.createMediaStreamSource(stream);
    this.swap(src, 'mic', () => {
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    });
    this.inputLatency = settings.latency ?? DEFAULT_INPUT_LATENCY;
    this.activeDeviceId = settings.deviceId ?? deviceId ?? '';
    this.sourceLabel = track?.label || 'Microphone';
  }

  async useFile(file: File) {
    const req = ++this.request;
    const buffer = await this.ctx.decodeAudioData(await file.arrayBuffer());
    if (req !== this.request) throw new SupersededError();
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.ctx.destination); // let the user hear the file
    this.swap(src, 'file', () => {
      src.stop();
      src.disconnect();
    });
    src.start();
    this.activeDeviceId = '';
    this.sourceLabel = file.name;
  }

  /** Start/stop sending the analyzer's input (mono, after gain) to `onAudio`. */
  setRecording(on: boolean) {
    this.node.port.postMessage({ type: 'record', on });
  }

  setGain(value: number) {
    this.gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.02);
  }

  /**
   * The AudioContext time whose analysis matches what is audible in the room right now.
   * Analysis stamps each sample with the time it was processed. File mode: that sample reaches the
   * speakers output latency later, so look back. Mic mode: a sound happening now is processed input
   * latency later, so look ahead. (A user offset for display/projector lag comes with the controls.)
   */
  visualTime(): number {
    const ctx = this.ctx;
    if (this.mode === 'file') {
      const ts = ctx.getOutputTimestamp();
      if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
        return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      }
      return ctx.currentTime - (ctx.outputLatency || 0) - ctx.baseLatency;
    }
    if (this.mode === 'mic') return ctx.currentTime + this.inputLatency;
    return ctx.currentTime;
  }

  private swap(src: AudioNode, mode: 'mic' | 'file', stop: () => void) {
    this.stopCurrent?.();
    this.node.port.postMessage({ type: 'reset' });
    src.connect(this.gain);
    this.stopCurrent = stop;
    this.mode = mode;
    this.onSourceChange();
  }
}
