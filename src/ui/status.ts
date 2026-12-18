/**
 * The bottom-right message line (#error): one message per source (an error, the GPU, the audio, the input,
 * the camera), shown together. Setting the same text again changes nothing, so a repeated state never
 * spams; `null` clears that source's message once it recovered.
 */
export class StatusLine {
  private readonly items = new Map<string, string>();
  private readonly timers = new Map<string, number>();

  constructor(readonly el: HTMLElement) {}

  /** Show `text` for `key` (null clears it). `ms`: clear it by itself after that long. */
  set(key: string, text: string | null, ms = 0) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    if (text && ms > 0) this.timers.set(key, window.setTimeout(() => this.set(key, null), ms));
    if ((this.items.get(key) ?? null) === (text || null)) return;
    if (text) this.items.set(key, text);
    else this.items.delete(key);
    this.el.textContent = [...this.items.values()].join(' · ');
  }

  get(key: string) {
    return this.items.get(key) ?? null;
  }
}
