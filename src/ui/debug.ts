import type { AnalysisFrame } from '../audio/messages.ts';
import { musicState } from '../state/musicState.ts';
import { download } from './download.ts';

const HISTORY_SECONDS = 4;
const W = 480;
const H = 265;

export interface Mark {
  wallTime: string;
  audioTime: number;
  state: Omit<typeof musicState, 'spectrum'>;
}

/** Debug overlay: spectrum, band meters, onset envelope with beat ticks, BPM, section, marks. */
export class DebugOverlay {
  readonly el = document.createElement('div');
  private readonly canvas = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  private readonly bpmEl = document.createElement('div');
  private readonly infoEl = document.createElement('div');
  private flux: { time: number; v: number; conf: number }[] = [];
  private beats: number[] = [];
  private fluxPeak = 1e-3;
  readonly marks: Mark[] = [];
  fps = 0;
  source = '';
  scene = '';
  /** Beat gate (0..1): how much beat flashing the scene is allowed. */
  gate = 0;
  palette = '';
  /** Flash limiter: flashes in the last second, red flashes, damping 0..1. */
  limiter = { flashes: 0, redFlashes: 0, damping: 0, pulseScale: 1 };
  strobe = false;
  /** Seconds recorded so far, or -1 when not recording. */
  recording = -1;

  constructor() {
    this.el.id = 'debug';
    this.bpmEl.dataset.testid = 'bpm';
    this.bpmEl.className = 'bpm';
    this.infoEl.className = 'info';
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.g = this.canvas.getContext('2d')!;
    this.g.scale(dpr, dpr);
    const exportBtn = document.createElement('button');
    exportBtn.textContent = 'Export marks';
    exportBtn.onclick = () => this.exportMarks();
    const head = document.createElement('div');
    head.className = 'head';
    head.append(this.bpmEl, this.infoEl);
    this.el.append(head, this.canvas, exportBtn);
  }

  onFrame(msg: AnalysisFrame) {
    this.flux.push({ time: msg.feature.time, v: msg.feature.lowFlux, conf: msg.beat.beatConfidence });
    this.fluxPeak = Math.max(msg.feature.lowFlux, this.fluxPeak * 0.999);
    for (const b of msg.beats) this.beats.push(b.time);
    const cutoff = msg.feature.time - HISTORY_SECONDS;
    while (this.flux.length && this.flux[0].time < cutoff) this.flux.shift();
    while (this.beats.length && this.beats[0] < cutoff) this.beats.shift();
  }

  reset() {
    this.flux = [];
    this.beats = [];
    this.fluxPeak = 1e-3;
  }

  mark() {
    const { spectrum: _spectrum, ...state } = musicState;
    this.marks.push({ wallTime: new Date().toISOString(), audioTime: musicState.time, state: structuredClone(state) });
    console.info('[mark]', this.marks.at(-1));
  }

  private exportMarks() {
    download(`drop-marks-${Date.now()}.json`, JSON.stringify(this.marks, null, 2), 'application/json');
  }

  draw() {
    const s = musicState;
    const g = this.g;
    this.bpmEl.textContent = s.bpm > 0 ? `${s.bpm.toFixed(1)} BPM` : '--- BPM';
    this.infoEl.textContent =
      `tempo ${(s.confidence * 100).toFixed(0)}%  ·  beat ${(s.beatConfidence * 100).toFixed(0)}%  ·  gate ${(this.gate * 100).toFixed(0)}%  ·  ${this.fps.toFixed(0)} fps` +
      `  ·  marks ${this.marks.length}` +
      `${this.recording >= 0 ? `  ·  ● REC ${Math.floor(this.recording / 60)}:${String(Math.floor(this.recording % 60)).padStart(2, '0')}` : ''}\n` +
      `${s.section}${s.section === 'build' ? ` ${(s.buildProgress * 100).toFixed(0)}%${s.gap ? ' · break' : s.rollRate ? ` · roll 1/${4 * s.rollRate}` : ''}${s.expectedDrop >= 0 ? ` · drop in ${Math.max(0, s.expectedDrop - s.time).toFixed(1)}s` : ''}` : ''}  ·  scene ${this.scene}  ·  palette ${this.palette}` +
      `  ·  strobe ${this.strobe ? 'on' : 'off'}  ·  flashes/s ${this.limiter.flashes}/${this.limiter.redFlashes}` +
      `${this.limiter.pulseScale < 1 ? ` pulses ${(this.limiter.pulseScale * 100).toFixed(0)}%` : ''}` +
      `${this.limiter.damping > 0 ? ` damped ${(this.limiter.damping * 100).toFixed(0)}%` : ''}\n${this.source}`;

    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(0, 0, W, H);

    // Spectrum (log frequency).
    const sh = 80;
    const n = s.spectrum.length;
    for (let i = 0; i < n; i++) {
      const v = s.spectrum[i];
      g.fillStyle = `hsl(${200 - (i / n) * 200}, 90%, 60%)`;
      g.fillRect(8 + (i * (W - 16)) / n, 8 + sh * (1 - v), (W - 16) / n - 1, sh * v);
    }

    // Band meters.
    const bands = [
      ['sub', s.bands.sub],
      ['bass', s.bands.bass],
      ['mid', s.bands.mid],
      ['high', s.bands.high],
    ] as const;
    g.font = '11px ui-monospace, monospace';
    bands.forEach(([name, v], i) => {
      const y = 98 + i * 14;
      const lvl = Math.min(1, Math.max(0, (20 * Math.log10(v + 1e-9) + 70) / 70));
      g.fillStyle = '#333';
      g.fillRect(48, y, 200, 10);
      g.fillStyle = '#7cf';
      g.fillRect(48, y, 200 * lvl, 10);
      g.fillStyle = '#ccc';
      g.fillText(name, 8, y + 9);
    });

    // Bar position: 4 dots, current beat lit, flash on the beat.
    const beatInBar = Math.floor(s.barPhase * 4);
    for (let i = 0; i < 4; i++) {
      const on = s.bpm > 0 && i === beatInBar;
      g.fillStyle = on ? `rgba(255,${i === 0 ? 80 : 255},80,${0.3 + 0.7 * s.beatPulse})` : '#333';
      g.beginPath();
      g.arc(300 + i * 40, 125, 14, 0, Math.PI * 2);
      g.fill();
    }

    // Onset envelope (low-band flux) with predicted beat ticks.
    const top = 175;
    const h = H - top - 8;
    const t1 = s.time;
    const t0 = t1 - HISTORY_SECONDS;
    const x = (t: number) => 8 + ((t - t0) / HISTORY_SECONDS) * (W - 16);
    g.strokeStyle = '#f5a';
    for (const b of this.beats) {
      g.beginPath();
      g.moveTo(x(b), top);
      g.lineTo(x(b), top + h);
      g.stroke();
    }
    g.strokeStyle = '#9f9';
    g.beginPath();
    this.flux.forEach((p, i) => {
      const y = top + h * (1 - Math.min(1, p.v / this.fluxPeak));
      if (i === 0) g.moveTo(x(p.time), y);
      else g.lineTo(x(p.time), y);
    });
    g.stroke();
    g.strokeStyle = '#fd4';
    g.beginPath();
    this.flux.forEach((p, i) => {
      const y = top + h * (1 - p.conf);
      if (i === 0) g.moveTo(x(p.time), y);
      else g.lineTo(x(p.time), y);
    });
    g.stroke();
    g.fillStyle = '#888';
    g.fillText('low-band flux (green) · predicted beats (pink) · beat confidence (yellow)', 8, top - 4);
  }
}
