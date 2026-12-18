import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// Manual VJ mode (PLAN.md Phase 7): no audio, the keys play the visuals.
test.setTimeout(60_000);

type Drop = {
  musicState: { bpm: number; section: string; buildProgress: number; dropTime: number; gap: boolean; beatConfidence: number; barPhase: number };
  renderer: { sceneName: string; variationOverride: number | null; strobe: { flashes: number[]; onDrop: boolean; enabled: boolean } };
  manual: { enabled: boolean; label: string; performer: { tapped: boolean } };
};
const drop = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as { __drop: Drop }).__drop;
  return {
    bpm: d.musicState.bpm, section: d.musicState.section, build: d.musicState.buildProgress, dropTime: d.musicState.dropTime,
    gap: d.musicState.gap, conf: d.musicState.beatConfidence, scene: d.renderer.sceneName, variation: d.renderer.variationOverride,
    flashes: d.renderer.strobe.flashes.length, onDrop: d.renderer.strobe.onDrop, manual: d.manual.enabled, label: d.manual.label,
  };
});

/** Key events dispatched in the page, so their timing doesn't go through the test runner. */
async function key(page: Page, type: 'keydown' | 'keyup', code: string, key: string, shiftKey = false) {
  await page.evaluate(([type, code, key, shiftKey]) => window.dispatchEvent(new KeyboardEvent(type as string, { code: code as string, key: key as string, shiftKey: shiftKey as boolean, bubbles: true })), [type, code, key, shiftKey]);
}
async function press(page: Page, code: string, k: string, shift = false) {
  await key(page, 'keydown', code, k, shift);
  await key(page, 'keyup', code, k, shift);
}
/** Tap space n times at `bpm` (in-page timers). */
async function tapSpace(page: Page, bpm: number, n: number) {
  await page.evaluate(async ([bpm, n]) => {
    const p = 60000 / bpm;
    const fire = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true }));
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      while (performance.now() < t0 + i * p) await new Promise((r) => setTimeout(r, 1));
      fire('keydown');
      await new Promise((r) => setTimeout(r, 40));
      fire('keyup');
    }
  }, [bpm, n]);
}
const frames = (page: Page, n = 2) =>
  page.evaluate((n) => new Promise<void>((r) => {
    let k = n;
    const f = () => (--k <= 0 ? r() : requestAnimationFrame(f));
    requestAnimationFrame(f);
  }), n);

