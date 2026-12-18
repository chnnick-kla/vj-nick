import { describe, expect, it } from 'vitest';
import { type KeyAction, type KeyBinding, keyLabel, MidiMap, parseMessage, relDelta } from '../../src/midi/map.ts';

const noteOn = (n: number, v = 100, ch = 1) => [0x90 | (ch - 1), n, v];
const noteOff = (n: number, ch = 1) => [0x80 | (ch - 1), n, 0];
const cc = (n: number, v: number, ch = 1) => [0xb0 | (ch - 1), n, v];
const SPACE = { code: 'Space', key: ' ' };

function learned(control: number[], key: KeyBinding = SPACE) {
  const m = new MidiMap();
  m.startLearn();
  m.learnKeyPressed(key);
  m.handle(control);
  return m;
}

describe('parseMessage', () => {
  it('reads note on/off (velocity 0 = off), CC, channels; ignores clock and short messages', () => {
    expect(parseMessage(noteOn(36, 100, 10))).toEqual({ kind: 'note', channel: 10, number: 36, value: 100, on: true });
    expect(parseMessage(noteOn(36, 0))!.on).toBe(false);
    expect(parseMessage(noteOff(36))!.on).toBe(false);
    expect(parseMessage(cc(7, 64))!.on).toBe(true);
    expect(parseMessage(cc(7, 63))!.on).toBe(false);
    expect(parseMessage([0xf8])).toBeNull();
    expect(parseMessage([0xe0, 0, 64])).toBeNull(); // pitch bend
  });
});

describe('Shift through bindings (stage bug 3)', () => {
  it('a pad learned as Shift+Tab plays Shift+Tab; plain keys carry no shift', () => {
    const m = learned(noteOn(40), { code: 'Tab', key: 'Tab', shift: true });
    m.handle(noteOff(40));
    expect(m.handle(noteOn(40))).toEqual({ code: 'Tab', key: 'Tab', shift: true, type: 'keydown' });
    expect(m.handle(noteOff(40))).toEqual({ code: 'Tab', key: 'Tab', shift: true, type: 'keyup' });
    const p = learned(noteOn(41), { code: 'KeyB', key: 'b', shift: false });
    p.handle(noteOff(41));
    expect(p.handle(noteOn(41))).toEqual({ code: 'KeyB', key: 'b', type: 'keydown' });
  });

  it('shift survives save and load, and reads as Shift+key in the list', () => {
    const m = learned(noteOn(42), { code: 'Digit1', key: '!', shift: true });
    const n = new MidiMap();
    n.load(m.toJSON());
    expect(n.list()[0].key).toEqual({ code: 'Digit1', key: '!', shift: true });
    expect(keyLabel(n.list()[0].key!)).toBe('Shift+1');
    expect(keyLabel({ code: 'Tab', key: 'Tab', shift: true })).toBe('Shift+Tab');
    expect(keyLabel({ code: 'KeyB', key: 'b' })).toBe('B');
  });
});

describe('MidiMap learn and play', () => {
  it('learn: key, then pad; the learning press itself does nothing', () => {
    const m = new MidiMap();
    m.startLearn();
    expect(m.learn).toBe('key');
    expect(m.learnKeyPressed(SPACE)).toBe(true);
    expect(m.learn).toBe('control');
    expect(m.handle(noteOff(36))).toBeNull(); // releases don't bind
    expect(m.handle(noteOn(36))).toBeNull();
    expect(m.learn).toBe('off');
    expect(m.size).toBe(1);
    expect(m.handle(noteOff(36))).toBeNull(); // the learning press's release
    expect(m.handle(noteOn(36))).toEqual({ ...SPACE, type: 'keydown' });
    expect(m.handle(noteOff(36))).toEqual({ ...SPACE, type: 'keyup' });
  });

  it('a pad held then released is a hold (one keydown, one keyup), even with doubled note ons', () => {
    const m = learned(noteOn(36));
    m.handle(noteOff(36));
    expect(m.handle(noteOn(36))!.type).toBe('keydown');
    expect(m.handle(noteOn(36, 90))).toBeNull();
    expect(m.handle(noteOn(36, 0))!.type).toBe('keyup');
  });

  it('a CC button or knob fires on crossing the threshold only', () => {
    const m = learned(cc(20, 127), { code: 'KeyS', key: 's' });
    m.handle(cc(20, 0));
    const seen = [10, 50, 70, 90, 127, 80, 40, 0].map((v) => m.handle(cc(20, v))?.type ?? null);
    expect(seen).toEqual([null, null, 'keydown', null, null, null, 'keyup', null]);
  });

  it('channel matters; unbound controls do nothing; learn needs a key first', () => {
    const m = learned(noteOn(36, 100, 10));
    m.handle(noteOff(36, 10));
    expect(m.handle(noteOn(36, 100, 1))).toBeNull();
    const n = new MidiMap();
    expect(n.learnKeyPressed(SPACE)).toBe(false);
    n.startLearn();
    expect(n.handle(noteOn(40))).toBeNull();
    expect(n.size).toBe(0);
  });

  it('rebinding a control replaces its key; several controls may share a key', () => {
    const m = learned(noteOn(36));
    m.handle(noteOff(36));
    m.startLearn();
    m.learnKeyPressed({ code: 'KeyW', key: 'w' });
    m.handle(noteOn(36));
    m.handle(noteOff(36));
    expect((m.handle(noteOn(36)) as KeyAction).code).toBe('KeyW');
    m.startLearn();
    m.learnKeyPressed({ code: 'KeyW', key: 'w' });
    m.handle(noteOn(37));
    expect(m.size).toBe(2);
  });

  it('releaseAll gives the keyups of held controls (no stuck build when the device or focus goes)', () => {
    const m = learned(noteOn(36));
    m.handle(noteOff(36));
    m.handle(noteOn(36));
    expect(m.releaseAll()).toEqual([{ ...SPACE, type: 'keyup' }]);
    expect(m.handle(noteOff(36))).toBeNull(); // already released
  });

  it('saves and loads; bad data is ignored; remove and clear', () => {
    const m = learned(noteOn(36, 100, 10));
    let changes = 0;
    const n = new MidiMap();
    n.onChange = () => changes++;
    n.load(m.toJSON());
    expect(n.size).toBe(1);
    n.load('not json');
    n.load(JSON.stringify([{ control: { kind: 'sysex', channel: 1, number: 1 }, key: SPACE }]));
    expect(n.size).toBe(1);
    n.remove(n.list()[0].id);
    expect(n.size).toBe(0);
    expect(changes).toBe(1);
  });

  it('while waiting for the pad, another key press changes the key to bind', () => {
    const m = new MidiMap();
    m.startLearn();
    m.learnKeyPressed(SPACE);
    m.learnKeyPressed({ code: 'KeyE', key: 'e' });
    m.handle(noteOn(40));
    m.handle(noteOff(40));
    expect((m.handle(noteOn(40)) as KeyAction).code).toBe('KeyE');
  });
});

