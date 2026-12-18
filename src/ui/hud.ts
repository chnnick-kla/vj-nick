import type { MusicState } from '../state/musicState.ts';

export interface HudInfo {
  manual: boolean;
  /** Live mode: no clock, presses are the beat. */
  live: boolean;
  /** "SHAPES 3" etc. (manual) or the scene name (auto). */
  label: string;
  state: Readonly<MusicState>;
  /** A tempo was tapped (manual); auto: the tracker's beat confidence is high. */
  locked: boolean;
  roundBpm: boolean;
  /** The tapped BPM snapped to the audio tracker's. */
  snapped: boolean;
  /** 0..1 while space is held (manual build), else -1. */
  build: number;
  strobeActive: boolean;
  /** 'BLACKOUT', 'WHITEOUT' or ''. */
  output: string;
  /** Held FX, palette lock and cue notes, joined ('' = none). */
  fx: string;
  camera: string;
  /** Auto only: tracker status and input problems, e.g. "LOCKED · NO BASS" ('' in manual). */
  status: string;
}

/** Bars in a phrase (the HUD's phrase counter). */
const PHRASE_BARS = 8;

const KEYS = `SPACE tap = tempo (LIVE: each press = a hit) · hold = build · release = drop
Q shapes · W tunnel · E camera · T custom · again / 1-9 = look · \` then 1-9 save cue · SHIFT+1-9 recall cue
S strobe (LIVE: one flash) · [ ] nudge beat · - = BPM · 0 whole BPM · ⌫ clear tempo · , . spin
B blackout · N whiteout · P palette lock · hold: Z freeze · G glitch · V trails · I invert · ESC panic (all off)
L live on/off · K MIDI learn · X mix (faders) · O output window · F fullscreen · H hide UI · / keys
SHIFT+TAB auto/manual · SHIFT+R record`;

/**
 * The performer's corner readout (PLAN.md Phase 7): mode, look, BPM with a 4-dot bar counter, build bar,
 * strobe. H hides the controls first and leaves this up; a second H hides it too.
 */
export class Hud {
  readonly el = document.createElement('div');
  private readonly mode = document.createElement('span');
  private readonly look = document.createElement('span');
  private readonly bpm = document.createElement('span');
  private readonly dots: HTMLSpanElement[] = [];
  private readonly build = document.createElement('div');
  private readonly buildFill = document.createElement('div');
  private readonly flags = document.createElement('span');
  private readonly keys = document.createElement('pre');
  private last = '';

  constructor() {
    this.el.id = 'hud';
    const row = document.createElement('div');
    row.className = 'row';
    const beats = document.createElement('span');
    beats.className = 'dots';
    for (let i = 0; i < 4; i++) {
      const d = document.createElement('span');
      beats.append(d);
      this.dots.push(d);
    }
    this.mode.className = 'mode';
    this.look.className = 'look';
    this.bpm.className = 'bpm';
    this.flags.className = 'flags';
    row.append(this.mode, this.look, this.bpm, beats, this.flags);
    this.build.className = 'build';
    this.build.append(this.buildFill);
    this.keys.className = 'keys';
    this.keys.textContent = KEYS;
    this.el.append(row, this.build, this.keys);
  }

  toggleKeys() {
    this.keys.hidden = !this.keys.hidden;
  }

  update(h: HudInfo) {
    const s = h.state;
    const beatInBar = s.bpm > 0 ? Math.floor(s.barPhase * 4) : -1;
    const bpmText = h.live ? 'NO CLOCK' : h.manual && !h.locked && !h.snapped ? 'TAP SPACE' : s.bpm > 0 ? `${s.bpm.toFixed(h.roundBpm ? 0 : 1)} BPM${h.locked ? '' : '?'}${h.snapped ? ' ♪' : ''}` : '— BPM';
    const flags = [h.output, h.status, s.section.toUpperCase(), this.phrase(h), h.strobeActive ? 'STROBE' : '', h.fx, h.camera].filter(Boolean).join(' · ');
    const buildPct = h.build >= 0 ? Math.round(h.build * 100) : -1;
    // Live: the dot lights on each hit and goes out as its pulse plays out.
    const lit = h.live ? (s.beatPulse > 0.3 ? beatInBar : -1) : h.locked ? beatInBar : -1;
    const key = `${lit}|${h.live}|${h.manual}|${h.label}|${bpmText}|${beatInBar}|${h.locked}|${flags}|${buildPct}`;
    if (key === this.last) return;
    this.last = key;
    this.mode.textContent = h.live ? 'LIVE' : h.manual ? 'MANUAL' : 'AUTO';
    this.el.classList.toggle('manual', h.manual);
    this.look.textContent = h.label;
    this.bpm.textContent = bpmText;
    this.dots.forEach((d, i) => d.classList.toggle('on', i === lit));
    this.flags.textContent = flags;
    this.build.hidden = buildPct < 0;
    this.buildFill.style.width = `${Math.max(0, buildPct)}%`;
  }

  /**
   * "PHRASE 2 · BAR 3/8": 8-bar phrases counted from the last drop's downbeat (manual: from the tapped "1").
   * Only with a trusted beat grid (not live, and in auto only once a drop set the downbeat).
   */
  private phrase(h: HudInfo) {
    const s = h.state;
    if (h.live || !h.locked || s.bpm <= 0 || s.beatIndex < 0 || (!h.manual && s.downbeatIndex < 0)) return '';
    const bars = Math.floor((s.beatIndex - Math.max(0, s.downbeatIndex)) / 4);
    if (bars < 0) return '';
    return `PHRASE ${Math.floor(bars / PHRASE_BARS) + 1} · BAR ${(bars % PHRASE_BARS) + 1}/${PHRASE_BARS}`;
  }
}
