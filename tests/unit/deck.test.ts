import { describe, expect, it } from 'vitest';
import { Deck, type Mode } from '../../src/manual/deck.ts';

function deck(counts: Partial<Record<Mode, number>> = {}) {
  const c: Record<Mode, number> = { shapes: 9, tunnel: 9, camera: 9, custom: 0, ...counts };
  return { d: new Deck((m) => c[m]), c };
}

describe('Deck', () => {
  it('starts on shapes 1', () => {
    const { d } = deck();
    expect(d.mode).toBe('shapes');
    expect(d.variant).toBe(0);
  });

  it('switches modes and remembers each mode\'s variant', () => {
    const { d } = deck();
    d.pick(4);
    expect(d.select('tunnel')).toBe(true);
    expect(d.variant).toBe(0);
    d.pick(2);
    d.select('shapes');
    expect(d.variant).toBe(4);
    d.select('tunnel');
    expect(d.variant).toBe(2);
  });

  it('pressing the active mode again steps to the next variant and wraps', () => {
    const { d } = deck({ shapes: 3 });
    d.select('shapes');
    expect(d.variant).toBe(1);
    d.select('shapes');
    d.select('shapes');
    expect(d.variant).toBe(0);
  });

  it('ignores variants past the mode\'s count and unavailable modes', () => {
    const { d } = deck({ tunnel: 4 });
    d.select('tunnel');
    expect(d.pick(6)).toBe(false);
    expect(d.variant).toBe(0);
    expect(d.select('custom')).toBe(false);
    expect(d.mode).toBe('tunnel');
  });

  it('custom mode follows the shader list and falls back when it empties', () => {
    const { d, c } = deck({ custom: 2 });
    d.select('custom');
    d.pick(1);
    c.custom = 1;
    expect(d.variant).toBe(0); // clamped
    c.custom = 0;
    d.validate();
    expect(d.mode).toBe('shapes');
  });
});
