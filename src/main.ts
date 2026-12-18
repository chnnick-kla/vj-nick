import { AutoStatusTracker, InputHealth, type Health } from './audio/health.ts';
import { AudioInput, SupersededError } from './audio/input.ts';
import { InputRecorder } from './audio/recorder.ts';
import { advanceTo, applyFrame, musicState, resetMusicState } from './state/musicState.ts';
import { runDemoClock } from './state/demoClock.ts';
import { DebugOverlay } from './ui/debug.ts';
import { Hud } from './ui/hud.ts';
import { ManualController } from './manual/controller.ts';
import { cameraSource } from './visuals/camera/source.ts';
import { download } from './ui/download.ts';
import { CustomPanel } from './ui/customPanel.ts';
import { toggleFullscreen, toggleUi } from './ui/output.ts';
import { OutputWindow, toggleFullscreenIn } from './ui/popout.ts';
import { MidiInput } from './midi/midi.ts';
import { MidiPanel } from './ui/midiPanel.ts';
import { MixPanel } from './ui/mixPanel.ts';
import { trackPointer } from './ui/pointer.ts';
import { Renderer, type Fx } from './visuals/renderer.ts';
import { StatusLine } from './ui/status.ts';
import { fillSoundTexture } from './visuals/custom/shadertoy.ts';
import { SCENES } from './visuals/scenes/index.ts';
import { StartScreen, checkSupport, type StartChoice } from './ui/startScreen.ts';
import './style.css';

// Dev URL params: ?demo=128 runs a fake beat clock instead of audio (&build=0.8 fakes a buildup,
// &story=1 cycles calm/build/drop/breakdown); ?scene=tunnel picks (and locks) a scene; &strobe=1 turns the strobe on;
// ?auto=1 starts in auto mode (the default is the manual VJ mode; the demo clock implies auto).
const params = new URLSearchParams(location.search);
const demoBpm = Number(params.get('demo')) || 0;
const startAuto = params.get('auto') === '1' || demoBpm > 0;
const startLive = params.get('live') === '1';
// ?safe=1: cap the strobe at 3 flashes/s (WCAG 2.3.1) for shows that need it.
const demoBuild = Number(params.get('build')) || 0;
const demoStory = params.get('story') === '1';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const support = checkSupport();
const sourceSel = $<HTMLSelectElement>('#source');
const fileInput = $<HTMLInputElement>('#file');
const fileBtn = $<HTMLButtonElement>('#file-btn');
const gainInput = $<HTMLInputElement>('#gain');
/** The message line: errors, plus GPU / audio / input / camera trouble while it lasts. */
const status = new StatusLine($('#error'));

const debug = new DebugOverlay();
const input = new AudioInput();
/** Tempo confidence the audio tracker needs before manual taps snap to its BPM. */
const SNAP_CONFIDENCE = 0.5;
/** Auto HUD: input problems and the one-word tracker state (analysis frames are one per 512-sample hop). */
let inputHealth = new InputHealth(input.ctx.sampleRate / 512);
let health: Health = { quiet: false, clipping: false, noBass: false };
const autoStatus = new AutoStatusTracker();
input.onFrame = (msg) => {
  applyFrame(msg, !manual.enabled);
  debug.onFrame(msg);
  health = inputHealth.update(msg.feature);
  manual.audioBpm = msg.beat.confidence >= SNAP_CONFIDENCE ? msg.beat.bpm : 0;
};
input.onStatus = (kind, text) => {
  // A lost input came back (re-opened by AudioInput): the picker shows it again.
  if (kind === 'input' && !text && status.get('input')) void refreshDevices();
  status.set(kind, text);
};
cameraSource.onStatus = (text) => status.set('camera', text);
input.onSourceChange = () => {
  stopRecording(); // one recording = one source, so mark times stay valid
  resetMusicState();
  debug.reset();
  inputHealth = new InputHealth(input.ctx.sampleRate / 512);
};

