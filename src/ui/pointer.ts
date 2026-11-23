/**
 * Shadertoy's iMouse over the output, in device pixels with y up: xy = position while the button is
 * down (last drag position after), zw = where it was pressed; z is negative when the button is up and
 * w is negative except on the frame of the press.
 */
export function trackPointer(canvas: HTMLCanvasElement) {
  let x = 0, y = 0, cx = 0, cy = 0;
  let down = false;
  let clicked = false;
  const toPx = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, r.width), sy = canvas.height / Math.max(1, r.height);
    return [(e.clientX - r.left) * sx, (r.bottom - e.clientY) * sy] as const;
  };
  canvas.addEventListener('pointerdown', (e) => {
    [x, y] = toPx(e);
    [cx, cy] = [x, y];
    down = clicked = true;
  });
  window.addEventListener('pointermove', (e) => {
    if (down) [x, y] = toPx(e);
  });
  window.addEventListener('pointerup', () => (down = false));
  return (): readonly [number, number, number, number] => {
    const w = clicked ? cy : -cy;
    clicked = false;
    return [x, y, down ? cx : -cx, w];
  };
}
