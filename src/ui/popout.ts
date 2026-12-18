import type { Renderer } from '../visuals/renderer.ts';

/**
 * The second view (PLAN.md Phase 7): a pop-out window for the projector that shows only the visuals.
 *
 * The renderer's own canvas, with its live WebGL context, moves into the pop-out, and the pop-out's frame
 * loop drives the rendering, so the projector gets frames on its own refresh with no copy in between (the
 * lowest-latency option; a second renderer would also have to mirror every random director pick, the camera
 * and custom shaders). This window keeps the controls and HUD, plus a live preview of the output (a
 * canvas capture: its latency doesn't matter on the laptop). Keys work in both windows.
 */
export class OutputWindow {
  win: Window | null = null;
  /** Called when the pop-out opens or closes (or is closed by the user). */
  onChange: () => void = () => {};
  private preview: HTMLVideoElement | null = null;

  constructor(
    private readonly renderer: Renderer,
    /** Where the canvas lives in this window. */
    private readonly home: HTMLElement,
    /** Key handlers to install in the pop-out (they get the pop-out's events). */
    private readonly keys: { down: (e: KeyboardEvent) => void; up: (e: KeyboardEvent) => void; blur: (e: Event) => void },
  ) {}

  get isOpen() {
    return !!this.win && !this.win.closed;
  }

  /** Open (or focus) the pop-out. Returns false if the browser blocked it. */
  open(): boolean {
    if (this.isOpen) {
      this.win!.focus();
      return true;
    }
    const w = window.open('', 'drop-output', 'popup,width=1280,height=720');
    if (!w) return false;
    this.win = w;
    const doc = w.document;
    doc.title = 'Drop · output';
    const style = doc.createElement('style');
    style.textContent = `
      html, body { margin: 0; height: 100%; background: #000; overflow: hidden; cursor: none; }
      #output { position: fixed; inset: 0; width: 100vw; height: 100vh; display: block; }
      #hint { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); padding: 6px 12px; border-radius: 6px;
        background: rgba(0,0,0,.6); color: #ccc; font: 13px system-ui, sans-serif; pointer-events: none;
        transition: opacity .6s ease 2.5s; }
      #hint.fade { opacity: 0; }`;
    doc.head.replaceChildren(style);
    const stage = doc.createElement('div');
    const hint = doc.createElement('div');
    hint.id = 'hint';
    hint.textContent = 'Drag this window to the projector, then double-click or press F for full screen';
    doc.body.replaceChildren(stage, hint);
    w.requestAnimationFrame(() => w.requestAnimationFrame(() => hint.classList.add('fade')));
    doc.addEventListener('dblclick', () => toggleFullscreenIn(doc));
    w.addEventListener('keydown', this.keys.down);
    w.addEventListener('keyup', this.keys.up);
    w.addEventListener('blur', this.keys.blur);
    // Closing the pop-out (or the projector going away) brings the output home.
    w.addEventListener('pagehide', () => this.restore());

    this.renderer.moveTo(w, stage);
    this.showPreview();
    this.onChange();
    return true;
  }

  /** Close the pop-out; the output comes back to this window. */
  close() {
    const w = this.win;
    this.restore();
    w?.close();
  }

  /** The canvas back home (idempotent). */
  restore() {
    if (!this.win) return;
    this.win = null;
    this.preview?.remove();
    this.preview = null;
    this.renderer.moveTo(window, this.home);
    this.onChange();
  }

  private showPreview() {
    const v = document.createElement('video');
    v.id = 'preview';
    v.muted = true;
    v.autoplay = true;
    v.playsInline = true;
    try {
      v.srcObject = this.renderer.canvas.captureStream(30);
    } catch {
      return; // no capture: the laptop just shows the controls
    }
    this.home.prepend(v);
    void v.play().catch(() => {});
    this.preview = v;
  }
}

export function toggleFullscreenIn(doc: Document) {
  if (doc.fullscreenElement) void doc.exitFullscreen();
  else void doc.documentElement.requestFullscreen().then(() => lockEscape(doc), () => {});
}

/**
 * Esc is the panic key: in full screen, Chrome's Keyboard Lock hands it to the page (holding Esc still
 * leaves full screen), so a panic doesn't also drop the projector out of full screen.
 */
export function lockEscape(doc: Document) {
  const kb = (doc.defaultView?.navigator as { keyboard?: { lock?(keys: string[]): Promise<void> } } | undefined)?.keyboard;
  kb?.lock?.(['Escape']).catch(() => {});
}
