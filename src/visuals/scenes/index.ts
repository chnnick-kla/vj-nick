import type { SceneEntry } from '../renderer.ts';
import { createShapesScene, SHAPES_LOOKS } from './shapes.ts';
import { createTunnelScene, TUNNEL_LOOKS } from './tunnel.ts';
import { createCameraScene } from './camera.ts';
import { CAMERA_FILTERS } from '../camera/filters.ts';
import { cameraSource } from '../camera/source.ts';

/** Built-in scenes. Auto mode: order = keyboard shortcut (1, 2, ...). Manual mode: Q/W/E, looks on 1-9. */
export const SCENES: SceneEntry[] = [
  { name: 'shapes', create: createShapesScene, variants: SHAPES_LOOKS.length },
  { name: 'tunnel', create: createTunnelScene, variants: TUNNEL_LOOKS.length },
  // Manual mode only (E): auto never turns a camera on.
  { name: 'camera', create: () => createCameraScene(cameraSource), variants: CAMERA_FILTERS.length, sections: [] },
];
