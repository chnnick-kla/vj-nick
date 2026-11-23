import { AudioInput, SupersededError } from './audio/input.ts';
import { InputRecorder } from './audio/recorder.ts';
import { advanceTo, applyFrame, musicState, resetMusicState } from './state/musicState.ts';
import { runDemoClock } from './state/demoClock.ts';
import { DebugOverlay } from './ui/debug.ts';
import { download } from './ui/download.ts';
import { CustomPanel } from './ui/customPanel.ts';
import { toggleFullscreen, toggleUi } from './ui/output.ts';
import { trackPointer } from './ui/pointer.ts';
import { Renderer } from './visuals/renderer.ts';
import { fillSoundTexture } from './visuals/custom/shadertoy.ts';
import { SCENES } from './visuals/scenes/index.ts';
import './style.css';

// Dev URL params: ?demo=128 runs a fake beat clock instead of audio (&build=0.8 fakes a buildup,
// &story=1 cycles calm/build/drop/breakdown); ?scene=tunnel picks (and locks) a scene; &strobe=1 turns the strobe on.
const params = new URLSearchParams(location.search);
const demoBpm = Number(params.get('demo')) || 0;
const demoBuild = Number(params.get('build')) || 0;
const demoStory = params.get('story') === '1';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const startScreen = $('#start');
const startBtn = $<HTMLButtonElement>('#start-btn');
const sourceSel = $<HTMLSelectElement>('#source');
const fileInput = $<HTMLInputElement>('#file');
const fileBtn = $<HTMLButtonElement>('#file-btn');
const gainInput = $<HTMLInputElement>('#gain');
const errorEl = $('#error');

const debug = new DebugOverlay();
const input = new AudioInput();
input.onFrame = (msg) => {
  applyFrame(msg);
  debug.onFrame(msg);
};
input.onSourceChange = () => {
  stopRecording(); // one recording = one source, so mark times stay valid
  resetMusicState();
  debug.reset();
};

const renderer = new Renderer($('#app'), [...SCENES]);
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
customPanel.onChange = () => syncAuto();
$<HTMLButtonElement>('#custom-btn').onclick = () => customPanel.toggle();
const sceneParam = params.get('scene');
if (sceneParam) renderer.setSceneByName(sceneParam);
$<HTMLButtonElement>('#hide-btn').onclick = () => toggleUi(true);

const strobeBtn = $<HTMLButtonElement>('#strobe-btn');
const blackoutBtn = $<HTMLButtonElement>('#blackout-btn');
const autoBtn = $<HTMLButtonElement>('#auto-btn');
function setStrobe(on: boolean) {
  renderer.strobe.enabled = on;
  strobeBtn.setAttribute('aria-pressed', String(on));
  strobeBtn.textContent = `Strobe ${on ? 'on' : 'off'}`;
}
function setBlackout(on: boolean) {
  renderer.blackout = on;
  blackoutBtn.setAttribute('aria-pressed', String(on));
}
function syncAuto() {
  autoBtn.setAttribute('aria-pressed', String(!renderer.director.sceneLocked));
}
setStrobe(params.get('strobe') === '1');
syncAuto();
strobeBtn.onclick = () => setStrobe(!renderer.strobe.enabled);
blackoutBtn.onclick = () => setBlackout(!renderer.blackout);
autoBtn.onclick = () => {
  renderer.autoScene();
  syncAuto();
};

// Record input (R): saves exactly what the analyzer heard (mono, after gain) as a WAV, plus the marks
// taken meanwhile with their time in the WAV, so a room test can be replayed offline
// (npm run analyze -- rec.wav rec-marks.json).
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
(window as unknown as { __drop: unknown }).__drop = { musicState, debug, input, renderer, recorder };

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
  errorEl.textContent = `${prefix}: ${(e as Error).message}`;
}

async function useMic(deviceId?: string) {
  errorEl.textContent = '';
  try {
    await input.useMic(deviceId);
  } catch (e) {
    showError('Audio input failed', e);
  }
  debug.source = input.sourceLabel;
  await refreshDevices(); // labels and real ids appear once permission is granted
}

startBtn.onclick = async () => {
  startBtn.disabled = true;
  try {
    await input.init();
    startScreen.hidden = true;
    $('#app').append(debug.el);
    $('#controls').hidden = false;
    requestAnimationFrame(loop);
    await useMic();
  } catch (e) {
    errorEl.textContent = `Could not start audio: ${(e as Error).message}`;
    startBtn.disabled = false;
  }
};
sourceSel.onchange = () => {
  if (sourceSel.value !== 'file') void useMic(sourceSel.value);
};
fileBtn.onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // so picking the same file again still fires change
  if (!file) return;
  errorEl.textContent = '';
  try {
    await input.useFile(file);
    debug.source = input.sourceLabel;
    await refreshDevices();
  } catch (e) {
    showError('Could not play file', e);
  }
};
gainInput.oninput = () => input.setGain(Number(gainInput.value));

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'c' || e.key === 'C') customPanel.toggle();
  if (e.key === 'm' || e.key === 'M') debug.mark();
  if (e.key === 'd' || e.key === 'D') debug.el.hidden = !debug.el.hidden;
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  if (e.key === 'h' || e.key === 'H') toggleUi();
  if (e.key === 'r' || e.key === 'R') (recorder.active ? stopRecording() : startRecording());
  if (e.key === 's' || e.key === 'S') setStrobe(!renderer.strobe.enabled);
  if (e.key === 'b' || e.key === 'B') setBlackout(!renderer.blackout);
  if (e.key === 'a' || e.key === 'A') renderer.autoScene();
  const n = Number(e.key);
  if (n >= 1 && n <= renderer.scenes.length) renderer.setScene(n - 1);
  syncAuto();
});
$('#fullscreen-btn').onclick = toggleFullscreen;

if (demoBpm) {
  startScreen.hidden = true;
  $('#app').append(debug.el);
  debug.source = `demo clock ${demoBpm} BPM`;
  requestAnimationFrame(loop);
}

let lastFrame = performance.now();
function loop(now: number) {
  const dt = now - lastFrame;
  lastFrame = now;
  debug.fps += 0.05 * (1000 / Math.max(1, dt) - debug.fps);
  if (demoBpm) runDemoClock(demoBpm, now / 1000, demoBuild, demoStory);
  else advanceTo(input.visualTime());
  renderer.render(musicState, dt / 1000);
  debug.scene = renderer.sceneName;
  debug.gate = renderer.beatGate.value;
  debug.palette = renderer.paletteName;
  debug.limiter = renderer.limiter.stats();
  debug.strobe = renderer.strobe.enabled;
  debug.recording = recorder.active ? recorder.seconds : -1;
  if (!debug.el.hidden) debug.draw();
  requestAnimationFrame(loop);
}
