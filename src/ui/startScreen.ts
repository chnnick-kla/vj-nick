/**
 * The entrance page: pick how to play (manual / live / auto) and the sound (none / mic / file), see the
 * flash warning, start. The last choice is remembered so a returning user starts with one press.
 * URL params (?auto, ?live, ?safe) override the stored choice for that visit and are not saved.
 */
export type StartMode = 'manual' | 'live' | 'auto';
export type StartSound = 'none' | 'mic' | 'file';

export interface StartChoice {
  mode: StartMode;
  sound: StartSound;
  file: File | null;
  capped: boolean;
}

export interface Support {
  webgl2: boolean;
  /** AudioWorklet in a secure context: sound analysis works. */
  audio: boolean;
  mic: boolean;
  midi: boolean;
  touchOnly: boolean;
}

const KEY = 'drop.start.v1';
interface Stored {
  mode: StartMode;
  sound: StartSound;
  capped: boolean;
}

export function checkSupport(): Support {
  let webgl2 = false;
  try {
    webgl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch {
    webgl2 = false;
  }
  return {
    webgl2,
    audio: window.isSecureContext && typeof AudioContext !== 'undefined' && 'audioWorklet' in AudioContext.prototype,
    mic: !!navigator.mediaDevices?.getUserMedia,
    midi: 'requestMIDIAccess' in navigator,
    touchOnly: matchMedia('(hover: none) and (pointer: coarse)').matches,
  };
}

function load(): Stored | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Stored> | null;
    if (!s || !['manual', 'live', 'auto'].includes(s.mode!) || !['none', 'mic', 'file'].includes(s.sound!)) return null;
    return { mode: s.mode!, sound: s.sound!, capped: !!s.capped };
  } catch {
    return null;
  }
}

function save(s: Stored) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: nothing to remember */
  }
}

const SOUND_HELP: Record<StartSound, string> = {
  none: 'Your taps set the tempo. You can add sound later from the toolbar.',
  mic: 'Your browser will ask to use the microphone. The audio is analysed on this device and never leaves it.',
  file: 'Pick an MP3, WAV or other audio file. It plays here and is not uploaded.',
};
const MODE_NAME: Record<StartMode, string> = { manual: 'Manual', live: 'Live', auto: 'Auto' };
const SOUND_NAME: Record<StartSound, string> = { none: 'no sound', mic: 'microphone', file: 'audio file' };

export interface StartScreenOptions {
  /** URL overrides for this visit. */
  urlMode: StartMode | null;
  urlSafe: boolean;
  support: Support;
  /** Start the app. Throwing shows the message on the start screen and leaves it up. */
  onStart: (c: StartChoice) => Promise<void>;
}

export class StartScreen {
  readonly el = document.querySelector<HTMLElement>('#start')!;
  private readonly form = document.querySelector<HTMLFormElement>('#start-form')!;
  private readonly cta = document.querySelector<HTMLButtonElement>('#start-btn')!;
  private readonly help = document.querySelector<HTMLElement>('#sound-help')!;
  private readonly fileRow = document.querySelector<HTMLElement>('#start-file-row')!;
  private readonly fileInput = document.querySelector<HTMLInputElement>('#start-file')!;
  private readonly fileName = document.querySelector<HTMLElement>('#start-file-name')!;
  private readonly safe = document.querySelector<HTMLInputElement>('#safe-check')!;
  private readonly error = document.querySelector<HTMLElement>('#start-error')!;
  private file: File | null = null;
  private busy = false;
  private autoPickedMic = false;

