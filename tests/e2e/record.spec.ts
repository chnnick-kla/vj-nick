import { readFileSync } from 'node:fs';
import { analyzePcm } from '../../src/audio/offline.ts';
import { decodeWav } from '../../src/audio/wav.ts';
import { expect, test } from './fixtures.ts';

// Record input (Shift+R) from the injected 128 BPM mic: ~10 s with one mark (M) ~5 s in. The WAV must hold
// what the analyzer heard (a replay finds 128 BPM) and the mark's wavTime must point into it.
test('record input: WAV + marks download, replay finds the tempo', async ({ page, consoleErrors }, info) => {
  test.setTimeout(90_000);
  await page.goto('/?auto=1');
  await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
  await page.locator('#start-btn').click();
  await expect(page.locator('#start')).toBeHidden();
  await expect(page.getByTestId('bpm')).toHaveText(/^\d+(\.\d)? BPM$/, { timeout: 20_000 });

  const elapsed = () => page.evaluate(() => (window as any).__drop.recorder.seconds as number);
  await page.keyboard.press('r'); // a plain R no longer records (too easy to hit mid-set)
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__drop.recorder.active as boolean)).toBe(false);
  await page.keyboard.press('Shift+R');
  await expect.poll(elapsed, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  const markAt = await elapsed();
  await page.keyboard.press('m');
  await expect.poll(elapsed, { timeout: 10_000 }).toBeGreaterThanOrEqual(10);

  const files: import('@playwright/test').Download[] = [];
  page.on('download', (d) => files.push(d));
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect.poll(() => files.length, { timeout: 10_000 }).toBe(2);
  const wavFile = files.find((d) => d.suggestedFilename().endsWith('.wav'))!;
  const jsonFile = files.find((d) => d.suggestedFilename().endsWith('-marks.json'))!;
  expect(wavFile).toBeDefined();
  expect(jsonFile).toBeDefined();
  const wavPath = info.outputPath(wavFile.suggestedFilename());
  const jsonPath = info.outputPath(jsonFile.suggestedFilename());
  await wavFile.saveAs(wavPath);
  await jsonFile.saveAs(jsonPath);

  const { pcm, sampleRate } = decodeWav(readFileSync(wavPath));
  const meta = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const duration = pcm.length / sampleRate;
  expect(meta.sampleRate).toBe(sampleRate);
  expect(Math.abs(meta.duration - duration)).toBeLessThan(0.01);
  expect(duration).toBeGreaterThanOrEqual(10);
  expect(duration).toBeLessThan(13);
  expect(meta.marks).toHaveLength(1);
  // The mark was taken when ~markAt s were recorded (chunks arrive ~1 s at a time, plus mic look-ahead).
  expect(meta.marks[0].wavTime).toBeGreaterThan(markAt - 0.5);
  expect(meta.marks[0].wavTime).toBeLessThan(markAt + 1.5);

  const r = analyzePcm(pcm, sampleRate);
  const last = r.bpmTimeline.at(-1)!;
  expect(Math.abs(last.bpm - 128)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: 'Record' })).toBeVisible(); // button reset
  expect(consoleErrors).toEqual([]);
});
