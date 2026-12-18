import { isParamId, type ParamId } from '../params.ts';

/**
 * MIDI controller mapping (PLAN.md Phase 7): MIDI learn binds a pad / button / knob to a keyboard key, and
 * from then on that control *is* the key (note on = keydown, note off = keyup). Every keyboard behaviour
 * comes along for free: hold = build, release = drop, live hits, strobe, Q/W/E + 1-9. Pure: no Web MIDI.
 *
 * Phase 8: a fader or knob (CC) can instead be bound to a mix parameter (params.ts), as a continuous value:
 * absolute controls with pickup (soft takeover), endless encoders as relative steps (detected on their own).
 */
export type ControlKind = 'note' | 'cc';

export interface MidiControl {
  kind: ControlKind;
  /** 1-16. */
  channel: number;
  /** Note number or controller number. */
  number: number;
}

export interface ParsedMessage extends MidiControl {
  /** Pressed (note on with velocity > 0, CC >= 64) or released. */
  on: boolean;
  /** 0-127 (velocity or CC value). */
  value: number;
}

/** The key a control stands for (KeyboardEvent.code and .key), and whether Shift was held (Shift+Tab, Shift+1). */
export interface KeyBinding {
  code: string;
  key: string;
  shift?: boolean;
}

/** A copy that keeps `shift` only when it is set (so old bindings and their JSON stay as they were). */
function keyOf(k: KeyBinding): KeyBinding {
  return k.shift ? { code: k.code, key: k.key, shift: true } : { code: k.code, key: k.key };
}

export interface KeyAction extends KeyBinding {
  type: 'keydown' | 'keyup';
}

/** How a CC bound to a parameter reads: a position, or steps from an endless encoder. */
export type CcMode = 'abs' | 'rel2c' | 'rel64';

export const CC_MODES: readonly CcMode[] = ['abs', 'rel2c', 'rel64'];

export const CC_MODE_LABEL: Record<CcMode, string> = {
  abs: 'absolute',
  rel2c: 'relative (1 / 127)',
  rel64: 'relative (65 / 63)',
};

export interface ParamBinding {
  param: ParamId;
  mode: CcMode;
  /** The mode may still switch to relative when the control turns out to be an encoder. */
  auto: boolean;
}

/** A parameter's new position (0..1). `id` is the binding (control) that set it. */
export interface ParamAction {
  type: 'param';
  param: ParamId;
  norm: number;
  id: string;
}

type Binding = { control: MidiControl; key: KeyBinding; param?: undefined } | ({ control: MidiControl; key?: undefined } & ParamBinding);

/** Normalized change per encoder step (about 2 turns end to end on a 24-detent encoder). */
export const ENCODER_STEP = 1 / 64;
/** Absolute: the control picks the parameter up within this distance of its value. */
const PICKUP = 1.5 / 127;
/** Repeats of one value that mark a relative encoder (an absolute control only sends on change). */
const REL_REPEATS = 3;

/** Steps from a relative CC value (0 = none). */
export function relDelta(mode: CcMode, v: number) {
  if (mode === 'rel2c') return v === 0 || v === 64 ? 0 : v < 64 ? v : v - 128;
  if (mode === 'rel64') return v - 64;
  return 0;
}

/** The relative encoding a value belongs to, or null (a value only an absolute control sends). */
function relativeFor(v: number): CcMode | null {
  if ((v >= 1 && v <= 8) || (v >= 120 && v <= 127)) return 'rel2c';
  if ((v >= 56 && v <= 63) || (v >= 65 && v <= 72)) return 'rel64';
  return null;
}

/**
 * The encoding the last REL_REPEATS values reveal, or null. An absolute control sends each position once and
 * moves monotonically between messages; an encoder repeats its step value (or, accelerating, jumps around a
 * few step values). All values must belong to the same relative set.
 */
function detectRelative(recent: readonly number[]): CcMode | null {
  if (recent.length < REL_REPEATS) return null;
  const mode = relativeFor(recent[0]);
  if (!mode || recent.some((v) => relativeFor(v) !== mode)) return null;
  const same = recent.every((v) => v === recent[0]);
  let up = true, down = true;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i] <= recent[i - 1]) up = false;
    if (recent[i] >= recent[i - 1]) down = false;
  }
  return same || !(up || down) ? mode : null;
}

