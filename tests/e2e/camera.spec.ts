import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// Camera mode (E): the webcam is replaced by an animated canvas stream (or a refusal) in the page.
test.setTimeout(120_000);

/** Init script: video getUserMedia -> a moving test pattern; audio requests go to whatever was there. */
function fakeCamera(mode: 'ok' | 'deny') {
  const md = navigator.mediaDevices;
  const prev = md.getUserMedia.bind(md);
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    if (!c?.video) return prev(c);
    if (mode === 'deny') throw new DOMException('Permission denied', 'NotAllowedError');
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d')!;
    const draw = (t: number) => {
      const g = ctx.createLinearGradient(0, 0, 640, 360);
      g.addColorStop(0, '#203040');
      g.addColorStop(1, '#a0b0c0');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(320 + 180 * Math.sin(t / 700), 180 + 60 * Math.cos(t / 500), 70, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.fillRect(80 + ((t / 8) % 480), 40, 60, 280);
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    return canvas.captureStream(30);
  };
}

const press = (page: Page, code: string, key: string, shiftKey = false) =>
  page.evaluate(([code, key, shiftKey]) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key, shiftKey, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code, key, shiftKey, bubbles: true }));
  }, [code, key, shiftKey] as const);
const info = (page: Page) =>
  page.evaluate(() => {
    const d = (window as any).__drop;
    return {
      status: d.camera.status as string, ready: d.camera.ready as boolean, lum: d.renderer.limiter.meanLuminance as number,
      label: d.manual.label as string, scene: d.renderer.sceneName as string,
    };
  });

async function start(page: Page, mode: 'ok' | 'deny') {
  await page.addInitScript(fakeCamera, mode);
  await page.goto('/');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await press(page, 'KeyH', 'h');
  await press(page, 'KeyE', 'e');
}

test('camera: all 9 filters render the webcam', async ({ page, consoleErrors }, ti) => {
  await start(page, 'ok');
  await page.waitForFunction(() => (window as any).__drop.camera.ready, null, { timeout: 10_000 });
  await expect(page.locator('#hud .flags')).toContainText('CAM ON');
  for (let n = 1; n <= 9; n++) {
    await press(page, `Digit${n}`, String(n));
    await page.waitForTimeout(800);
    const s = await info(page);
    await page.screenshot({ path: ti.outputPath(`camera-${n}.png`) });
    console.log(`camera ${n} ${s.label} lum ${s.lum.toFixed(4)}`);
    expect(s.scene).toBe('camera');
    expect(s.label.startsWith(`CAMERA ${n} · `)).toBe(true);
    expect(s.lum, `camera ${n} is black`).toBeGreaterThan(0.006);
  }
  expect(consoleErrors).toEqual([]);
});

test('camera: blocked permission shows CAM BLOCKED and the filter still draws (placeholder)', async ({ page }) => {
  await start(page, 'deny');
  await page.waitForFunction(() => (window as any).__drop.camera.status === 'denied');
  await expect(page.locator('#hud .flags')).toContainText('CAM BLOCKED');
  await press(page, 'Digit3', '3');
  await page.waitForTimeout(800);
  expect((await info(page)).lum).toBeGreaterThan(0.004);
});

test('camera: auto mode turns the camera off and never shows it', async ({ page }) => {
  await start(page, 'ok');
  await page.waitForFunction(() => (window as any).__drop.camera.ready, null, { timeout: 10_000 });
  await press(page, 'Tab', 'Tab', true);
  await page.waitForTimeout(300);
  const s = await info(page);
  expect(s.status).toBe('off');
  expect(s.scene).not.toBe('camera');
  // auto number keys skip the camera
  await press(page, 'Digit3', '3');
  await page.waitForTimeout(200);
  expect((await info(page)).scene).not.toBe('camera');
});

test('camera: E, Shift+Tab, Shift+Tab, E in quick succession still ends with a live camera', async ({ page }) => {
  await start(page, 'ok');
  await press(page, 'Tab', 'Tab', true);
  await press(page, 'Tab', 'Tab', true);
  await press(page, 'KeyE', 'e');
  await page.waitForFunction(() => (window as any).__drop.camera.ready, null, { timeout: 10_000 });
  expect((await info(page)).status).toBe('on');
});

