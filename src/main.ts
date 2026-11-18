import { AudioInput, SupersededError } from './audio/input.ts';
import { advanceTo, applyFrame, musicState, resetMusicState } from './state/musicState.ts';
import { runDemoClock } from './state/demoClock.ts';
import { DebugOverlay } from './ui/debug.ts';
import { autoHideUi, toggleFullscreen } from './ui/output.ts';
import { Renderer } from './visuals/renderer.ts';
import { SCENES } from './visuals/scenes/index.ts';
import './style.css';

// Dev URL params: ?demo=128 runs a fake beat clock instead of audio (&build=0.8 fakes a buildup);
// ?scene=tunnel picks a scene.
const params = new URLSearchParams(location.search);
const demoBpm = Number(params.get('demo')) || 0;
const demoBuild = Number(params.get('build')) || 0;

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
  resetMusicState();
  debug.reset();
};

const renderer = new Renderer($('#app'), SCENES);
renderer.setSceneByName(params.get('scene') ?? SCENES[0].name);
autoHideUi();

// Exposed for Playwright and console poking.
(window as unknown as { __drop: unknown }).__drop = { musicState, debug, input, renderer };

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
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === 'm' || e.key === 'M') debug.mark();
  if (e.key === 'd' || e.key === 'D') debug.el.hidden = !debug.el.hidden;
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  const n = Number(e.key);
  if (n >= 1 && n <= SCENES.length) renderer.setScene(n - 1);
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
  if (demoBpm) runDemoClock(demoBpm, now / 1000, demoBuild);
  else advanceTo(input.visualTime());
  renderer.render(musicState, dt / 1000);
  debug.scene = renderer.sceneName;
  debug.gate = renderer.beatGate.value;
  if (!debug.el.hidden) debug.draw();
  requestAnimationFrame(loop);
}
