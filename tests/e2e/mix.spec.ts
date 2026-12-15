import type { Page } from '@playwright/test';
import { fakeMidi } from './fake-midi.ts';
import { expect, test } from './fixtures.ts';

// The Mix panel (X): sliders for the continuous parameters, and faders / knobs (MIDI CC) bound to them.
test.setTimeout(60_000);

const send = (page: Page, bytes: number[]) => page.evaluate((b) => (window as any).__midi.send(b), bytes);
const norm = (page: Page, id: string) => page.evaluate((id) => (window as any).__drop.renderer.params.norm(id) as number, id);
const frames = (page: Page, n = 3) =>
  page.evaluate((n) => new Promise<void>((r) => {
    const step = (k: number) => (k ? requestAnimationFrame(() => step(k - 1)) : r());
    step(n);
  }), n);
async function slide(page: Page, id: string, value: number) {
  await page.locator(`#mix-${id}`).evaluate((el, v) => {
    (el as HTMLInputElement).value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMidi);
  await page.goto('/');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
});

test('X opens the mix; sliders set parameters, the HUD shows what is off default, double-click resets', async ({ page, consoleErrors }) => {
  await page.keyboard.press('x');
  await expect(page.locator('#mix')).toBeVisible();
  await slide(page, 'hue', 500);
  expect(await norm(page, 'hue')).toBeCloseTo(0.5);
  await expect(page.locator('#hud .flags')).toContainText('Hue 180°');
  await expect(page.locator('#mix')).toContainText('180°');
  await page.locator('#mix-hue').dblclick();
  expect(await norm(page, 'hue')).toBe(0);
  await expect(page.locator('#hud .flags')).not.toContainText('Hue');
  // Keys still play while the panel is open (and after using a slider).
  await page.keyboard.press('w');
  await expect.poll(() => page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('tunnel');
  await page.getByRole('button', { name: 'Mix', exact: true }).click();
  await expect(page.locator('#mix')).toBeHidden();
  expect(consoleErrors).toEqual([]);
});

test('master at 0 blacks the output (measured), trails feed back, the strobe pauses trails', async ({ page }) => {
  await page.keyboard.press('x');
  await page.waitForTimeout(400);
  const lit = await page.evaluate(() => (window as any).__drop.renderer.limiter.meanLuminance as number);
  expect(lit).toBeGreaterThan(0.01);
  await slide(page, 'master', 0);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => (window as any).__drop.renderer.output.dim)).toBeLessThan(0.01);
  expect(await page.evaluate(() => (window as any).__drop.renderer.limiter.meanLuminance as number)).toBeLessThan(0.005);
  await slide(page, 'master', 1000);
  await slide(page, 'trails', 1000);
  await frames(page, 10);
  expect(await page.evaluate(() => (window as any).__drop.renderer.output.trail)).toBeGreaterThan(0.9);
  await page.evaluate(() => (window as any).__drop.renderer.strobe.flash());
  await page.waitForFunction(() => {
    const o = (window as any).__drop.renderer.output;
    return o.overlay > 0 && o.trail === 0; // the flash itself, with trails paused
  }, null, { polling: 'raf', timeout: 3000 });
  await page.waitForFunction(() => (window as any).__drop.renderer.output.trail > 0.9, null, { polling: 'raf', timeout: 3000 });
  // Every effect at once renders without errors.
  for (const id of ['hue', 'speed', 'split', 'zoom']) await slide(page, id, 1000);
  await frames(page, 10);
});

test('learn a knob for Hue from the panel: pickup, then it follows; an encoder is detected; bindings persist', async ({ page, consoleErrors }) => {
  await page.keyboard.press('x');
  const row = page.locator('#mix');
  await row.getByRole('button', { name: 'MIDI' }).nth(1).click(); // Hue's
  await expect(page.locator('#hud .flags')).toContainText('move a fader or knob for Hue');
  await send(page, [0x90, 36, 100]); // a pad: ignored for a parameter
  await send(page, [0xb0, 21, 90]); // knob at 90: bound, not applied
  await expect(row).toContainText('CC 21 ch 1');
  await expect(row).toContainText('move to pick up');
  expect(await norm(page, 'hue')).toBe(0);
  await send(page, [0xb0, 21, 60]);
  expect(await norm(page, 'hue')).toBe(0); // hasn't reached 0 yet
  await send(page, [0xb0, 21, 1]); // within pickup distance of 0
  await send(page, [0xb0, 21, 64]);
  expect(await norm(page, 'hue')).toBeCloseTo(64 / 127, 4);
  await expect(row).not.toContainText('move to pick up');
  await expect(page.locator('#hud .flags')).toContainText('Hue 181°');

  // An endless encoder on CC 22 for Zoom: three 1s in a row = relative.
  await row.getByRole('button', { name: 'MIDI' }).nth(6).click();
  for (let i = 0; i < 4; i++) await send(page, [0xb0, 22, 1]);
  await expect(page.getByLabel('CC 22 ch 1 mode')).toHaveValue('rel2c');
  expect(await norm(page, 'zoom')).toBeCloseTo(4 / 64, 4);

  // The MIDI panel lists them too.
  await page.getByRole('button', { name: 'MIDI', exact: true }).first().click();
  await expect(page.locator('#midi')).toContainText('CC 21 ch 1 → Hue (absolute)');

  await page.reload();
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.keyboard.press('x');
  await expect(page.locator('#mix')).toContainText('CC 21 ch 1');
  await expect(page.getByLabel('CC 22 ch 1 mode')).toHaveValue('rel2c');
  expect(await norm(page, 'hue')).toBe(0); // values start at their defaults
  expect(consoleErrors).toEqual([]);
});

test('while a fader is being learned, Space still taps and X still closes; a clicked button ignores Space', async ({ page }) => {
  await page.keyboard.press('x');
  await page.locator('#mix').getByRole('button', { name: 'MIDI' }).nth(1).click();
  const tapped = () => page.evaluate(() => (window as any).__drop.manual.performer.tapped as boolean);
  expect(await tapped()).toBe(false);
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Space');
    await page.waitForTimeout(470);
  }
  expect(await tapped()).toBe(true);
  await expect(page.locator('#hud .flags')).toContainText('move a fader or knob for Hue'); // still learning
  await page.keyboard.press('Escape');
  await expect(page.locator('#hud .flags')).not.toContainText('MIDI LEARN');

  await slide(page, 'hue', 500);
  await page.getByRole('button', { name: 'Close' }).last().focus();
  await page.getByRole('button', { name: 'Reset all' }).click(); // focus stays on it
  await slide(page, 'hue', 500);
  await page.keyboard.press('Space'); // a tap, not a second click on Reset all
  expect(await norm(page, 'hue')).toBeCloseTo(0.5);
});

test('with full trails, blackout still goes dark fast', async ({ page }) => {
  await page.keyboard.press('x');
  await slide(page, 'trails', 1000);
  await page.waitForTimeout(500);
  await page.keyboard.press('b');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).__drop.renderer.limiter.meanLuminance as number)).toBeLessThan(0.005);
});
