import workletUrl from './analyzer.worklet.ts?worker&url';
import type { AnalysisFrame } from './messages.ts';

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
  private stopCurrent: (() => void) | null = null;
  private request = 0;
  private mode: 'none' | 'mic' | 'file' = 'none';
  private inputLatency = DEFAULT_INPUT_LATENCY;
  onFrame: (f: AnalysisFrame) => void = () => {};
  /** Called after every source switch (after the analyzer was reset). */
  onSourceChange: () => void = () => {};
  sourceLabel = '';
  /** deviceId of the mic actually opened (may differ from the one asked for, e.g. ''). */
  activeDeviceId = '';

  async init() {
    await this.ctx.audioWorklet.addModule(workletUrl);
    this.node = new AudioWorkletNode(this.ctx, 'drop-analyzer', { numberOfOutputs: 1 });
    this.node.port.onmessage = (e: MessageEvent<AnalysisFrame>) => this.onFrame(e.data);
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
