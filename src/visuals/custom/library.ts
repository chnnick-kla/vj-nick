import type { CustomShaderDef } from './customScene.ts';

// Saved custom shaders. localStorage for now: shaders are small text. The Phase 5 "Library" step moves
// this to IndexedDB with pack export/import. Storage can be missing or full (private windows), so every
// access is guarded and the app works without it.
const KEY = 'drop.customShaders.v1';

export function loadLibrary(): CustomShaderDef[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter(isDef) : [];
  } catch {
    return [];
  }
}

/** Returns false if it could not be saved (the scene still works this session). */
export function saveLibrary(list: CustomShaderDef[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

function isDef(x: unknown): x is CustomShaderDef {
  const d = x as CustomShaderDef;
  return !!d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.source === 'string';
}
