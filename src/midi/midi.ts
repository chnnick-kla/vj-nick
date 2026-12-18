import type { ParamId } from '../params.ts';
import { type KeyAction, MidiMap, type ParamAction } from './map.ts';

const STORAGE_KEY = 'drop.midi.bindings';

export type ClockMessage = 'tick' | 'start' | 'continue' | 'stop';
const CLOCK: Readonly<Record<number, ClockMessage>> = { 0xf8: 'tick', 0xfa: 'start', 0xfb: 'continue', 0xfc: 'stop' };

export type MidiStatus = 'off' | 'starting' | 'on' | 'unsupported' | 'denied';

/**
 * Web MIDI input (Chrome, Edge, Firefox): every connected input feeds one MidiMap. Bound controls come out
 * as key actions with the MIDI event's own timestamp (same clock as performance.now), so a pad is as
 * tight as a key. Unplugging a device releases whatever it was holding (no stuck build).
 */
export class MidiInput {
  status: MidiStatus = 'off';
  error = '';
  devices: string[] = [];
  readonly map = new MidiMap();
  /** A bound control was pressed or released. */
  onAction: (a: KeyAction, timeStamp: number) => void = () => {};
  /** A fader / knob bound to a parameter moved it (already picked up / stepped). */
  onParam: (a: ParamAction) => void = () => {};
  /** MIDI clock in (0xF8 tick, 0xFA start, 0xFB continue, 0xFC stop), with the event's timestamp (ms). */
  onClock: (kind: ClockMessage, timeStamp: number) => void = () => {};
  /** Status, devices, learn state or bindings changed (redraw the panel / HUD). */
  onChange: () => void = () => {};
  private access: MIDIAccess | null = null;

  constructor() {
    try {
      this.map.load(localStorage.getItem(STORAGE_KEY));
    } catch {
      // storage blocked: bindings last for this session only
    }
    this.map.onChange = () => {
      try {
        localStorage.setItem(STORAGE_KEY, this.map.toJSON());
      } catch {
        // ignore
      }
      this.onChange();
    };
  }

  /** Start listening if MIDI permission was already granted (no prompt). */
  async resume() {
    try {
      const p = await navigator.permissions?.query({ name: 'midi' as PermissionName });
      if (p?.state === 'granted') await this.start();
    } catch {
      // the permissions API doesn't know "midi" here: wait for the user to ask
    }
  }

  /** Ask for MIDI access (may prompt) and listen to every input. */
  async start() {
    if (this.status === 'on' || this.status === 'starting') return;
    if (!('requestMIDIAccess' in navigator)) {
      this.status = 'unsupported';
      this.onChange();
      return;
    }
    this.status = 'starting';
    this.onChange();
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.status = 'on';
      this.access.onstatechange = (e) => {
        const port = (e as MIDIConnectionEvent).port;
        if (port?.type === 'input' && port.state === 'disconnected') this.release(performance.now());
        this.attach();
      };
      this.attach();
    } catch (e) {
      this.status = 'denied';
      this.error = (e as Error).message;
    }
    this.onChange();
  }

  startLearn() {
    void this.start();
    this.map.startLearn();
    this.onChange();
  }

  /** Learn a fader / knob for a parameter: the next CC that moves is bound to it. */
  learnParam(id: ParamId) {
    void this.start();
    this.map.learnParam(id);
    this.onChange();
  }

  cancelLearn() {
    this.map.cancelLearn();
    this.onChange();
  }

  /** A device went away: keyups for every held control. */
  release(timeStamp = performance.now()) {
    for (const a of this.map.releaseAll()) this.onAction(a, timeStamp);
  }

  private attach() {
    if (!this.access) return;
    const names: string[] = [];
    this.access.inputs.forEach((input) => {
      if (input.state !== 'connected') return;
      names.push(input.name || 'MIDI input');
      input.onmidimessage = (e) => this.message(e);
    });
    this.devices = names;
    this.onChange();
  }

  private message(e: MIDIMessageEvent) {
    if (!e.data) return;
    const clock = CLOCK[e.data[0]];
    if (clock) return this.onClock(clock, e.timeStamp);
    const learning = this.map.learn === 'control';
    const action = this.map.handle(e.data);
    if (learning && this.map.learn === 'off') this.onChange(); // just bound
    if (action?.type === 'param') this.onParam(action);
    else if (action) this.onAction(action, e.timeStamp);
  }
}
