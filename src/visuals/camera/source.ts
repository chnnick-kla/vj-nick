/**
 * The webcam for camera mode (PLAN.md Phase 7). One shared stream: it stays open while the manual VJ
 * switches modes, so going back to the camera is instant (no permission round-trip, no black frames). The
 * video never leaves the page.
 */
export type CameraStatus = 'off' | 'starting' | 'on' | 'denied' | 'error';

export class CameraSource {
  status: CameraStatus = 'off';
  error = '';
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private starting: Promise<void> | null = null;
  private generation = 0;
  /** The camera went away while on: re-opened when a device comes back (devicechange). */
  private lost = false;
  /** Plain-language trouble for the message line (null = fine). Called once per change. */
  onStatus: (text: string | null) => void = () => {};

  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    navigator.mediaDevices?.addEventListener?.('devicechange', () => {
      if (this.lost) void this.start();
    });
  }

  /** A frame is available. */
  get ready() {
    return this.status === 'on' && this.video.readyState >= 2 && this.video.videoWidth > 0;
  }

  start(): Promise<void> {
    if (this.status === 'on') return Promise.resolve();
    if (this.starting) return this.starting;
    // A stop() while this start is in flight bumps the generation, so the stale start backs out.
    const gen = ++this.generation;
    this.status = 'starting';
    this.error = '';
    const run = (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        if (gen !== this.generation) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        this.stream = stream;
        this.video.srcObject = stream;
        // Unplugged (or taken by another app): say so; E or the camera coming back re-opens it.
        const track = stream.getVideoTracks()[0];
        if (track) track.onended = () => {
          if (stream !== this.stream) return;
          this.release();
          this.status = 'error';
          this.error = 'Camera disconnected';
          this.lost = true;
          this.onStatus('Camera disconnected: plug it back in, or press E to retry');
        };
        await this.video.play();
        if (gen !== this.generation) return; // stop() already released the stream
        this.status = 'on';
        if (this.lost) this.onStatus(null);
        this.lost = false;
      } catch (e) {
        if (gen !== this.generation) return;
        const name = (e as DOMException).name;
        this.status = name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error';
        this.error = (e as Error).message;
      } finally {
        if (gen === this.generation) this.starting = null;
      }
    })();
    this.starting = run;
    return run;
  }

  stop() {
    this.release();
    if (this.status !== 'denied') this.status = 'off';
    if (this.lost) this.onStatus(null);
    this.lost = false;
  }

  private release() {
    this.generation++;
    this.starting = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.video.srcObject = null;
  }
}

export const cameraSource = new CameraSource();