test.describe('manual VJ mode', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.locator('#start-btn').click(); // default: Manual, no sound
    await expect(page.locator('#start')).toBeHidden();
    await frames(page, 3);
  });

  test('starts manual on shapes 1 with no audio, gated beats until a tap', async ({ page, consoleErrors }) => {
    const s = await drop(page);
    expect(s.manual).toBe(true);
    expect(s.scene).toBe('shapes');
    expect(s.label).toBe('SHAPES 1');
    expect(s.conf).toBe(0);
    expect(s.onDrop).toBe(false);
    await expect(page.locator('#hud .mode')).toHaveText('MANUAL');
    expect(consoleErrors).toEqual([]);
  });

  test('tapping space sets the tempo', async ({ page }) => {
    await tapSpace(page, 128, 8);
    await frames(page);
    const s = await drop(page);
    expect(Math.abs(s.bpm - 128)).toBeLessThan(2);
    expect(s.conf).toBe(1);
    await expect(page.locator('#hud .bpm')).toContainText('BPM');
  });

  test('hold space builds, release drops on the beat; the scene stays put', async ({ page }, info) => {
    await tapSpace(page, 128, 4);
    await key(page, 'keydown', 'Space', ' ');
    await page.waitForTimeout(3000);
    const b = await drop(page);
    expect(b.section).toBe('build');
    expect(b.build).toBeGreaterThan(0.1);
    await expect(page.locator('#hud .build')).toBeVisible();
    await page.screenshot({ path: info.outputPath('manual-build.png') });
    await key(page, 'keyup', 'Space', ' ');
    await page.waitForTimeout(600); // at most one beat to the drop
    const d = await drop(page);
    expect(d.section).toBe('drop');
    expect(d.dropTime).toBeGreaterThan(0);
    expect(d.scene).toBe('shapes');
    await page.screenshot({ path: info.outputPath('manual-drop.png') });
  });

  test('Q/W + 1-9 pick mode and look; the mode key again steps the look', async ({ page }) => {
    await press(page, 'KeyW', 'w');
    await press(page, 'Digit3', '3');
    await frames(page);
    let s = await drop(page);
    expect(s.scene).toBe('tunnel');
    expect(s.label).toBe('TUNNEL 3');
    await press(page, 'KeyQ', 'q');
    await frames(page);
    s = await drop(page);
    expect(s.scene).toBe('shapes');
    expect(s.variation).toBe(0);
    await press(page, 'KeyQ', 'q');
    await press(page, 'KeyQ', 'q');
    await frames(page);
    s = await drop(page);
    expect(s.variation).toBe(2);
    expect(s.label).toBe('SHAPES 3');
  });

  test('S fires a strobe burst; with ?safe=1 mashing it stays within 3 flashes/s', async ({ page }) => {
    await page.goto('/?safe=1');
    await page.locator('#start-btn').click(); // default: Manual, no sound
    await expect(page.locator('#start')).toBeHidden();
    await tapSpace(page, 128, 4);
    await press(page, 'KeyS', 's');
    await page.waitForTimeout(1000);
    expect((await drop(page)).flashes).toBeGreaterThan(0);
    const counts = await page.evaluate(async () => {
      const d = (window as unknown as { __drop: Drop }).__drop;
      const fire = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: 'KeyS', key: 's', bubbles: true }));
      const seen: number[] = [];
      for (let i = 0; i < 30; i++) {
        fire('keydown');
        fire('keyup');
        await new Promise((r) => setTimeout(r, 100));
        seen.push(d.renderer.strobe.flashes.length); // flashes in the last 1 s
      }
      return seen;
    });
    expect(Math.max(...counts)).toBeLessThanOrEqual(3);
  });

  test('a window blur mid-hold cancels the build (no stuck build)', async ({ page }) => {
    await key(page, 'keydown', 'Space', ' ');
    await page.waitForTimeout(800);
    expect((await drop(page)).section).toBe('build');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await frames(page);
    expect((await drop(page)).section).toBe('calm');
    await key(page, 'keyup', 'Space', ' ');
    await frames(page);
    expect((await drop(page)).section).toBe('calm');
  });

  test('Shift+Tab switches to auto and back; a stray Tab does nothing', async ({ page }) => {
    await press(page, 'Tab', 'Tab');
    await frames(page);
    expect((await drop(page)).manual).toBe(true);
    await press(page, 'Tab', 'Tab', true);
    await frames(page);
    let s = await drop(page);
    expect(s.manual).toBe(false);
    expect(s.onDrop).toBe(true);
    await expect(page.locator('#hud .mode')).toHaveText('AUTO');
    await press(page, 'Tab', 'Tab', true);
    await frames(page);
    s = await drop(page);
    expect(s.manual).toBe(true);
  });

  test('H hides the controls, then the HUD, then brings both back', async ({ page }) => {
    await press(page, 'KeyH', 'h');
    await expect(page.locator('#controls')).toBeHidden();
    await expect(page.locator('#hud')).toBeVisible();
    await press(page, 'KeyH', 'h');
    await expect(page.locator('#hud')).toBeHidden();
    await press(page, 'KeyH', 'h');
    await expect(page.locator('#hud')).toBeVisible();
    await expect(page.locator('#controls')).toBeVisible();
  });

  test('keys still work after touching the gain slider (only text fields swallow keys)', async ({ page }) => {
    // The gain slider shows once audio runs; show it here to test the focus rule without audio.
    await page.evaluate(() => document.querySelector('#controls')!.classList.add('has-audio'));
    await expect(page.locator('#gain')).toBeVisible();
    await page.locator('#gain').focus();
    await page.keyboard.press('w'); // real keypress, targeted at the focused slider
    await frames(page);
    expect((await drop(page)).scene).toBe('tunnel');
  });

  test('Shift+Tab to auto with no audio forgets the manual drop', async ({ page }) => {
    await key(page, 'keydown', 'Space', ' ');
    await page.waitForTimeout(500);
    await key(page, 'keyup', 'Space', ' ');
    await page.waitForTimeout(100);
    expect((await drop(page)).section).toBe('drop');
    await press(page, 'Tab', 'Tab', true);
    await frames(page);
    const s = await drop(page);
    expect(s.section).toBe('calm');
    expect(s.bpm).toBe(0);
  });
});

