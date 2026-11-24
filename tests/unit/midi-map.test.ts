import { describe, expect, it } from 'vitest';
import { MidiMap, parseMessage } from '../../src/midi/map.ts';

const noteOn = (n: number, v = 100, ch = 1) => [0x90 | (ch - 1), n, v];
const noteOff = (n: number, ch = 1) => [0x80 | (ch - 1), n, 0];
const cc = (n: number, v: number, ch = 1) => [0xb0 | (ch - 1), n, v];
const SPACE = { code: 'Space', key: ' ' };

function learned(control: number[], key = SPACE) {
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
    expect(m.handle(noteOn(36))!.code).toBe('KeyW');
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
    expect(m.handle(noteOn(40))!.code).toBe('KeyE');
  });
});
