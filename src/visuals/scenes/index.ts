import { createShapesScene } from './shapes.ts';
import { createTunnelScene } from './tunnel.ts';
import type { SceneFactory } from './types.ts';

/** Order = keyboard shortcut (1, 2, ...). */
export const SCENES: { name: string; create: SceneFactory }[] = [
  { name: 'shapes', create: createShapesScene },
  { name: 'tunnel', create: createTunnelScene },
];
