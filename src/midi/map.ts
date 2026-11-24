/**
 * MIDI controller mapping (PLAN.md Phase 7): MIDI learn binds a pad / button / knob to a keyboard key, and
 * from then on that control *is* the key (note on = keydown, note off = keyup). Every keyboard behaviour
 * comes along for free: hold = build, release = drop, live hits, strobe, Q/W/E + 1-9. Pure: no Web MIDI.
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

/** The key a control stands for (KeyboardEvent.code and .key). */
export interface KeyBinding {
  code: string;
  key: string;
}

export interface KeyAction extends KeyBinding {
  type: 'keydown' | 'keyup';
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
export function keyLabel(b: KeyBinding) {
  if (b.code === 'Space') return 'Space';
  if (b.code === 'Tab' || b.code === 'Backspace') return b.code;
  return b.key.length === 1 ? b.key.toUpperCase() : b.key;
}

export type LearnState = 'off' | 'key' | 'control';

export class MidiMap {
  private readonly bindings = new Map<string, { control: MidiControl; key: KeyBinding }>();
  /** Controls currently held (so a CC sweep or a repeated note on emits one keydown, one keyup). */
  private readonly down = new Set<string>();
  learn: LearnState = 'off';
  private learnKey: KeyBinding | null = null;
  /** Called after a binding is added or removed (save it). */
  onChange: () => void = () => {};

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
  }

  cancelLearn() {
    this.learn = 'off';
    this.learnKey = null;
  }

  /** Step 2: the key to bind (pressing another while waiting for the pad changes it). Returns true if learn consumed it. */
  learnKeyPressed(key: KeyBinding): boolean {
    if (this.learn === 'off') return false;
    this.learnKey = { code: key.code, key: key.key };
    this.learn = 'control';
    return true;
  }

  get pendingKey() {
    return this.learnKey;
  }

  bind(control: MidiControl, key: KeyBinding) {
    this.bindings.set(controlId(control), { control: { ...control }, key: { ...key } });
    this.onChange();
  }

  remove(id: string) {
    if (this.bindings.delete(id)) this.onChange();
    this.down.delete(id);
  }

  clear() {
    this.bindings.clear();
    this.down.clear();
    this.onChange();
  }

  /**
   * A MIDI message. While learning a control, the first press binds it (and is not acted on). Otherwise a
   * bound control's press/release becomes a keydown/keyup of its key (only on the change, so a knob held
   * past the threshold or a doubled note on doesn't repeat).
   */
  handle(data: ArrayLike<number>): KeyAction | null {
    const m = parseMessage(data);
    if (!m) return null;
    const id = controlId(m);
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
    if (m.on === this.down.has(id)) return null;
    if (m.on) this.down.add(id);
    else this.down.delete(id);
    return { ...b.key, type: m.on ? 'keydown' : 'keyup' };
  }

  /** Release every held control (window blur, device unplugged): their keyups. */
  releaseAll(): KeyAction[] {
    const out: KeyAction[] = [];
    for (const id of this.down) {
      const b = this.bindings.get(id);
      if (b && !this.swallow.has(id)) out.push({ ...b.key, type: 'keyup' });
    }
    this.down.clear();
    this.swallow.clear();
    return out;
  }

  /** The learning press, until its release. */
  private readonly swallow = new Set<string>();

  toJSON(): string {
    return JSON.stringify(this.list().map(({ control, key }) => ({ control, key })));
  }

  /** Load saved bindings (bad data is ignored). */
  load(json: string | null) {
    if (!json) return;
    try {
      const arr = JSON.parse(json) as { control: MidiControl; key: KeyBinding }[];
      for (const { control, key } of arr) {
        if ((control.kind === 'note' || control.kind === 'cc') && control.channel >= 1 && control.channel <= 16 &&
          control.number >= 0 && control.number <= 127 && typeof key.code === 'string' && typeof key.key === 'string') {
          this.bindings.set(controlId(control), { control, key });
        }
      }
    } catch {
      // ignore
    }
  }
}
