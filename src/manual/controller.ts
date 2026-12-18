import type { MusicState } from '../state/musicState.ts';
import { CAMERA_FILTERS } from '../visuals/camera/filters.ts';
import { cameraSource } from '../visuals/camera/source.ts';
import type { Renderer } from '../visuals/renderer.ts';
import { Deck, MODE_KEYS, type Mode } from './deck.ts';
import { Performer } from './performer.ts';
import { PARAM_IDS, paramDef, toNorm } from '../params.ts';
import { PALETTES } from '../visuals/palettes.ts';
import { CueBank } from './cues.ts';
import { MidiClock } from '../midi/clock.ts';
import type { ClockMessage } from '../midi/midi.ts';

/** Built-in scene names per mode (custom = every scene after the built-ins). */
const MODE_SCENE: Record<Exclude<Mode, 'custom'>, string> = { shapes: 'shapes', tunnel: 'tunnel', camera: 'camera' };
/** Phase nudge per [ ] press (Shift: x5). */
const NUDGE_PHASE = 0.01;
/** BPM nudge per - = press (Shift: x10). */
const NUDGE_BPM = 0.1;
/** , and . change the mix's Spin by this many rpm (Shift: 5×). */
const SPIN_STEP = 2;
/** How long the HUD shows "CUE 3 SAVED" and the like (s). */
const CUE_NOTE_SECONDS = 1.5;

/**
 * Manual VJ mode glue (PLAN.md Phase 7): keyboard -> performer clock + deck -> renderer and musicState.
 *
 * Keys (manual mode):
 *   Space        tap = tap tempo / resync the 1; hold = build; release = drop on the beat
 *   Q W E T      shapes / tunnel / camera / custom shaders (again = next variant)
 *   1-9          variant of the current mode
 *   S            strobe burst (one bar on the beat; hold = keep going), max 3 flashes/s
 *   [ ]          nudge the beat -/+10 ms (Shift: 50 ms)    - =   BPM -/+0.1 (Shift: 1)
 *   0            whole-number BPM on/off                    Backspace  forget the tempo
 *   L            live mode on/off: no beat clock, every Space press is one hit and every S press one flash
 *   , .          spin slower / faster (the mix's Spin, 2 rpm a press; Shift x5)
 *   ` then 1-9   save the look (mode + variant, palette, mix) as a cue     Shift+1-9  recall a cue
 */
export class ManualController {
  readonly performer = new Performer();
  readonly deck: Deck;
  private enabledFlag = false;

  /** The audio tracker's tempo when it is confident (else 0): taps snap to it (TapTempo.hint). */
  audioBpm = 0;
  readonly cues = new CueBank();
  /** MIDI clock in: when ticks arrive, they set the manual beat clock (not in live mode, which has none). */
  readonly clock = new MidiClock();
  /** ` was pressed: the next 1-9 saves a cue there (any other key disarms it). */
  private cueArmed = false;
  private cueNote = '';
  private cueNoteUntil = 0;

  constructor(
    private readonly renderer: Renderer,
    /** Number of built-in scenes; scenes after them are custom shaders. */
    private readonly builtins: number,
  ) {
    this.deck = new Deck((m) => this.count(m));
    this.performer.tempo.hint = () => this.audioBpm;
  }

  get enabled() {
    return this.enabledFlag;
  }

  setEnabled(on: boolean, autoStrobe: boolean) {
    const was = this.enabledFlag;
    this.enabledFlag = on;
    const strobe = this.renderer.strobe;
    // Manual runs on performance time, auto on AudioContext time: no burst or history may cross over.
    if (was !== on) strobe.reset();
    if (on) {
      strobe.enabled = true;
      strobe.onDrop = false;
      this.apply();
    } else {
      this.performer.cancel(performance.now() / 1000);
      strobe.untrigger();
      strobe.onDrop = true;
      strobe.enabled = autoStrobe;
      this.renderer.variationOverride = null;
      cameraSource.stop();
      // Leaving manual: hand scenes back to the director, off the camera (auto never picks it). Not at
      // startup in auto, where a ?scene= lock must survive.
      if (was) {
        if (this.sceneName() === 'camera' || this.renderer.director.sceneIndex === this.indexOf('camera')) {
          this.renderer.setScene(this.indexOf('shapes'));
        }
        this.renderer.autoScene();
      }
    }
  }

  /** Per frame, before rendering: clock + section into musicState. */
  update(state: MusicState, t: number, audioRunning: boolean) {
    this.performer.synthLevels = !audioRunning;
    this.performer.update(t);
    this.performer.write(state, t);
    // Live, between presses with no build or drop: hold still (the song alone doesn't move the visuals).
    this.renderer.restStill = this.performer.live && state.section === 'calm';
  }