/** A CC counts as pressed at or above this value (buttons send 127/0; knobs cross it once each way). */
export const CC_ON = 64;

/** Note on/off and control change; everything else (clock, sysex, aftertouch, pitch bend) is null. */
export function parseMessage(data: ArrayLike<number>): ParsedMessage | null {
  if (data.length < 3) return null;
  const status = data[0] & 0xf0;
  const channel = (data[0] & 0x0f) + 1;
  const number = data[1] & 0x7f;
  const value = data[2] & 0x7f;
  if (status === 0x90) return { kind: 'note', channel, number, value, on: value > 0 }; // velocity 0 = off
  if (status === 0x80) return { kind: 'note', channel, number, value, on: false };
  if (status === 0xb0) return { kind: 'cc', channel, number, value, on: value >= CC_ON };
  return null;
}

export function controlId(c: MidiControl) {
  return `${c.kind}:${c.channel}:${c.number}`;
}

/** "Note 36 ch 10", "CC 7 ch 1". */
export function controlLabel(c: MidiControl) {
  return `${c.kind === 'note' ? 'Note' : 'CC'} ${c.number} ch ${c.channel}`;
}

/** What a key code reads as in the mapping list. */
export function keyLabel(b: KeyBinding): string {
  if (b.shift) {
    // Shift+1 types "!": name the key by its code instead.
    const base = /^(?:Key|Digit)(.)$/.exec(b.code)?.[1] ?? keyLabel({ code: b.code, key: b.key });
    return `Shift+${base}`;
  }
  if (b.code === 'Space') return 'Space';
  if (b.code === 'Tab' || b.code === 'Backspace') return b.code;
  return b.key.length === 1 ? b.key.toUpperCase() : b.key;
}

export type LearnState = 'off' | 'key' | 'control';

/** Per parameter binding: pickup and encoder detection. */
interface CcState {
  picked: boolean;
  lastRaw: number | null;
  /** The value this control last set (if the parameter moved since, something else moved it: pick up again). */
  lastSent: number | null;
  /** The last few raw values (encoder detection) and the parameter's value before each. */
  recent: number[];
  before: number[];
  /** Sent a value no encoder sends (9-55, 73-119): certainly absolute, never auto-switch. */
  sawAbsolute: boolean;
}

export class MidiMap {
  private readonly bindings = new Map<string, Binding>();
  private readonly cc = new Map<string, CcState>();
  /** Controls currently held (so a CC sweep or a repeated note on emits one keydown, one keyup). */
  private readonly down = new Set<string>();
  learn: LearnState = 'off';
  private learnKey: KeyBinding | null = null;
  private learnParamId: ParamId | null = null;
  /** Called after a binding is added, changed or removed (save it). */
  onChange: () => void = () => {};
  /** A parameter's current position (0..1), for pickup and relative steps. */
  paramValue: (id: ParamId) => number = () => 0;

  get size() {
    return this.bindings.size;
  }

  list() {
    return [...this.bindings.entries()].map(([id, b]) => ({ id, ...b }));
  }

  /** Step 1 of learn: arm it. The next key pressed is the key to bind (the app doesn't act on it). */
  startLearn() {
    this.learn = 'key';
    this.learnKey = null;
    this.learnParamId = null;
  }

  cancelLearn() {
    this.learn = 'off';
    this.learnKey = null;
    this.learnParamId = null;
  }

  /** Step 2: the key to bind (pressing another while waiting for the pad changes it). Returns true if learn consumed it. */
  learnKeyPressed(key: KeyBinding): boolean {
    if (this.learn === 'off' || this.learnParamId) return false; // learning a fader: keys keep playing
    this.learnKey = keyOf(key);
    this.learnParamId = null;
    this.learn = 'control';
    return true;
  }

  /** Learn a fader or knob for a parameter: the next CC that moves is bound to it (notes are ignored). */
  learnParam(id: ParamId) {
    this.learnParamId = id;
    this.learnKey = null;
    this.learn = 'control';
  }