if (!support.webgl2) {
  // The start screen explains it; nothing below can run without WebGL 2.
  new StartScreen({ urlMode: null, urlSafe: false, support, onStart: async () => {} });
  throw new Error('Drop needs WebGL 2');
}
const renderer = new Renderer($('#app'), [...SCENES]);
renderer.onContextStatus = (text, ms) => status.set('gpu', text, ms);
const mouse = trackPointer(renderer.canvas);
const customPanel = new CustomPanel(renderer, {
  fillSound: (out) => {
    const { freq, wave } = input.soundBytes();
    fillSoundTexture(freq, wave, out);
  },
  sampleRate: input.ctx.sampleRate,
  size: () => renderer.drawingSize,
  mouse,
});
customPanel.onChange = () => {
  manual.scenesChanged();
  syncAuto();
};
$<HTMLButtonElement>('#custom-btn').onclick = () => customPanel.toggle();
const sceneParam = params.get('scene');
if (sceneParam) renderer.setSceneByName(sceneParam);
$<HTMLButtonElement>('#hide-btn').onclick = () => toggleUi(true);

const manual = new ManualController(renderer, SCENES.length);
renderer.onFallback = () => manual.sceneFellBack();
const hud = new Hud();
const modeBtn = $<HTMLButtonElement>('#mode-btn');
/** Auto mode's strobe toggle (manual mode fires bursts with S instead). */
let autoStrobe = false;

const strobeBtn = $<HTMLButtonElement>('#strobe-btn');
const blackoutBtn = $<HTMLButtonElement>('#blackout-btn');
const whiteoutBtn = $<HTMLButtonElement>('#whiteout-btn');
const autoBtn = $<HTMLButtonElement>('#auto-btn');
function setStrobe(on: boolean) {
  autoStrobe = on;
  if (!manual.enabled) renderer.strobe.enabled = on;
  strobeBtn.setAttribute('aria-pressed', String(on && !manual.enabled));
  strobeBtn.textContent = manual.enabled ? 'Strobe (S)' : `Strobe ${on ? 'on' : 'off'}`;
}
function setManual(on: boolean) {
  // Leaving manual: its clock and section must not linger (with no audio, nothing else would overwrite them).
  if (manual.enabled && !on) resetMusicState();
  manual.setEnabled(on, autoStrobe);
  syncMode();
}
function syncMode() {
  const on = manual.enabled;
  modeBtn.textContent = !on ? 'Auto' : manual.performer.live ? 'Live' : 'Manual';
  modeBtn.setAttribute('aria-pressed', String(on));
  autoBtn.disabled = on;
  document.body.classList.toggle('manual', on);
  setStrobe(autoStrobe);
  syncAuto();
}
/** Blackout (B) and whiteout (N) cut on the next frame and are exclusive: turning one on turns the other off. */
function setBlackout(on: boolean) {
  renderer.blackout = on;
  if (on) renderer.whiteout = false;
  syncOut();
}
function setWhiteout(on: boolean) {
  renderer.whiteout = on;
  if (on) renderer.blackout = false;
  syncOut();
}
function syncOut() {
  blackoutBtn.setAttribute('aria-pressed', String(renderer.blackout));
  whiteoutBtn.setAttribute('aria-pressed', String(renderer.whiteout));
}
/** Momentary FX: on while the key (or a pad learned as it) is held. */
const FX_KEYS: Readonly<Record<string, keyof Fx>> = { KeyZ: 'freeze', KeyG: 'glitch', KeyV: 'trails', KeyI: 'invert' };
const FX_LABEL: Readonly<Record<keyof Fx, string>> = { freeze: 'FREEZE', glitch: 'GLITCH', trails: 'TRAILS', invert: 'INVERT' };
/**
 * Esc: back to a clean state without leaving the show. Blackout, whiteout, FX, palette lock, a held build
 * (no drop) and a held strobe are released, and the mix goes back to its defaults. The look, the tempo and
 * the mode stay.
 */
function panic() {
  setBlackout(false);
  setWhiteout(false);
  for (const k of Object.keys(renderer.fx) as (keyof Fx)[]) renderer.fx[k] = false;
  renderer.director.paletteLocked = false;
  manual.panic();
  renderer.params.resetAll();
}
function syncAuto() {
  autoBtn.setAttribute('aria-pressed', String(!renderer.director.sceneLocked));
}
setStrobe(params.get('strobe') === '1');
// Strobe flash cap (3/s, photosensitive safety): off by default at the user's request; ?safe=1 restores it.
renderer.strobe.capped = params.get('safe') === '1';
setManual(!startAuto);
if (startLive && manual.enabled) manual.setLive(true);
syncMode();
syncStrobeTitle();
strobeBtn.onclick = () => {
  if (!manual.enabled) setStrobe(!autoStrobe);
  else if (manual.performer.live) renderer.strobe.flash();
  else renderer.strobe.trigger();
};
// The button cycles Manual -> Live -> Auto -> Manual (keys: L = live on/off, Tab = auto on/off).
modeBtn.onclick = () => {
  if (!manual.enabled) {
    manual.setLive(false);
    setManual(true);
  } else if (!manual.performer.live) {
    manual.setLive(true);
    syncMode();
  } else setManual(false);
};
blackoutBtn.onclick = () => setBlackout(!renderer.blackout);
whiteoutBtn.onclick = () => setWhiteout(!renderer.whiteout);
autoBtn.onclick = () => {
  renderer.autoScene();
  syncAuto();
};