describe('MidiMap faders and knobs (parameters)', () => {
  /** A map with a CC learned for hue, reading positions from `vals`. */
  function withParam(ccNum = 21, first = 0, hue = 0) {
    const vals: Record<string, number> = { hue, master: 1 };
    const m = new MidiMap();
    m.paramValue = (id) => vals[id] ?? 0;
    m.learnParam('hue');
    expect(m.learn).toBe('control');
    expect(m.handle(noteOn(36))).toBeNull(); // notes don't bind to a parameter
    expect(m.learn).toBe('control');
    expect(m.handle(cc(ccNum, first))).toBeNull(); // the learning move binds, and doesn't apply
    expect(m.learn).toBe('off');
    const move = (v: number) => {
      const a = m.handle(cc(ccNum, v));
      if (a?.type === 'param') vals[a.param] = a.norm;
      return a?.type === 'param' ? +a.norm.toFixed(4) : null;
    };
    return { m, vals, move };
  }

  it('an absolute knob at the value applies at once, in full 0-127 resolution', () => {
    const { m, move } = withParam(21, 0);
    expect(m.waitingPickup('cc:1:21')).toBe(true); // not yet picked up: nothing has moved it
    expect(move(1)).toBeCloseTo(1 / 127, 4); // within pickup distance of 0
    expect(move(64)).toBeCloseTo(64 / 127, 4);
    expect(move(127)).toBe(1);
  });

  it('pickup: a knob away from the value does nothing until it reaches (or crosses) it', () => {
    const { m, vals, move } = withParam(21, 0);
    vals.hue = 0.5; // e.g. set by the mouse
    expect(move(10)).toBeNull();
    expect(move(40)).toBeNull();
    expect(m.waitingPickup('cc:1:21')).toBe(true);
    expect(move(70)).toBeCloseTo(70 / 127, 4); // crossed 0.5 between 40 and 70
    expect(m.waitingPickup('cc:1:21')).toBe(false);
    vals.hue = 0.1; // moved by something else again
    expect(m.waitingPickup('cc:1:21')).toBe(true);
    expect(move(80)).toBeNull();
    expect(move(13)).toBeCloseTo(13 / 127, 4); // crossed 0.1 coming down
  });

  it('an endless encoder (two\'s complement) is detected from repeated values and steps the parameter', () => {
    const { m, vals, move } = withParam(30, 1, 0.5);
    move(1);
    move(1); // three 1s in a row: an absolute control never repeats a value
    expect(m.list()[0].param && (m.list()[0] as { mode: string }).mode).toBe('rel2c');
    expect(vals.hue).toBeCloseTo(0.5 + 3 / 64, 6); // the run (learning move included), as steps
    const before = vals.hue;
    move(1);
    expect(vals.hue).toBeCloseTo(before + 1 / 64, 6);
    move(127); // -1
    move(126); // -2
    expect(vals.hue).toBeCloseTo(before - 2 / 64, 6);
    vals.hue = 0.999;
    move(5);
    expect(vals.hue).toBe(1); // clamped
  });

  it('a binary-offset encoder (65 up / 63 down) is detected too; a hand-set mode is kept', () => {
    const { m, vals, move } = withParam(31, 65, 0.5);
    move(65);
    move(65);
    const id = 'cc:1:31';
    expect((m.list()[0] as { mode: string }).mode).toBe('rel64');
    // The first 65s were read as positions (a small jump); detection undoes that and replays the run as steps.
    expect(vals.hue).toBeCloseTo(0.5 + 3 / 64, 6);
    move(63);
    expect(vals.hue).toBeCloseTo(0.5 + 2 / 64, 6);
    m.setMode(id, 'abs');
    for (let i = 0; i < 5; i++) move(1);
    expect((m.list()[0] as { mode: string }).mode).toBe('abs'); // no auto switch after a manual choice
  });

  it('relDelta reads both encodings', () => {
    expect(relDelta('rel2c', 1)).toBe(1);
    expect(relDelta('rel2c', 127)).toBe(-1);
    expect(relDelta('rel2c', 0)).toBe(0);
    expect(relDelta('rel64', 66)).toBe(2);
    expect(relDelta('rel64', 62)).toBe(-2);
    expect(relDelta('abs', 99)).toBe(0);
  });

  it('a CC can be either a key or a parameter (rebinding replaces); param bindings save and load', () => {
    const { m } = withParam(21, 0);
    m.startLearn();
    m.learnKeyPressed(SPACE);
    m.handle(cc(21, 127)); // now the CC is a Space button
    expect(m.size).toBe(1);
    expect(m.list()[0].key).toEqual(SPACE);
    m.learnParam('trails');
    m.handle(cc(22, 0));
    m.setMode('cc:1:22', 'rel64');
    const n = new MidiMap();
    n.load(m.toJSON());
    expect(n.list().map((b) => (b.param ? `${b.id}=${b.param}/${b.mode}/${b.auto}` : `${b.id}=${b.key.code}`)))
      .toEqual(['cc:1:21=Space', 'cc:1:22=trails/rel64/false']);
    n.load(JSON.stringify([{ control: { kind: 'cc', channel: 1, number: 5 }, param: 'nope' }, { control: { kind: 'note', channel: 1, number: 5 }, param: 'hue' }]));
    expect(n.size).toBe(2); // unknown parameter and note->parameter are ignored
    expect(n.bindingsFor('trails').length).toBe(1);
  });

  it('parameter controls never fire keys and releaseAll ignores them', () => {
    const { m } = withParam(21, 0);
    expect(m.handle(cc(21, 127))?.type ?? 'param').toBe('param');
    expect(m.releaseAll()).toEqual([]);
  });
});

