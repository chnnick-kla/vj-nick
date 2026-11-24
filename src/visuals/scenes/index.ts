import type { SceneEntry } from '../renderer.ts';
import { createShapesScene, SHAPES_LOOKS } from './shapes.ts';
import { createTunnelScene, TUNNEL_LOOKS } from './tunnel.ts';

/** Built-in scenes. Auto mode: order = keyboard shortcut (1, 2, ...). Manual mode: Q/W/E, looks on 1-9. */
export const SCENES: SceneEntry[] = [
  { name: 'shapes', create: createShapesScene, variants: SHAPES_LOOKS.length },
  { name: 'tunnel', create: createTunnelScene, variants: TUNNEL_LOOKS.length },
];
