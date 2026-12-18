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
/** The analyzer is rebuilt after a crash at most this many times; past that it needs a reload. */
const MAX_ANALYZER_RESTARTS = 3;
/** A lost input is retried at once only this often (ms), so a device that keeps dropping can't loop. */
const RETRY_GAP_MS = 3000;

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
  /**
   * Plain-language trouble for the message line, per kind ('audio' = the context, 'input' = the mic or
   * line-in, 'analyzer' = the worklet); null once it recovered. Called once per change of state.
   */
  onStatus: (kind: 'audio' | 'input' | 'analyzer', text: string | null) => void = () => {};
  /** The open mic / line-in track (null for a file). */
  private micTrack: MediaStreamTrack | null = null;
  /** The input that went away, re-opened when it comes back (devicechange). */
  private lost: { deviceId: string; label: string } | null = null;
  private lastRetry = 0;
  private restarts = 0;
  private recording = false;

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
    this.createNode();
    // The OS or browser can suspend the context (Safari: "interrupted", e.g. a call or another app taking
    // the device). Try to resume; if that needs a gesture, the next click or key does it.
    this.ctx.onstatechange = () => this.checkState();
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.retryLost());
    await this.ctx.resume();
  }

  private createNode() {
    const node = (this.node = new AudioWorkletNode(this.ctx, 'drop-analyzer', { numberOfOutputs: 1 }));
    node.port.onmessage = (e: MessageEvent<WorkletMessage>) => {
      if (e.data.type === 'audio') this.onAudio(e.data);
      else {
        this.onFrame(e.data);
        if (this.restarts) this.onStatus('analyzer', null);
      }
    };
    // A crash inside the analyzer stops all analysis: build a fresh one (same input, state reset).
    node.onprocessorerror = () => {
      if (node !== this.node) return;
      node.port.onmessage = null;
      node.disconnect();
      this.gain.disconnect(node);
      if (++this.restarts > MAX_ANALYZER_RESTARTS) {
        this.onStatus('analyzer', 'Audio analysis keeps crashing: reload the page');
        return;
      }
      this.onStatus('analyzer', 'Audio analysis crashed: restarting it…');
      this.createNode();
      // A recording continues on the new node (so stopping it still gets its last chunk), with a gap.
      if (this.recording) this.setRecording(true);
      this.onSourceChange();
    };
    this.gain.connect(node);
    node.port.postMessage({ type: 'gain', value: this.gain.gain.value }); // a Gain set before init, or a rebuilt node
    // Output is silent; connecting it keeps the node pulled by the graph in every browser.
    node.connect(this.ctx.destination);
  }

  private resumeOnGesture = () => {
    removeEventListener('pointerdown', this.resumeOnGesture, true);
    removeEventListener('keydown', this.resumeOnGesture, true);
    void this.ctx.resume().catch(() => {});
  };

  private checkState() {
    const state = this.ctx.state as AudioContextState | 'interrupted';
    if (state === 'running') this.onStatus('audio', null);
    else if (state === 'closed') this.onStatus('audio', 'Audio stopped: reload the page');
    else {
      this.onStatus('audio', 'Audio paused by the system: resuming… (click or press a key if it stays paused)');
      void this.ctx.resume().catch(() => {});
      addEventListener('pointerdown', this.resumeOnGesture, true);
      addEventListener('keydown', this.resumeOnGesture, true);
    }
  }

  /** The lost input is back (or a retry is due): open it again. */
  private async retryLost() {
    const lost = this.lost;
    if (!lost || this.mode !== 'mic') return;
    const devices = await this.listDevices().catch(() => []);
    if (lost.deviceId && !devices.some((d) => d.deviceId === lost.deviceId)) return;
    if (!lost.deviceId && !devices.length) return;
    this.lastRetry = performance.now();
    try {
      await this.useMic(lost.deviceId || undefined);
    } catch {
      /* still gone: the message stays up, the next devicechange tries again */
    }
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
    this.micTrack = track ?? null;
    this.lost = null;
    this.onStatus('input', null);
    // Unplugged, or taken by the OS: say so, and re-open it when it comes back.
    if (track) track.onended = () => {
      if (track !== this.micTrack) return;
      this.lost = { deviceId: this.activeDeviceId, label: this.sourceLabel };
      this.onStatus('input', `Audio input "${this.sourceLabel}" disconnected: plug it back in or pick another input`);
      if (performance.now() - this.lastRetry > RETRY_GAP_MS) void this.retryLost();
    };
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
    this.micTrack = null;
    this.lost = null;
    this.onStatus('input', null);
    this.activeDeviceId = '';
    this.sourceLabel = file.name;
  }

  /** Start/stop sending the analyzer's input (mono, after gain) to `onAudio`. */
  setRecording(on: boolean) {
    this.recording = on;
    this.node.port.postMessage({ type: 'record', on });
  }

  setGain(value: number) {
    this.gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.02);
    // The section detector rescales its levels, so turning Gain up is not heard as the bass coming back.
    this.node?.port.postMessage({ type: 'gain', value }); // no node before start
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