  get pendingKey() {
    return this.learnKey;
  }

  get pendingParam() {
    return this.learnParamId;
  }

  bind(control: MidiControl, key: KeyBinding) {
    const id = controlId(control);
    this.bindings.set(id, { control: { kind: control.kind, channel: control.channel, number: control.number }, key: keyOf(key) });
    this.cc.delete(id);
    this.onChange();
  }

  /** Bind a CC to a parameter (mode 'abs' with auto detection unless given). */
  /**
   * Bind a CC to a parameter (mode 'abs' with auto detection unless given). If the control was a key and is
   * held right now, returns that key's keyup (so nothing stays stuck).
   */
  bindParam(control: MidiControl, param: ParamId, mode: CcMode = 'abs', auto = true): KeyAction | null {
    const id = controlId(control);
    const old = this.bindings.get(id);
    const up: KeyAction | null = old?.key && this.down.has(id) && !this.swallow.has(id) ? { ...old.key, type: 'keyup' } : null;
    this.bindings.set(id, { control: { kind: control.kind, channel: control.channel, number: control.number }, param, mode, auto });
    this.cc.delete(id);
    this.down.delete(id);
    this.swallow.delete(id);
    this.onChange();
    return up;
  }

  /** Set a parameter binding's mode by hand (stops auto detection). */
  setMode(id: string, mode: CcMode) {
    const b = this.bindings.get(id);
    if (!b?.param) return;
    b.mode = mode;
    b.auto = false;
    this.cc.delete(id);
    this.onChange();
  }

  /** The bindings that drive a parameter. */
  bindingsFor(param: ParamId) {
    return this.list().flatMap((b) => (b.param === param ? [b] : []));
  }

  remove(id: string) {
    this.cc.delete(id);
    this.down.delete(id);
    if (this.bindings.delete(id)) this.onChange();
  }

  clear() {
    this.bindings.clear();
    this.down.clear();
    this.cc.clear();
    this.onChange();
  }

  /**
   * A MIDI message. While learning a control, the first press binds it (and is not acted on). Otherwise a
   * bound control's press/release becomes a keydown/keyup of its key (only on the change, so a knob held
   * past the threshold or a doubled note on doesn't repeat).
   */
  handle(data: ArrayLike<number>): KeyAction | ParamAction | null {
    const m = parseMessage(data);
    if (!m) return null;
    const id = controlId(m);
    // Learning a parameter: the first CC binds. Notes (and their releases) play on as usual meanwhile.
    if (this.learn === 'control' && this.learnParamId && m.kind === 'cc') {
      const param = this.learnParamId;
      const up = this.bindParam(m, param);
      this.learn = 'off';
      this.learnParamId = null;
      const st = this.ccState(id);
      st.lastRaw = m.value; // not applied: the control picks the value up when it reaches it
      st.recent = [m.value];
      st.before = [this.paramValue(param)];
      return up;
    }
    if (this.learn === 'control' && this.learnKey && m.on) {
      this.bind(m, this.learnKey);
      this.learn = 'off';
      this.learnKey = null;
      this.down.add(id); // its release must not fire a keyup for a key that never went down
      this.swallow.add(id);
      return null;
    }
    if (this.swallow.has(id)) {
      if (!m.on) {
        this.swallow.delete(id);
        this.down.delete(id);
      }
      return null;
    }
    const b = this.bindings.get(id);
    if (!b) return null;
    if (b.param) return m.kind === 'cc' ? this.paramMessage(id, b, m.value) : null;
    if (m.on === this.down.has(id)) return null;
    if (m.on) this.down.add(id);
    else this.down.delete(id);
    return { ...b.key, type: m.on ? 'keydown' : 'keyup' };
  }

  /** Key codes a held control is holding down right now (the learning press excluded). */
  heldCodes(): Set<string> {
    const out = new Set<string>();
    for (const id of this.down) {
      const b = this.bindings.get(id);
      if (b?.key && !this.swallow.has(id)) out.add(b.key.code);
    }
    return out;
  }

