import { describe, expect, it } from 'vitest';
import { PARAMS, Params, SMOOTH_TAU, fromNorm, paramDef, toNorm } from '../../src/params.ts';
import { hueMatrix } from '../../src/visuals/post.ts';
import * as THREE from 'three';

describe('param scaling', () => {
  it('linear and exponential curves round-trip; speed is 1x at the centre of the fader', () => {
    for (const d of PARAMS) {
      for (const n of [0, 0.25, 0.5, 0.9, 1]) expect(toNorm(d, fromNorm(d, n))).toBeCloseTo(n, 9);
    }
    const speed = paramDef('speed');
    expect(fromNorm(speed, 0)).toBeCloseTo(0.25);
    expect(fromNorm(speed, 0.5)).toBeCloseTo(1);
    expect(fromNorm(speed, 1)).toBeCloseTo(4);
    expect(fromNorm(paramDef('hue'), 0.5)).toBeCloseTo(180);
  });

  it('clamps and survives garbage', () => {
    const d = paramDef('master');
    expect(fromNorm(d, 2)).toBe(1);
    expect(fromNorm(d, -1)).toBe(0);
    expect(fromNorm(d, NaN)).toBe(0);
  });
});

describe('Params', () => {
  it('starts at the defaults, with nothing in the summary', () => {
    const p = new Params();
    for (const d of PARAMS) expect(p.value(d.id)).toBeCloseTo(d.def);
    expect(p.summary()).toBe('');
  });

  it('smooths toward the target with ~40 ms time constant, frame-rate independent', () => {
    const a = new Params(), b = new Params();
    a.setNorm('master', 0);
    b.setNorm('master', 0);
    a.update(SMOOTH_TAU); // one step of tau
    for (let i = 0; i < 4; i++) b.update(SMOOTH_TAU / 4);
    expect(a.value('master')).toBeCloseTo(Math.exp(-1), 6);
    expect(b.value('master')).toBeCloseTo(a.value('master'), 6);
    for (let i = 0; i < 60; i++) a.update(1 / 60);
    expect(a.value('master')).toBe(0); // snaps at the end, no endless tail
  });

  it('reports changes with their source; no event if the value is the same', () => {
    const p = new Params();
    const seen: string[] = [];
    p.onChange = (id, src) => seen.push(`${id}:${src}`);
    p.setNorm('hue', 0.5, 'cc:1:7');
    p.setNorm('hue', 0.5, 'cc:1:7');
    p.nudge('trails', 0.25);
    p.reset('hue');
    expect(seen).toEqual(['hue:cc:1:7', 'trails:ui', 'hue:reset']);
    expect(p.summary()).toBe('Trails 25%');
    p.resetAll();
    expect(p.summary()).toBe('');
  });
});

describe('hueMatrix', () => {
  const apply = (m: THREE.Matrix3, c: [number, number, number]) => new THREE.Vector3(...c).applyMatrix3(m).toArray();
  it('is identity at 0, keeps grey grey, and 120° turns red into green', () => {
    const id = hueMatrix(0);
    expect(apply(id, [0.2, 0.5, 0.9]).map((v) => +v.toFixed(6))).toEqual([0.2, 0.5, 0.9]);
    const m = hueMatrix((2 * Math.PI) / 3);
    apply(m, [0.4, 0.4, 0.4]).forEach((v) => expect(v).toBeCloseTo(0.4, 6));
    const [r, g, b] = apply(m, [1, 0, 0]);
    expect(r).toBeCloseTo(0, 6);
    expect(g).toBeCloseTo(1, 6);
    expect(b).toBeCloseTo(0, 6);
  });
  it('spin is centre-zero: off by default, signed rpm either way', () => {
    const d = paramDef('spin');
    expect(toNorm(d, 0)).toBe(0.5);
    expect(d.format(0.3)).toBe('off');
    expect(d.format(4)).toBe('+4 rpm');
    expect(d.format(-12)).toBe('−12 rpm');
    expect(new Params().summary()).toBe('');
  });
});