  /** Spin (rpm) by `delta`, on the step grid, through the mix (so a MIDI knob picks up from here). */
  stepSpin(delta: number) {
    const p = this.renderer.params;
    const def = paramDef('spin');
    const v = Math.max(def.min, Math.min(def.max, Math.round((p.targetValue('spin') + delta) / SPIN_STEP) * SPIN_STEP));
    p.setNorm('spin', toNorm(def, v), 'ui');
  }

  /** Custom shaders were added or removed. */
  scenesChanged() {
    if (!this.enabledFlag) return;
    this.deck.validate();
    this.apply();
  }

  /** The renderer replaced a broken custom shader: follow it to shapes, so the HUD and the next key agree. */
  sceneFellBack() {
    if (!this.enabledFlag || this.deck.mode !== 'custom') return;
    this.deck.select('shapes');
    this.apply();
  }

  /** Returns whether the key was used. Call only in manual mode, and not for typing in inputs. */
  /** `t`: the event's time on this window's performance clock (main converts pop-out events). */
  keyDown(e: KeyboardEvent, t = e.timeStamp / 1000): boolean {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.code === 'Space') {
      if (!e.repeat) this.performer.spaceDown(t);
      return true;
    }
    // , and . : spin slower / faster (hold to keep turning it; Shift = bigger steps). Through 0 it reverses.
    if (e.code === 'Comma' || e.code === 'Period') {
      this.stepSpin((e.code === 'Comma' ? -1 : 1) * SPIN_STEP * (e.shiftKey ? 5 : 1));
      return true;
    }
    // Cues: ` then a digit saves, Shift+digit recalls (matched by code: Shift+1 reads as "!").
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (e.code === 'Backquote' || (digit && (this.cueArmed || e.shiftKey))) {
      if (e.repeat) return true;
      if (e.code === 'Backquote') this.cueArmed = !this.cueArmed;
      else {
        const slot = Number(digit![1]) - 1;
        if (this.cueArmed) this.saveCue(slot, t);
        else this.recallCue(slot, t);
        this.cueArmed = false;
      }
      return true;
    }
    if (!e.repeat) this.cueArmed = false;
    if (e.repeat) return k in MODE_KEYS || k === 's' || /^[0-9]$/.test(k);
    const mode = MODE_KEYS[k];
    if (mode) {
      if (this.deck.select(mode)) this.apply();
      return true;
    }
    if (/^[1-9]$/.test(k)) {
      if (this.deck.pick(Number(k) - 1)) this.apply();
      return true;
    }
    const tempo = this.performer.tempo;
    switch (e.code) {
      case 'KeyS':
        if (this.performer.live) this.renderer.strobe.flash();
        else this.renderer.strobe.trigger(true);
        return true;
      case 'KeyL':
        this.setLive(!this.performer.live, t);
        return true;
      case 'BracketLeft':
        tempo.nudgePhase(-NUDGE_PHASE * (e.shiftKey ? 5 : 1));
        return true;
      case 'BracketRight':
        tempo.nudgePhase(NUDGE_PHASE * (e.shiftKey ? 5 : 1));
        return true;
      case 'Minus':
        tempo.nudgeBpm(-NUDGE_BPM * (e.shiftKey ? 10 : 1), t);
        return true;
      case 'Equal':
        tempo.nudgeBpm(NUDGE_BPM * (e.shiftKey ? 10 : 1), t);
        return true;
      case 'Digit0':
        tempo.roundBpm = !tempo.roundBpm;
        if (tempo.roundBpm && tempo.grid) tempo.nudgeBpm(Math.round(tempo.grid.bpm) - tempo.grid.bpm, t);
        return true;
      case 'Backspace':
        tempo.clear();
        return true;
    }
    return false;
  }

  keyUp(e: KeyboardEvent, t = e.timeStamp / 1000): boolean {
    if (e.code === 'Space') {
      this.performer.spaceUp(t);
      return true;
    }
    if (e.code === 'KeyS') {
      this.renderer.strobe.untrigger();
      return true;
    }
    return false;
  }

  /** A MIDI clock message (t: seconds on the performance clock). */
  clockIn(kind: ClockMessage, t: number) {
    if (kind === 'start') this.clock.start();
    else if (kind === 'stop') this.clock.stop();
    if (kind !== 'tick') return;
    const g = this.clock.tick(t);
    if (g && this.enabledFlag && !this.performer.live) this.performer.tempo.follow(g.bpm, g.anchor, t);
  }

  /** The beat clock follows a MIDI clock right now (HUD). */
  clockLocked(t: number) {
    return this.enabledFlag && !this.performer.live && this.clock.running(t);
  }

  /** Save the look now showing (mode + variant, palette, every mix parameter) in cue `slot` (0-8). */
  saveCue(slot: number, t = performance.now() / 1000) {
    const mix = Object.fromEntries(PARAM_IDS.map((id) => [id, this.renderer.params.norm(id)]));
    this.cues.save(slot, { mode: this.deck.mode, variant: this.deck.variant, palette: this.renderer.director.paletteIndex, mix });
    this.note(`CUE ${slot + 1} SAVED`, t);
  }

  /** Recall cue `slot`: its look (if it still exists: a custom shader may be gone), palette and mix. */
  recallCue(slot: number, t = performance.now() / 1000) {
    const c = this.cues.get(slot);
    if (!c) return this.note(`CUE ${slot + 1} EMPTY`, t);
    if (this.deck.set(c.mode, c.variant)) this.apply();
    if (c.palette < PALETTES.length) this.renderer.director.paletteIndex = c.palette;
    for (const id of PARAM_IDS) {
      const v = c.mix[id];
      if (v !== undefined) this.renderer.params.setNorm(id, v, 'cue');
    }
    this.note(`CUE ${slot + 1}`, t);
  }

  /** HUD text: the armed save, or a short note after a save or recall. */
  cueText(t: number) {
    if (this.cueArmed) return 'SAVE CUE: 1-9';
    return t < this.cueNoteUntil ? this.cueNote : '';
  }

  private note(text: string, t: number) {
    this.cueNote = text;
    this.cueNoteUntil = t + CUE_NOTE_SECONDS;
  }

  /** Esc: release holds (a held build ends without a drop), end a held strobe, disarm a cue save. */
  panic() {
    this.releaseAll();
    this.cueArmed = false;
  }

  /** Live mode (keyed purely off the VJ's presses) vs the beat clock. */
  setLive(on: boolean, t = performance.now() / 1000) {
    this.performer.setLive(on, t);
    this.renderer.strobe.reset();
  }

  /** Window blur / hidden tab: keyups may never arrive, so release everything held. */
  releaseAll() {
    this.releaseHeld({ space: true, strobe: true });
  }

  /**
   * Release only what lost its keyup: a held Space cancels its build (no drop), a held S ends the burst.
   * A MIDI pad still holding the same key keeps it (Web MIDI keeps arriving without focus).
   */
  releaseHeld(which: { space: boolean; strobe: boolean }) {
    if (which.space) this.performer.cancel(performance.now() / 1000);
    if (which.strobe) this.renderer.strobe.untrigger();
  }

  /** "SHAPES 3" etc., for the HUD. */
  get label() {
    const d = this.deck;
    if (d.mode === 'custom') return `CUSTOM ${d.variant + 1} · ${this.renderer.scenes[this.builtins + d.variant]?.name ?? ''}`;
    if (d.mode === 'camera') return `CAMERA ${d.variant + 1} · ${CAMERA_FILTERS[d.variant]?.name ?? ''}`;
    return `${d.mode.toUpperCase()} ${d.variant + 1}`;
  }

  /** Camera state for the HUD ('' when the camera isn't involved). */
  get cameraLabel() {
    const s = cameraSource.status;
    if (s === 'off') return '';
    return s === 'on' ? 'CAM ON' : s === 'starting' ? 'CAM…' : s === 'denied' ? 'CAM BLOCKED' : 'CAM ERROR';
  }

  private apply() {
    const d = this.deck;
    if (d.mode === 'custom') {
      this.renderer.setScene(this.builtins + d.variant);
      this.renderer.variationOverride = null;
    } else {
      this.renderer.setScene(this.indexOf(MODE_SCENE[d.mode]));
      this.renderer.variationOverride = d.variant;
    }
    if (d.mode === 'camera') void cameraSource.start();
  }

  private count(mode: Mode) {
    if (mode === 'custom') return Math.max(0, this.renderer.scenes.length - this.builtins);
    const i = this.indexOf(MODE_SCENE[mode]);
    return i < 0 ? 0 : (this.renderer.scenes[i].variants ?? 1);
  }

  private indexOf(name: string) {
    return this.renderer.scenes.findIndex((s, i) => i < this.builtins && s.name === name);
  }

  private sceneName() {
    return this.renderer.sceneName;
  }
}
