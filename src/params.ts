/**
 * Mix parameters (PLAN.md Phase 8): continuous controls a fader, knob or on-screen slider sets. Every
 * parameter is applied by the renderer and post chain, so it works on every scene (custom shaders too).
 * Values are stored normalized (0..1, what a fader position is) and smoothed, so 7-bit MIDI steps and
 * mouse drags don't look steppy. Values are not saved: every load starts from the defaults.
 */
export type ParamId = 'master' | 'hue' | 'speed' | 'pulse' | 'trails' | 'split' | 'zoom' | 'spin';

export interface ParamDef {
  id: ParamId;
  label: string;
  min: number;
  max: number;
  /** Default, in the parameter's own units. */
  def: number;
  /** 'exp': geometric (speed: the centre of the fader is 1x). */
  curve: 'linear' | 'exp';
  format: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const formatSpin = (v: number) => (Math.round(v) === 0 ? 'off' : `${v > 0 ? '+' : '−'}${Math.abs(Math.round(v))} rpm`);

export const PARAMS: readonly ParamDef[] = [
  { id: 'master', label: 'Master', min: 0, max: 1, def: 1, curve: 'linear', format: pct },
  { id: 'hue', label: 'Hue', min: 0, max: 360, def: 0, curve: 'linear', format: (v) => `${Math.round(v)}°` },
  { id: 'speed', label: 'Speed', min: 0.25, max: 4, def: 1, curve: 'exp', format: (v) => `${v.toFixed(2)}×` },
  { id: 'pulse', label: 'Pulse', min: 0, max: 1, def: 1, curve: 'linear', format: pct },
  { id: 'trails', label: 'Trails', min: 0, max: 1, def: 0, curve: 'linear', format: pct },
  { id: 'split', label: 'RGB split', min: 0, max: 1, def: 0, curve: 'linear', format: pct },
  { id: 'zoom', label: 'Zoom', min: 1, max: 2, def: 1, curve: 'linear', format: (v) => `${v.toFixed(2)}×` },
  // A steady turn (rpm, either way) on top of the scene's own motion; 0 = none. Centre-zero, for a knob.
  { id: 'spin', label: 'Spin', min: -30, max: 30, def: 0, curve: 'linear', format: formatSpin },
];

export const PARAM_IDS = PARAMS.map((p) => p.id);

export function paramDef(id: ParamId): ParamDef {
  return PARAMS.find((p) => p.id === id)!;
}

export function isParamId(s: unknown): s is ParamId {
  return typeof s === 'string' && (PARAM_IDS as string[]).includes(s);
}

/** Normalized 0..1 -> the parameter's units. */
export function fromNorm(d: ParamDef, n: number) {
  n = clamp01(n);
  return d.curve === 'exp' ? d.min * (d.max / d.min) ** n : d.min + (d.max - d.min) * n;
}

/** The parameter's units -> normalized 0..1. */
export function toNorm(d: ParamDef, v: number) {
  const n = d.curve === 'exp' ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min);
  return clamp01(n);
}

/** Smoothing time constant (s): hides 7-bit MIDI steps, short enough to feel direct. */
export const SMOOTH_TAU = 0.04;

export class Params {
  private readonly target = new Map<ParamId, number>();
  private readonly smooth = new Map<ParamId, number>();
  /** A value was set (redraw sliders / HUD). `source` is who set it (a MIDI binding id, 'ui', 'reset'). */
  onChange: (id: ParamId, source: string) => void = () => {};

  constructor() {
    for (const d of PARAMS) {
      const n = toNorm(d, d.def);
      this.target.set(d.id, n);
      this.smooth.set(d.id, n);
    }
  }

  /** Target position, 0..1. */
  norm(id: ParamId) {
    return this.target.get(id)!;
  }

  setNorm(id: ParamId, n: number, source = 'ui') {
    n = clamp01(n);
    if (n === this.target.get(id)) return;
    this.target.set(id, n);
    this.onChange(id, source);
  }

  /** Move by a relative amount (endless encoders). */
  nudge(id: ParamId, delta: number, source = 'ui') {
    this.setNorm(id, this.norm(id) + delta, source);
  }

  reset(id: ParamId) {
    this.setNorm(id, toNorm(paramDef(id), paramDef(id).def), 'reset');
  }

  resetAll() {
    for (const d of PARAMS) this.reset(d.id);
  }

  /** Smoothed value in the parameter's units (what the renderer uses). */
  value(id: ParamId) {
    return fromNorm(paramDef(id), this.smooth.get(id)!);
  }

  /** The target in the parameter's units (what the UI shows). */
  targetValue(id: ParamId) {
    return fromNorm(paramDef(id), this.norm(id));
  }

  isDefault(id: ParamId) {
    return Math.abs(this.targetValue(id) - paramDef(id).def) < 1e-6 * Math.max(1, paramDef(id).max);
  }

  /** Advance the smoothing by dt seconds. */
  update(dt: number) {
    const k = 1 - Math.exp(-Math.max(0, dt) / SMOOTH_TAU);
    for (const [id, t] of this.target) {
      const s = this.smooth.get(id)!;
      this.smooth.set(id, Math.abs(t - s) < 1e-4 ? t : s + (t - s) * k);
    }
  }

  /** "Hue 120° · Trails 40%": the parameters off their default (HUD). */
  summary() {
    return PARAMS.filter((d) => !this.isDefault(d.id)).map((d) => `${d.label} ${d.format(this.targetValue(d.id))}`).join(' · ');
  }
}

function clamp01(n: number) {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}
