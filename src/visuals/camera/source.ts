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

  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
  }

  /** A frame is available. */
  get ready() {
    return this.status === 'on' && this.video.readyState >= 2 && this.video.videoWidth > 0;
  }

  start(): Promise<void> {
    if (this.status === 'on') return Promise.resolve();
    if (this.starting) return this.starting;
    this.status = 'starting';
    this.error = '';
    this.starting = (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        if (this.status !== 'starting') {
          // stopped while the prompt was up
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        this.stream = stream;
        this.video.srcObject = stream;
        await this.video.play();
        this.status = 'on';
      } catch (e) {
        const name = (e as DOMException).name;
        this.status = name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error';
        this.error = (e as Error).message;
      } finally {
        this.starting = null;
      }
    })();
    return this.starting;
  }

  stop() {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.video.srcObject = null;
    if (this.status !== 'denied') this.status = 'off';
  }
}

export const cameraSource = new CameraSource();