  constructor(private readonly opts: StartScreenOptions) {
    const stored = load();
    const { support } = opts;
    this.renderSupport(support);

    let mode: StartMode = opts.urlMode ?? stored?.mode ?? (support.touchOnly ? 'auto' : 'manual');
    let sound: StartSound = stored?.sound ?? (support.touchOnly ? 'mic' : 'none');
    if (!support.audio) {
      sound = 'none';
      if (mode === 'auto') mode = 'manual';
      for (const v of ['mic', 'file']) this.radio('sound', v).disabled = true;
      this.radio('mode', 'auto').disabled = true;
    } else if (!support.mic) {
      this.radio('sound', 'mic').disabled = true;
      if (sound === 'mic') sound = 'none';
    }
    // A file can't be remembered: the returning user picks it again.
    this.radio('mode', mode).checked = true;
    this.radio('sound', sound).checked = true;

    this.safe.checked = opts.urlSafe || (stored?.capped ?? matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (opts.urlSafe) {
      this.safe.disabled = true;
      document.querySelector('#safe-note')!.textContent = 'The flash limit is on: the link you opened sets it.';
    }

    if (stored) {
      const welcome = document.querySelector<HTMLElement>('#welcome')!;
      welcome.hidden = false;
      welcome.textContent = `Welcome back. Your last setup is picked: ${MODE_NAME[mode]} with ${SOUND_NAME[sound]}.`;
      (document.querySelector('#primer') as HTMLDetailsElement).open = false;
    }

    this.form.addEventListener('change', (e) => {
      if ((e.target as HTMLInputElement).name === 'mode') this.autoPickedMic = false;
      this.sync();
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submit();
    });
    document.querySelector<HTMLButtonElement>('#start-file-btn')!.onclick = () => this.fileInput.click();
    this.fileInput.onchange = () => {
      const f = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (!f) return;
      this.file = f;
      this.fileName.textContent = f.name;
      this.sync();
      if (this.pendingFileStart) {
        this.pendingFileStart = false;
        void this.submit();
      }
    };
    // Enter anywhere on the page starts (the form's own Enter covers its controls).
    document.addEventListener('keydown', (e) => {
      if (this.el.hidden || e.key !== 'Enter' || e.target !== document.body) return;
      e.preventDefault();
      this.form.requestSubmit();
    });
    this.sync();
    // A returning user starts with one press.
    if (stored && support.webgl2) this.cta.focus({ preventScroll: true });
  }

  private pendingFileStart = false;

  private radio(name: string, value: string) {
    return this.form.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
  }

  private value<T extends string>(name: string): T {
    return (this.form.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? '') as T;
  }

  private renderSupport(s: Support) {
    const el = document.querySelector<HTMLElement>('#support')!;
    const lines: string[] = [];
    if (!s.webgl2) {
      lines.push('✕ Drop needs WebGL 2, which this browser or graphics card does not provide. Try a current Chrome or Edge, and turn on hardware acceleration.');
    }
    if (!s.audio) lines.push('✕ Sound analysis is not available here (it needs HTTPS and a current browser). Manual and Live still work.');
    else if (!s.mic) lines.push('✕ This browser cannot use a microphone. Use an audio file, or play without sound.');
    if (s.touchOnly) lines.push('ⓘ Drop is played from a keyboard or MIDI controller. On a phone or tablet, Auto with the microphone works best.');
    else if (!s.midi) lines.push('ⓘ MIDI controllers need Chrome or Edge. The keyboard works everywhere.');
    el.hidden = lines.length === 0;
    el.replaceChildren(...lines.map((l) => Object.assign(document.createElement('p'), { textContent: l })));
    if (!s.webgl2) {
      this.form.querySelectorAll('fieldset, .safety, .cta, .primer').forEach((n) => ((n as HTMLElement).hidden = true));
    }
  }

  private sync() {
    const mode = this.value<StartMode>('mode');
    // Auto has nothing to follow without sound.
    const none = this.radio('sound', 'none');
    none.disabled = mode === 'auto';
    if (mode === 'auto' && none.checked) {
      const mic = this.radio('sound', 'mic');
      (mic.disabled ? this.radio('sound', 'file') : mic).checked = true;
      this.autoPickedMic = true;
    }
    const sound = this.value<StartSound>('sound');
    this.help.textContent =
      (this.autoPickedMic ? 'Auto mode needs sound to follow, so the microphone is picked. ' : '') + SOUND_HELP[sound];
    this.fileRow.hidden = sound !== 'file';
    const what = MODE_NAME[mode];
    this.cta.textContent =
      sound === 'file' && !this.file ? `Choose file and start ${what}` : sound === 'none' ? `Start ${what}` : `Start ${what} with ${SOUND_NAME[sound]}`;
    this.el.dataset.mode = mode;
  }

  private async submit() {
    if (this.busy) return;
    const sound = this.value<StartSound>('sound');
    if (sound === 'file' && !this.file) {
      this.pendingFileStart = true;
      this.fileInput.click();
      return;
    }
    const choice: StartChoice = { mode: this.value<StartMode>('mode'), sound, file: this.file, capped: this.safe.checked };
    this.busy = true;
    this.cta.disabled = true;
    this.error.hidden = true;
    try {
      await this.opts.onStart(choice);
      // URL overrides are for this visit only; keep the stored mode unless the user changed it here.
      const prev = load();
      const keepMode = this.opts.urlMode !== null && choice.mode === this.opts.urlMode;
      save({ mode: keepMode ? (prev?.mode ?? 'manual') : choice.mode, sound: choice.sound, capped: this.opts.urlSafe ? (prev?.capped ?? false) : choice.capped });
    } catch (e) {
      this.showError(sound, e);
    } finally {
      this.busy = false;
      this.cta.disabled = false;
    }
  }

  private showError(sound: StartSound, e: unknown) {
    const name = (e as { name?: string })?.name ?? '';
    let msg: string;
    if (sound === 'mic' && (name === 'NotAllowedError' || name === 'SecurityError')) {
      msg = 'The microphone is blocked. Allow it from the icon in the address bar, or choose Audio file or No sound, then start again.';
    } else if (sound === 'mic' && (name === 'NotFoundError' || name === 'OverconstrainedError')) {
      msg = 'No microphone or line-in was found. Plug one in, or choose Audio file or No sound.';
    } else if (sound === 'file' && name === 'EncodingError') {
      msg = 'This file could not be decoded. Try an MP3 or WAV file.';
    } else msg = `Could not start: ${(e as Error)?.message ?? String(e)}`;
    this.error.textContent = msg;
    this.error.hidden = false;
  }

  hide() {
    this.el.hidden = true;
  }
}