describe('MidiMap parameter learn, review fixes', () => {
  it('keys keep playing while a fader is being learned (they do not turn it into key learn)', () => {
    const m = new MidiMap();
    m.learnParam('hue');
    expect(m.learnKeyPressed(SPACE)).toBe(false);
    expect(m.pendingParam).toBe('hue');
    m.handle(cc(21, 90));
    expect(m.list()[0].param).toBe('hue');
  });

  it('a held pad released during a fader learn still sends its keyup; notes still play', () => {
    const m = learned(noteOn(36));
    m.handle(noteOff(36));
    expect(m.handle(noteOn(36))!.type).toBe('keydown'); // holding a build
    m.learnParam('trails');
    expect(m.handle(noteOff(36))).toEqual({ ...SPACE, type: 'keyup' });
    expect(m.learn).toBe('control'); // still waiting for a CC
  });

  it('turning a held CC button into a fader releases its key', () => {
    const m = learned(cc(20, 127));
    m.handle(cc(20, 0));
    expect(m.handle(cc(20, 127))!.type).toBe('keydown');
    m.learnParam('zoom');
    expect(m.handle(cc(20, 127))).toEqual({ ...SPACE, type: 'keyup' });
    expect(m.list()[0].param).toBe('zoom');
  });

  function bound(first: number, hue = 0) {
    const vals: Record<string, number> = { hue };
    const m = new MidiMap();
    m.paramValue = (id) => vals[id] ?? 0;
    m.learnParam('hue');
    m.handle(cc(9, first));
    const move = (v: number) => {
      const a = m.handle(cc(9, v));
      if (a?.type === 'param') vals.hue = a.norm;
    };
    return { m, vals, move, mode: () => (m.list()[0] as { mode: string }).mode };
  }

  it('an absolute knob that repeats 127 at the top stays absolute (it was seen mid-range)', () => {
    const { vals, move, mode } = bound(0);
    for (const v of [1, 20, 60, 100, 127, 127, 127, 127]) move(v);
    expect(mode()).toBe('abs');
    expect(vals.hue).toBe(1);
  });

  it('an accelerating binary-offset encoder (65 / 66 / 65) is detected without repeats', () => {
    const { vals, move, mode } = bound(65, 0.2);
    move(66);
    move(65);
    expect(mode()).toBe('rel64');
    expect(vals.hue).toBeCloseTo(0.2 + 4 / 64, 6); // +1 +2 +1
  });

  it('a slow absolute sweep across the middle (63, 65, 67) is not mistaken for an encoder', () => {
    const { move, mode } = bound(63, 0.5);
    move(65);
    move(67);
    expect(mode()).toBe('abs');
  });
});