// Record input (Shift+R: a plain R was too easy to hit mid-set): saves exactly what the analyzer heard (mono,
// after gain) as a WAV, plus the marks taken meanwhile with their time in the WAV, so a room test can be
// replayed offline (npm run analyze -- rec.wav rec-marks.json).
const recorder = new InputRecorder();
const recordBtn = $<HTMLButtonElement>('#record-btn');
let marksFrom = 0;
let stopping = false;
function syncRecord() {
  recordBtn.setAttribute('aria-pressed', String(recorder.active));
  recordBtn.textContent = recorder.active ? 'Stop recording' : 'Record';
}
function startRecording() {
  if (recorder.active || demoBpm) return;
  recorder.start();
  marksFrom = debug.marks.length;
  stopping = false;
  input.setRecording(true);
  syncRecord();
}
function stopRecording() {
  if (!recorder.active || stopping) return;
  stopping = true;
  input.setRecording(false); // the worklet replies with a `last` chunk
}
input.onAudio = (c) => {
  const room = recorder.push(c);
  if (c.last) saveRecording();
  else if (!room) stopRecording();
};
function saveRecording() {
  const rec = recorder.finish();
  stopping = false;
  syncRecord();
  if (!rec) return;
  const name = `drop-rec-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  download(`${name}.wav`, rec.wav as Uint8Array<ArrayBuffer>, 'audio/wav');
  const marks = debug.marks.slice(marksFrom).map((m) => ({ ...m, wavTime: m.audioTime - rec.startTime }));
  const meta = { recording: `${name}.wav`, source: input.sourceLabel, sampleRate: rec.sampleRate, startTime: rec.startTime, duration: rec.duration, marks };
  download(`${name}-marks.json`, JSON.stringify(meta, null, 2), 'application/json');
}
recordBtn.onclick = () => (recorder.active ? stopRecording() : startRecording());

// Exposed for Playwright and console poking.
(window as unknown as { __drop: unknown }).__drop = { musicState, debug, input, renderer, recorder, manual, camera: cameraSource, get midi() { return midi; } };

/** Device list; while a file plays, a selected "File: name" entry shows that instead. */
async function refreshDevices() {
  const devices = await input.listDevices();
  const options = devices.map((d) => new Option(d.label, d.deviceId));
  if (!input.activeDeviceId) options.push(new Option(`File: ${input.sourceLabel}`, 'file'));
  else if (!devices.some((d) => d.deviceId === input.activeDeviceId)) {
    options.unshift(new Option(input.sourceLabel, input.activeDeviceId)); // e.g. ids hidden pre-permission
  }
  sourceSel.replaceChildren(...options);
  sourceSel.value = input.activeDeviceId || (options.length ? options[options.length - 1].value : '');
}

function showError(prefix: string, e: unknown) {
  if (e instanceof SupersededError) return; // a newer pick replaced this one
  status.set('error', `${prefix}: ${(e as Error).message}`);
}

async function useMic(deviceId?: string) {
  status.set('error', null);
  try {
    await input.useMic(deviceId);
  } catch (e) {
    showError('Audio input failed', e);
  }
  debug.source = input.sourceLabel;
  await refreshDevices(); // labels and real ids appear once permission is granted
}

let running = false;
/** The start screen's animated background (before the show starts). */
let previewing = false;
const PREVIEW_BPM = 122;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
/** Hide the start screen and start drawing (once). */
function showApp() {
  startScreen?.hide();
  $('#controls').hidden = false;
  if (running) return;
  running = true;
  previewing = false;
  // The performer has the HUD; the analysis overlay is for auto mode and debugging (D shows it).
  debug.el.hidden = manual.enabled;
  $('#app').append(debug.el, hud.el);
  void keepAwake();
  schedule();
}

/** Keep the screen (and the projector) awake through quiet stretches; the lock drops when hidden. */
let wakeLock: { released: boolean } | null = null;
async function keepAwake() {
  const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ released: boolean }> } }).wakeLock;
  if (!wl || (wakeLock && !wakeLock.released)) return;
  try {
    wakeLock = await wl.request('screen');
  } catch {
    /* denied (e.g. battery saver): nothing to do */
  }
}
document.addEventListener('visibilitychange', () => {
  if (running && !document.hidden) void keepAwake();
});
// Cmd+R / Cmd+W mid-set would end the show and close the output window: ask first. (Not under automation.)
window.addEventListener('beforeunload', (e) => {
  if (running && !navigator.webdriver) e.preventDefault();
});
let audioStarted = false;
let audioInit: Promise<void> | null = null;
/** Build the audio graph once (a failed attempt may be retried). */
function initAudio() {
  audioInit ??= input.init().catch((e) => {
    audioInit = null;
    throw e;
  });
  return audioInit;
}
async function startAudio() {
  await initAudio();
  audioStarted = true;
  $('#controls').classList.add('has-audio');
  audioBtn.hidden = true;
  showApp();
  await useMic();
}
const audioBtn = $<HTMLButtonElement>('#audio-btn');

/** The start screen's choice: sound first (so a blocked mic keeps the start screen up), then the mode. */
async function start(c: StartChoice) {
  if (c.sound !== 'none') {
    await initAudio();
    if (c.sound === 'mic') await input.useMic();
    else await input.useFile(c.file!);
    audioStarted = true;
    $('#controls').classList.add('has-audio');
    debug.source = input.sourceLabel;
    void refreshDevices();
  }
  audioBtn.hidden = audioStarted;
  renderer.strobe.capped = c.capped;
  syncStrobeTitle();
  if (c.mode === 'auto') setManual(false);
  else {
    setManual(true);
    manual.setLive(c.mode === 'live');
    syncMode();
  }
  // The preview ran on a demo clock at low level: the show starts clean.
  renderer.params.resetAll();
  resetMusicState();
  (document.activeElement as HTMLElement | null)?.blur();
  showApp();
}
function syncStrobeTitle() {
  strobeBtn.title = renderer.strobe.capped ? 'Strobe (S). Flash limit on: at most 3 flashes/s' : 'Strobe (S). No flash limit';
}
audioBtn.onclick = () => {
  startAudio().catch((e) => status.set('error', `Could not start audio: ${(e as Error).message}`));
};
// Inputs plugged in or out: keep the picker current (AudioInput re-opens a lost input by itself).
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (audioStarted) void refreshDevices();
});
sourceSel.onchange = () => {
  if (sourceSel.value !== 'file') void useMic(sourceSel.value);
};
fileBtn.onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // so picking the same file again still fires change
  if (!file) return;
  status.set('error', null);
  try {
    await input.useFile(file);
    debug.source = input.sourceLabel;
    await refreshDevices();
  } catch (e) {
    showError('Could not play file', e);
  }
};
gainInput.oninput = () => input.setGain(Number(gainInput.value));

/** Text entry only: a focused select or slider must not swallow Space, Q/W/E or Tab mid-set. */
const TEXT_INPUTS = new Set(['text', 'search', 'number', 'email', 'url', 'password', 'tel']);
const typing = (e: Event) =>
  e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && TEXT_INPUTS.has(e.target.type));
// After using the audio picker or gain slider, hand the keys back to the performer.
for (const el of [sourceSel, gainInput]) el.addEventListener('change', () => el.blur());
/** H: controls+debug hidden (HUD stays) -> everything hidden -> everything back. */
function cycleUi() {
  const ui = document.body.classList.contains('ui-hidden');
  const hudOff = document.body.classList.contains('hud-hidden');
  if (!ui) toggleUi(true);
  else if (!hudOff) document.body.classList.add('hud-hidden');
  else {
    document.body.classList.remove('hud-hidden');
    toggleUi(false);
  }
}
/** An event's time on this window's clock (pop-out events carry the pop-out's own time origin). */
function eventTime(e: Event) {
  const view = (e as UIEvent).view as Window | null;
  const origin = view && view !== window ? view.performance.timeOrigin : performance.timeOrigin;
  return (e.timeStamp + origin - performance.timeOrigin) / 1000;
}
/**
 * Keys the keyboard is holding down (not MIDI). Focus loss eats their keyups, so blur releases these and
 * only these: Web MIDI keeps arriving without focus, so a held pad must not be released (that would fire
 * its drop early, and the pad's real release would then do nothing).
 */
const keyboardHeld = new Set<string>();
const isMidi = (e: KeyboardEvent) => !!(e as { fromMidi?: boolean }).fromMidi;
/** Modifier keys alone are never learned (Shift is learned with the key it goes with). */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
function onKeyDown(e: KeyboardEvent) {
  if (!isMidi(e)) keyboardHeld.add(e.code);
  // The start screen is a normal form (Tab, arrows, Enter); performer keys start with the show.
  if (!running) return;
  if (typing(e)) return;
  // MIDI learn, step 1: this key is the one to bind (the app doesn't act on it). Esc cancels.
  // Learning a fader for a parameter: keys keep playing; Esc cancels.
  if (midi.map.pendingParam && e.key === 'Escape') {
    midi.cancelLearn();
    return;
  }
  // A clicked button or select keeps focus: performer keys must not press it again (Space, Enter) or
  // type-select an option (R, A...). Hand focus back and play the key.
  const t = e.target;
  if ((t instanceof HTMLButtonElement || t instanceof HTMLSelectElement) && !(e as { fromMidi?: boolean }).fromMidi) {
    e.preventDefault();
    t.blur();
  }
  if (midi.map.learn !== 'off' && !midi.map.pendingParam && !e.repeat && !(e as { fromMidi?: boolean }).fromMidi) {
    e.preventDefault();
    if (e.key === 'Escape') midi.cancelLearn();
    else if (!MODIFIERS.has(e.key)) {
      // Shift is part of the binding (Shift+Tab, Shift+1 recall): Shift then the key learns both.
      midi.map.learnKeyPressed({ code: e.code, key: e.key, shift: e.shiftKey });
      midi.onChange();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (!e.repeat) panic();
    return;
  }
  const fx = FX_KEYS[e.code];
  if (fx) {
    e.preventDefault();
    renderer.fx[fx] = true;
    return;
  }
  // Shift+Tab: auto / manual. A stray Tab (next to Q) would leave manual and reset the clock, so it does nothing.
  if (e.key === 'Tab') {
    e.preventDefault();
    if (e.shiftKey && !e.repeat) setManual(!manual.enabled);
    return;
  }
  if (manual.enabled && running && manual.keyDown(e, eventTime(e))) {
    e.preventDefault(); // Space would scroll or press a focused button
    if (e.code === 'KeyL') syncMode();
    return;
  }
  if (e.repeat) return;
  if (e.key === '/' || e.key === '?') hud.toggleKeys();
  if (e.key === 'c' || e.key === 'C') customPanel.toggle();
  if (e.key === 'm' || e.key === 'M') debug.mark();
  if (e.key === 'd' || e.key === 'D') debug.el.hidden = !debug.el.hidden;
  // F full-screens the window it was pressed in (the pop-out on the projector, or this one).
  if (e.key === 'f' || e.key === 'F') toggleFullscreenIn(((e as UIEvent).view as Window | null)?.document ?? document);
  if (e.key === 'o' || e.key === 'O') toggleOutput();
  if (e.key === 'k' || e.key === 'K') midi.startLearn();
  if (e.key === 'x' || e.key === 'X') mixPanel.toggle();
  if (e.key === 'h' || e.key === 'H') cycleUi();
  if (e.code === 'KeyR' && e.shiftKey) (recorder.active ? stopRecording() : startRecording());
  if (e.key === 'b' || e.key === 'B') setBlackout(!renderer.blackout);
  if (e.key === 'n' || e.key === 'N') setWhiteout(!renderer.whiteout);
  if (e.key === 'p' || e.key === 'P') renderer.director.paletteLocked = !renderer.director.paletteLocked;
  if (!manual.enabled) {
    if (e.key === 's' || e.key === 'S') setStrobe(!autoStrobe);
    if (e.key === 'a' || e.key === 'A') renderer.autoScene();
    // Number keys pick among the scenes auto can play (not the camera: that's manual mode's E).
    const autoScenes = renderer.scenes.map((sc, i) => (sc.sections?.length === 0 ? -1 : i)).filter((i) => i >= 0);
    const n = Number(e.key);
    if (n >= 1 && n <= autoScenes.length) renderer.setScene(autoScenes[n - 1]);
  }
  syncAuto();
}
function onKeyUp(e: KeyboardEvent) {
  if (!isMidi(e)) keyboardHeld.delete(e.code);
  const fx = FX_KEYS[e.code];
  if (fx) renderer.fx[fx] = false;
  if (manual.enabled && manual.keyUp(e, eventTime(e))) e.preventDefault();
}
/**
 * Keyups never arrive once focus leaves both windows: release a held build / strobe instead of leaving it
 * stuck. Moving focus between this window and the pop-out is not leaving (checked after the focus settles).
 */
function onBlur(e: Event) {
  // Which window lost focus; the only blur that isn't leaving is focus moving to the other window.
  const from = (e.target as Window | null) ?? window;
  setTimeout(() => {
    const other = from === window ? (output.isOpen ? output.win!.document : null) : document;
    if (!other?.hasFocus()) releaseKeyboard();
  }, 0);
}
/** Release what the keyboard held, unless a MIDI pad still holds the same key. */
function releaseKeyboard() {
  const pads = midi.map.heldCodes();
  const lost = (code: string) => keyboardHeld.has(code) && !pads.has(code);
  manual.releaseHeld({ space: lost('Space'), strobe: lost('KeyS') });
  for (const [code, fx] of Object.entries(FX_KEYS)) if (lost(code)) renderer.fx[fx] = false;
  keyboardHeld.clear();
}
window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', onBlur);
document.addEventListener('visibilitychange', () => {
  // This window hidden while the pop-out shows the output (e.g. the laptop lid view) is fine.
  if (document.hidden && !output.isOpen) releaseKeyboard();
});
$('#fullscreen-btn').onclick = toggleFullscreen;

// MIDI (K or the MIDI button): a learned pad / button / knob acts as its key, with the MIDI event's own
// timestamp. Pad down = keydown, pad up = keyup, so holds, live hits and the strobe all work from a pad.
const midi = new MidiInput();
const midiPanel = new MidiPanel(midi);
$('#app').append(midiPanel.el);
$<HTMLButtonElement>('#midi-btn').onclick = () => midiPanel.toggle();
// Mix (X or the Mix button): faders, knobs and on-screen sliders for the continuous parameters.
const mixPanel = new MixPanel(renderer.params, midi);
$('#app').append(mixPanel.el);
$<HTMLButtonElement>('#mix-btn').onclick = () => mixPanel.toggle();
midi.map.paramValue = (id) => renderer.params.norm(id);
midi.onParam = (a) => renderer.params.setNorm(a.param, a.norm, a.id);
renderer.params.onChange = (id) => {
  mixPanel.sync(id);
  mixPanel.refresh();
};
midi.onClock = (kind, timeStamp) => manual.clockIn(kind, timeStamp / 1000);
midi.onChange = () => {
  midiPanel.render();
  mixPanel.render();
};
midi.onAction = (a, timeStamp) => {
  // The same handlers as the keyboard; a plain object, so its time is the MIDI event's (same clock as ours).
  const e = {
    type: a.type, code: a.code, key: a.key, timeStamp, repeat: false, fromMidi: true,
    shiftKey: !!a.shift, ctrlKey: false, altKey: false, metaKey: false, target: null, view: null, preventDefault() {},
  } as unknown as KeyboardEvent;
  if (a.type === 'keydown') onKeyDown(e);
  else onKeyUp(e);
};
void midi.resume();

// The second view: the output on its own window (O). Closing it brings the output back here.
const output = new OutputWindow(renderer, $('#app'), { down: onKeyDown, up: onKeyUp, blur: onBlur });
const outputBtn = $<HTMLButtonElement>('#output-btn');
output.onChange = () => {
  outputBtn.setAttribute('aria-pressed', String(output.isOpen));
  outputBtn.textContent = output.isOpen ? 'Close output' : 'Output window';
  document.body.classList.toggle('popped-out', output.isOpen);
  schedule(); // frames now come from the window that shows the output
};
function toggleOutput() {
  if (output.isOpen) output.close();
  else if (!output.open()) status.set('error', 'The browser blocked the output window: allow pop-ups for this site.');
}
outputBtn.onclick = toggleOutput;
// Leaving or reloading this page takes the pop-out with it (it has nothing to show on its own).
window.addEventListener('pagehide', () => output.win?.close());


/**
 * Frames come from the window that shows the output: the pop-out's own refresh when it is open (so the
 * projector is never paced by this window, which may sit behind others), else this window. A token stops
 * a stale callback from running a second loop; a watchdog restarts the loop if the pop-out closed with a
 * frame still pending (its callback never fires).
 */
let loopToken = 0;
function schedule() {
  if (!running && !previewing) return;
  const token = ++loopToken;
  const host = output.isOpen ? output.win! : window;
  host.requestAnimationFrame(() => {
    if (token === loopToken) loop(performance.now());
  });
}
setInterval(() => {
  if ((!running && !previewing) || performance.now() - lastFrame < 500) return;
  if (output.win && output.win.closed) output.restore();
  schedule();
}, 250);

let lastFrame = performance.now();
function loop(now: number) {
  const dt = now - lastFrame;
  lastFrame = now;
  debug.fps += 0.05 * (1000 / Math.max(1, dt) - debug.fps);
  if (!running) {
    // Behind the start screen: a gentle demo of the real renderer (no strobe, no drops).
    runDemoClock(PREVIEW_BPM, now / 1000);
    renderer.render(musicState, dt / 1000);
    if (reducedMotion.matches) previewing = false; // one still frame
    else schedule();
    return;
  }
  const audioRunning = audioStarted && input.sourceLabel !== '';
  if (demoBpm) runDemoClock(demoBpm, now / 1000, demoBuild, demoStory);
  else if (manual.enabled) {
    if (audioRunning) advanceTo(input.visualTime()); // levels and spectrum still come from the audio
    manual.update(musicState, now / 1000, audioRunning);
  } else advanceTo(input.visualTime());
  renderer.render(musicState, dt / 1000);
  hud.update({
    manual: manual.enabled,
    live: manual.enabled && manual.performer.live,
    label: manual.enabled ? manual.label : renderer.sceneName.toUpperCase(),
    state: musicState,
    locked: manual.enabled ? manual.performer.tapped : musicState.beatConfidence >= 0.7,
    roundBpm: manual.performer.tempo.roundBpm,
    snapped: manual.enabled && manual.performer.tempo.snapped,
    build: manual.enabled && manual.performer.building ? manual.performer.buildProgressAt(now / 1000) : -1,
    strobeActive: renderer.strobe.flashes.length > 0,
    output: renderer.blackout ? 'BLACKOUT' : renderer.whiteout ? 'WHITEOUT' : '',
    fx: [
      ...(Object.keys(FX_LABEL) as (keyof Fx)[]).filter((k) => renderer.fx[k]).map((k) => FX_LABEL[k]),
      renderer.director.paletteLocked ? 'PALETTE LOCK' : '',
      manual.clockLocked(now / 1000) ? 'MIDI CLOCK' : '',
      manual.enabled ? manual.cueText(now / 1000) : '',
    ].filter(Boolean).join(' · '),
    camera: [manual.enabled ? manual.cameraLabel : '', midiPanel.learnText, renderer.params.summary()].filter(Boolean).join(' · '),
    status: manual.enabled || !audioRunning ? '' : [autoStatus.update(musicState, musicState.section, health, musicState.time),
      health.clipping ? 'CLIPPING' : '', health.noBass ? 'NO BASS' : ''].filter(Boolean).join(' · '),
  });
  debug.scene = renderer.sceneName;
  debug.gate = renderer.beatGate.value;
  debug.palette = renderer.paletteName;
  debug.limiter = renderer.limiter.stats();
  debug.strobe = renderer.strobe.enabled;
  debug.recording = recorder.active ? recorder.seconds : -1;
  if (!debug.el.hidden) debug.draw();
  schedule();
}

// Last: the loop's state above must exist before the first frame is scheduled.
let startScreen: StartScreen | null = null;
if (demoBpm) {
  debug.source = `demo clock ${demoBpm} BPM`;
  showApp();
} else {
  startScreen = new StartScreen({
    urlMode: startLive ? 'live' : startAuto ? 'auto' : null,
    urlSafe: params.get('safe') === '1',
    support,
    onStart: start,
  });
  // The preview: master and pulse low, so the page reads first. Reduced motion: one still frame.
  renderer.params.setNorm('master', 0.45, 'reset');
  renderer.params.setNorm('pulse', 0.35, 'reset');
  previewing = true;
  schedule();
}
