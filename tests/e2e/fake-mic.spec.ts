import { expect, test } from './fixtures.ts';

test('mic at 128 BPM: worklet runs, BPM locks, no console errors', async ({ page, consoleErrors: errors }, info) => {

  await page.goto('/?auto=1');
  await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
  await page.locator('#start-btn').click();
  await expect(page.locator('#start')).toBeHidden();

  // BPM should lock within ~8 s of audio; allow headroom for headless startup.
  const bpm = page.getByTestId('bpm');
  await expect(bpm).toHaveText(/^\d+(\.\d)? BPM$/, { timeout: 20_000 });
  await expect
    .poll(async () => parseFloat((await bpm.textContent()) ?? '0'), { timeout: 20_000 })
    .toBeGreaterThan(127);
  const value = parseFloat((await bpm.textContent()) ?? '0');
  expect(value).toBeGreaterThanOrEqual(127);
  expect(value).toBeLessThanOrEqual(129);

  // Beats are being predicted and the render loop is running.
  const before = await page.evaluate(() => (window as any).__drop.musicState.beatIndex as number);
  await page.waitForTimeout(2000);
  const stats = await page.evaluate(() => {
    const d = (window as any).__drop;
    return { beatIndex: d.musicState.beatIndex as number, fps: d.debug.fps as number };
  });
  expect(stats.beatIndex - before).toBeGreaterThanOrEqual(3); // ~4.3 beats in 2 s at 128
  expect(stats.fps).toBeGreaterThan(30);

  await page.screenshot({ path: info.outputPath('debug-overlay.png') });
  expect(errors).toEqual([]);
});

test('file input at 128 BPM: decodes, plays, BPM locks', async ({ page, consoleErrors }) => {
  await page.goto('/?auto=1');
  await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
  await page.locator('#start-btn').click();
  await expect(page.locator('#start')).toBeHidden();
  // Pick the file the way a user can: after startup has opened the default mic.
  await page.waitForFunction(() => (window as any).__drop.input.mode === 'mic');
  await page.locator('#file').setInputFiles('tests/fixtures/kick128.wav');
  await expect(page.locator('#source')).toHaveValue('file');
  const bpm = page.getByTestId('bpm');
  await expect
    .poll(async () => parseFloat((await bpm.textContent()) ?? '0'), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(127);
  expect(parseFloat((await bpm.textContent()) ?? '0')).toBeLessThanOrEqual(129);
  expect(consoleErrors).toEqual([]);
});
