import { CC_MODE_LABEL, CC_MODES, type CcMode, controlLabel } from '../midi/map.ts';
import type { MidiInput } from '../midi/midi.ts';
import { PARAMS, type ParamId, type Params } from '../params.ts';

/** Slider resolution (a fader is 0-127; finer for the mouse). */
const STEPS = 1000;

interface Row {
  slider: HTMLInputElement;
  value: HTMLSpanElement;
  learn: HTMLButtonElement;
  bindings: HTMLDivElement;
}

/**
 * The Mix panel (X, PLAN.md Phase 8): one slider per mix parameter. Each row's MIDI button learns a fader or
 * knob for it (move the control after clicking), and lists the controls bound to it with their mode
 * (absolute / relative encoder) and whether an absolute control is still waiting to pick the value up.
 * Double-click a slider or its name to reset it.
 */
export class MixPanel {
  readonly el = document.createElement('section');
  private readonly rows = new Map<ParamId, Row>();

  constructor(
    private readonly params: Params,
    private readonly midi: MidiInput,
  ) {
    this.el.id = 'mix';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Mix');
    const title = document.createElement('h2');
    title.textContent = 'MIX';
    const help = document.createElement('p');
    help.className = 'help';
    help.textContent = 'Drag a slider, or click MIDI and move a fader or knob to control it. Double-click to reset.';
    const list = document.createElement('div');
    list.className = 'params';
    for (const d of PARAMS) {
      const name = document.createElement('label');
      name.textContent = d.label;
      name.htmlFor = `mix-${d.id}`;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.id = `mix-${d.id}`;
      slider.min = '0';
      slider.max = String(STEPS);
      slider.step = '1';
      slider.oninput = () => this.params.setNorm(d.id, Number(slider.value) / STEPS, 'ui');
      slider.addEventListener('change', () => slider.blur()); // keys go back to the performer
      const reset = () => this.params.reset(d.id);
      slider.ondblclick = reset;
      name.ondblclick = reset;
      const value = document.createElement('span');
      value.className = 'value';
      const learn = document.createElement('button');
      learn.textContent = 'MIDI';
      learn.title = `Learn a fader or knob for ${d.label}`;
      learn.onclick = () => (this.midi.map.pendingParam === d.id ? this.midi.cancelLearn() : this.midi.learnParam(d.id));
      const bindings = document.createElement('div');
      bindings.className = 'bound';
      list.append(name, slider, value, learn, bindings);
      this.rows.set(d.id, { slider, value, learn, bindings });
    }
    const resetAll = document.createElement('button');
    resetAll.textContent = 'Reset all';
    resetAll.onclick = () => this.params.resetAll();
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => this.toggle(false);
    const row = document.createElement('div');
    row.className = 'row';
    row.append(resetAll, close);
    this.el.append(title, help, list, row);
    this.render();
  }

  toggle(show = this.el.hidden) {
    this.el.hidden = !show;
    if (show) this.render();
  }

  /** One parameter's slider and value text (cheap: called on every change). */
  sync(id: ParamId) {
    const r = this.rows.get(id)!;
    const n = this.params.norm(id);
    // Not while the user drags it (the value came from that very slider).
    if (r.slider.ownerDocument.activeElement !== r.slider || Math.abs(Number(r.slider.value) / STEPS - n) > 1 / STEPS) {
      r.slider.value = String(Math.round(n * STEPS));
    }
    const d = PARAMS.find((p) => p.id === id)!;
    r.value.textContent = d.format(this.params.targetValue(id));
    r.value.classList.toggle('off-default', !this.params.isDefault(id));
  }

  private pickupKey = '';

  /** Re-render if a control started or stopped waiting to pick its value up (cheap to call per message). */
  refresh() {
    if (this.el.hidden) return;
    const map = this.midi.map;
    const key = map.list().filter((b) => map.waitingPickup(b.id)).map((b) => b.id).join(',');
    if (key !== this.pickupKey) this.render();
  }

  /** Everything: values, learn state, bound controls. */
  render() {
    const map = this.midi.map;
    this.pickupKey = map.list().filter((b) => map.waitingPickup(b.id)).map((b) => b.id).join(',');
    for (const d of PARAMS) {
      this.sync(d.id);
      const r = this.rows.get(d.id)!;
      const learning = map.learn !== 'off' && map.pendingParam === d.id;
      r.learn.setAttribute('aria-pressed', String(learning));
      r.learn.textContent = learning ? 'Move a knob…' : 'MIDI';
      const items = map.bindingsFor(d.id).map((b) => {
        const item = document.createElement('span');
        item.className = 'binding';
        const label = document.createElement('span');
        label.textContent = controlLabel(b.control);
        const mode = document.createElement('select');
        mode.title = 'How this control sends: a position (fader, knob) or steps (endless encoder)';
        mode.setAttribute('aria-label', `${controlLabel(b.control)} mode`);
        for (const m of CC_MODES) mode.append(new Option(CC_MODE_LABEL[m], m));
        mode.value = b.mode;
        mode.onchange = () => {
          map.setMode(b.id, mode.value as CcMode);
          mode.blur();
        };
        item.append(label, mode);
        if (map.waitingPickup(b.id)) {
          const hint = document.createElement('span');
          hint.className = 'pickup';
          hint.textContent = 'move to pick up';
          hint.title = 'The control takes over once it reaches the current value (no jump)';
          item.append(hint);
        }
        const del = document.createElement('button');
        del.textContent = '✕';
        del.title = 'Remove';
        del.onclick = () => map.remove(b.id);
        item.append(del);
        return item;
      });
      r.bindings.replaceChildren(...items);
      r.bindings.hidden = !items.length;
    }
  }
}