  /** Release every held control (device unplugged): their keyups. */
  releaseAll(): KeyAction[] {
    const out: KeyAction[] = [];
    for (const id of this.down) {
      const b = this.bindings.get(id);
      if (b?.key && !this.swallow.has(id)) out.push({ ...b.key, type: 'keyup' });
    }
    this.down.clear();
    this.swallow.clear();
    return out;
  }

  /** The learning press, until its release. */
  private readonly swallow = new Set<string>();

  private ccState(id: string) {
    let s = this.cc.get(id);
    if (!s) this.cc.set(id, (s = { picked: false, lastRaw: null, lastSent: null, recent: [], before: [], sawAbsolute: false }));
    return s;
  }

  private paramMessage(id: string, b: ParamBinding, v: number): ParamAction | null {
    const s = this.ccState(id);
    let cur = this.paramValue(b.param);
    if (b.auto && b.mode === 'abs') {
      if (!relativeFor(v) && v !== 0 && v !== 64) s.sawAbsolute = true;
      s.recent.push(v);
      s.before.push(cur);
      if (s.recent.length > REL_REPEATS) {
        s.recent.shift();
        s.before.shift();
      }
      const rel = s.sawAbsolute ? null : detectRelative(s.recent);
      if (rel) {
        // An endless encoder. Undo what the run did as positions and replay it as steps (this message's step
        // is added below).
        b.mode = rel;
        b.auto = false;
        let n = s.before[0];
        for (const r of s.recent.slice(0, -1)) n += relDelta(rel, r) * ENCODER_STEP;
        cur = clamp01(n);
        this.onChange();
      }
    }
    let norm: number;
    if (b.mode === 'abs') {
      const n = v / 127;
      if (s.lastSent !== null && Math.abs(cur - s.lastSent) > 1e-6) s.picked = false; // moved by something else
      if (!s.picked) {
        const crossed = s.lastRaw !== null && (s.lastRaw / 127 - cur) * (n - cur) <= 0;
        s.picked = Math.abs(n - cur) <= PICKUP || crossed;
      }
      s.lastRaw = v;
      if (!s.picked) return null;
      norm = n;
    } else {
      s.lastRaw = v;
      const d = relDelta(b.mode, v);
      if (!d) return null;
      norm = clamp01(cur + d * ENCODER_STEP);
    }
    s.lastSent = norm;
    return { type: 'param', param: b.param, norm, id };
  }

  /** Whether an absolute control is waiting to pick its parameter up (the panel shows it). */
  waitingPickup(id: string) {
    const b = this.bindings.get(id);
    if (!b?.param || b.mode !== 'abs') return false;
    const s = this.cc.get(id);
    if (!s?.picked) return true;
    return s.lastSent !== null && Math.abs(this.paramValue(b.param) - s.lastSent) > 1e-6; // moved by something else
  }

  toJSON(): string {
    return JSON.stringify(this.list().map((b) => (b.param ? { control: b.control, param: b.param, mode: b.mode, auto: b.auto } : { control: b.control, key: b.key })));
  }

  /** Load saved bindings (bad data is ignored). */
  load(json: string | null) {
    if (!json) return;
    try {
      const arr = JSON.parse(json) as { control: MidiControl; key?: KeyBinding; param?: unknown; mode?: unknown; auto?: unknown }[];
      for (const { control, key, param, mode, auto } of arr) {
        if (!control || !(control.kind === 'note' || control.kind === 'cc') || !(control.channel >= 1 && control.channel <= 16) ||
          !(control.number >= 0 && control.number <= 127)) continue;
        const c = { kind: control.kind, channel: control.channel, number: control.number };
        if (key && typeof key.code === 'string' && typeof key.key === 'string') {
          this.bindings.set(controlId(c), { control: c, key: keyOf({ code: key.code, key: key.key, shift: key.shift === true }) });
        } else if (c.kind === 'cc' && isParamId(param)) {
          const m = CC_MODES.includes(mode as CcMode) ? (mode as CcMode) : 'abs';
          this.bindings.set(controlId(c), { control: c, param, mode: m, auto: auto !== false && m === 'abs' });
        }
      }
    } catch {
      // ignore
    }
  }
}

function clamp01(n: number) {
  return Math.min(1, Math.max(0, n));
}
