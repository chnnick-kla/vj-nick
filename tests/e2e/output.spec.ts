import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The second view (O / "Output window"): the visuals in their own window, controls stay here.
test.setTimeout(60_000);

const state = (page: Page) =>
  page.evaluate(() => {
    const d = (window as any).__drop;
    return {
      time: d.musicState.time as number, scene: d.renderer.sceneName as string, section: d.musicState.section as string,
      lum: d.renderer.limiter.meanLuminance as number, canvasHere: !!document.querySelector('canvas#output'),
      preview: !!document.querySelector('video#preview'),
    };
  });

async function openOutput(page: Page) {
  await page.goto('/');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Output window' }).click()]);
  await popup.waitForLoadState();
  await expect(popup.locator('canvas#output')).toHaveCount(1);
  return popup;
}

test('the output moves to its own window and keeps rendering; this window keeps controls and a preview', async ({ page, consoleErrors }, info) => {
  const popup = await openOutput(page);
  const a = await state(page);
  await popup.waitForTimeout(800);
  const b = await state(page);
  expect(a.canvasHere).toBe(false);
  expect(b.preview).toBe(true);
  expect(b.time).toBeGreaterThan(a.time + 0.4); // frames keep coming (from the pop-out's loop)
  expect(b.lum).toBeGreaterThan(0.005); // the limiter still measures the output
  await expect(page.getByRole('button', { name: 'Close output' })).toBeVisible();
  await popup.screenshot({ path: info.outputPath('popout.png') });
  await page.screenshot({ path: info.outputPath('controls-with-preview.png') });
  expect(consoleErrors).toEqual([]);
});

test('keys pressed in the output window play the visuals (mode, hold/release)', async ({ page }) => {
  const popup = await openOutput(page);
  await popup.bringToFront();
  await popup.keyboard.press('w');
  await popup.waitForTimeout(100);
  expect((await state(page)).scene).toBe('tunnel');
  await popup.keyboard.down(' ');
  await popup.waitForTimeout(1200);
  expect((await state(page)).section).toBe('build');
  await popup.keyboard.up(' ');
  await popup.waitForTimeout(700);
  expect((await state(page)).section).toBe('drop');
});

test('closing the output window brings the output back here, still rendering', async ({ page }) => {
  const popup = await openOutput(page);
  await popup.close();
  await page.waitForTimeout(800);
  const a = await state(page);
  expect(a.canvasHere).toBe(true);
  expect(a.preview).toBe(false);
  await page.waitForTimeout(500);
  expect((await state(page)).time).toBeGreaterThan(a.time + 0.3);
  await expect(page.getByRole('button', { name: 'Output window' })).toBeVisible();
});

test('O toggles it from the keyboard', async ({ page }) => {
  await page.goto('/');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('o')]);
  await expect(popup.locator('canvas#output')).toHaveCount(1);
  await page.bringToFront();
  await page.keyboard.press('o');
  await page.waitForTimeout(300);
  expect(popup.isClosed()).toBe(true);
  expect((await state(page)).canvasHere).toBe(true);
});

test('moving focus to the output window does not cancel a held build', async ({ page }) => {
  const popup = await openOutput(page);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true })));
  await page.waitForTimeout(600);
  expect((await state(page)).section).toBe('build');
  await popup.bringToFront(); // this window blurs, the pop-out has focus
  await page.waitForTimeout(300);
  expect((await state(page)).section).toBe('build');
});
