import type { Section } from '../state/musicState.ts';

/** sRGB color, components 0..1. */
export type Rgb = readonly [number, number, number];

export interface Palette {
  readonly name: string;
  /** 4+ colors in sRGB hex; scenes step through neighbours on each bar. */
  readonly colors: readonly number[];
  /** Sections the director may pick this palette for. */
  readonly sections: readonly Section[];
}

export const PALETTES: readonly Palette[] = [
  { name: 'neon', colors: [0xff1aa8, 0x00e5ff, 0xff6a00, 0xa020ff, 0x7dff1a, 0x2a5bff], sections: ['calm', 'drop'] },
  { name: 'acid', colors: [0xc6ff00, 0xff00c8, 0x00ffa2, 0xffe600], sections: ['drop'] },
  { name: 'inferno', colors: [0xff3c00, 0xff9500, 0xffd000, 0xff0066], sections: ['drop', 'build'] },
  { name: 'laser', colors: [0x00ff6a, 0x00c8ff, 0xff00e1, 0xfff200], sections: ['drop', 'calm'] },
  { name: 'dusk', colors: [0x7a5cff, 0xff6fb5, 0x3fd0c9, 0x4a3aa8], sections: ['calm', 'build'] },
  { name: 'ice', colors: [0x6fd6ff, 0x3a7bff, 0xb4f0ff, 0x8a7dff], sections: ['breakdown'] },
  { name: 'ocean', colors: [0x00b3b3, 0x0077ff, 0x00e0a0, 0x3344ff], sections: ['breakdown', 'calm'] },
];

/** Per-section treatment: drop = saturated, breakdown = cool and soft. */
const TONE: Record<Section, { sat: number; gain: number }> = {
  calm: { sat: 0.9, gain: 0.95 },
  build: { sat: 0.9, gain: 1 },
  drop: { sat: 1, gain: 1 },
  breakdown: { sat: 0.6, gain: 0.8 },
};

/** Palette colors toned for a section, as sRGB 0..1 triples. */
export function toneColors(palette: Palette, section: Section): Rgb[] {
  const { sat, gain } = TONE[section];
  return palette.colors.map((hex) => {
    const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    const grey = Math.max(r, g, b); // desaturate toward the peak channel: softer, not muddier
    const mix = (c: number) => gain * (grey + (c - grey) * sat);
    return [mix(r), mix(g), mix(b)] as const;
  });
}

/** Indices of palettes tagged for `section` (all palettes if none are). */
export function palettesFor(section: Section): number[] {
  const ids = PALETTES.flatMap((p, i) => (p.sections.includes(section) ? [i] : []));
  return ids.length ? ids : PALETTES.map((_, i) => i);
}
