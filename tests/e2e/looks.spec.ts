import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// Every look of every manual mode renders something (not black) without errors, and is screenshotted
// for a by-eye check (test-results/.../<mode>-<n>.png).
test.setTimeout(120_000);

const press = (page: Page, code: string, key: string) =>
  page.evaluate(([code, key]) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
  }, [code, key]);

async function lookAt(page: Page) {
  // let the readback (2 frames late) see the new look
  await page.waitForTimeout(700);
  return page.evaluate(() => {
    const d = (window as any).__drop;
    return { lum: d.renderer.limiter.meanLuminance as number, label: d.manual.label as string, scene: d.renderer.sceneName as string };
  });
}

for (const [mode, code, key] of [['shapes', 'KeyQ', 'q'], ['tunnel', 'KeyW', 'w']] as const) {
  test(`${mode}: all 9 looks render`, async ({ page, consoleErrors }, info) => {
    await page.goto('/');
    await page.locator('#start-btn').click(); // default: Manual, no sound
    await expect(page.locator('#start')).toBeHidden();
    await press(page, 'KeyH', 'h'); // controls off, HUD stays
    await press(page, code, key);
    for (let n = 1; n <= 9; n++) {
      await press(page, `Digit${n}`, String(n));
      const s = await lookAt(page);
      await page.screenshot({ path: info.outputPath(`${mode}-${n}.png`) });
      console.log(`${mode} ${n} lum ${s.lum.toFixed(4)}`);
      expect(s.scene).toBe(mode);
      expect(s.label).toBe(`${mode.toUpperCase()} ${n}`);
      expect(s.lum, `${mode} ${n} is black`).toBeGreaterThan(0.006);
    }
    expect(consoleErrors).toEqual([]);
  });
}
