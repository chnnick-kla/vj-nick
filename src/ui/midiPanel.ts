import { CC_MODE_LABEL, controlLabel, keyLabel } from '../midi/map.ts';
import { paramDef } from '../params.ts';
import type { MidiInput } from '../midi/midi.ts';

/** The MIDI panel: status, connected devices, the bindings (removable), Learn and Clear. */
export class MidiPanel {
  readonly el = document.createElement('section');
  private readonly status = document.createElement('div');
  private readonly list = document.createElement('ul');
  private readonly learnBtn = document.createElement('button');

  constructor(private readonly midi: MidiInput) {
    this.el.id = 'midi';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'MIDI mapping');
    const title = document.createElement('h2');
    title.textContent = 'MIDI';
    const help = document.createElement('p');
    help.className = 'help';
    help.textContent = 'Learn: press the keyboard key you want, then hit a pad, button or knob. The control then acts as that key (hold a pad on Space to build, let go to drop). For faders and knobs as continuous controls, use the Mix panel (X).';
    this.learnBtn.textContent = 'Learn (K)';
    this.learnBtn.onclick = () => (this.midi.map.learn === 'off' ? this.midi.startLearn() : this.midi.cancelLearn());
    const clear = document.createElement('button');
    clear.textContent = 'Clear all';
    clear.onclick = () => this.midi.map.clear();
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => this.toggle(false);
    const row = document.createElement('div');
    row.className = 'row';
    row.append(this.learnBtn, clear, close);
    this.el.append(title, this.status, help, row, this.list);
  }

  toggle(show = this.el.hidden) {
    this.el.hidden = !show;
    if (show) void this.midi.start();
    this.render();
  }

  /** What learn is waiting for, for the HUD ('' when not learning). */
  get learnText() {
    const m = this.midi.map;
    if (m.learn === 'key') return 'MIDI LEARN: press a key';
    if (m.learn === 'control' && m.pendingParam) return `MIDI LEARN: move a fader or knob for ${paramDef(m.pendingParam).label}`;
    if (m.learn === 'control') return `MIDI LEARN: hit a pad for ${keyLabel(m.pendingKey!)}`;
    return '';
  }

  render() {
    const m = this.midi;
    const s = m.status;
    this.status.textContent =
      s === 'on' ? (m.devices.length ? `Connected: ${m.devices.join(', ')}` : 'No MIDI devices connected (plug one in)') :
      s === 'unsupported' ? 'This browser has no Web MIDI (use Chrome or Edge)' :
      s === 'denied' ? 'MIDI access was blocked' : s === 'starting' ? 'Asking for MIDI access…' : 'MIDI off';
    this.learnBtn.textContent = m.map.learn === 'off' ? 'Learn (K)' : 'Cancel learn (Esc)';
    this.learnBtn.setAttribute('aria-pressed', String(m.map.learn !== 'off'));
    const items = m.map.list().map((b) => {
      const { id, control } = b;
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = b.param
        ? `${controlLabel(control)} → ${paramDef(b.param).label} (${CC_MODE_LABEL[b.mode]})`
        : `${controlLabel(control)} → ${keyLabel(b.key)}`;
      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Remove';
      del.onclick = () => m.map.remove(id);
      li.append(label, del);
      return li;
    });
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No mappings yet';
      items.push(li);
    }
    this.list.replaceChildren(...items);
  }
}
