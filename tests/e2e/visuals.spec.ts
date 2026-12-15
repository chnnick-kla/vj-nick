import { expect, test, waitForAudioSeconds } from './fixtures.ts';

// build-drop.wav ground truth: build 30.25 s, drop 45.25 s. Start 22 s in so BPM locks
// during the groove (~8 s) before the build begins.
const OFFSET = 22;
const BUILD = 30.25;
const DROP = 45.25;
test.setTimeout(90_000);

test.describe('audio pipeline', () => {
  test.use({ injectWav: '/tests/fixtures/build-drop.wav', injectOffset: OFFSET });

  for (const scene of ['shapes', 'tunnel']) {
    test(`${scene}: renders through build and drop without errors`, async ({ page, consoleErrors }, info) => {
      await page.goto(`/?auto=1&scene=${scene}`);
      await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
      await page.locator('#start-btn').click();
      await expect(page.locator('#start')).toBeHidden();

      // The detector labels a build once the rise is clear (~2-3 bars in).
      await waitForAudioSeconds(page, BUILD + 8 - OFFSET);
      await page.screenshot({ path: info.outputPath(`${scene}-build.png`) });
      const build = await page.evaluate(() => (window as any).__drop.musicState.section);

      await waitForAudioSeconds(page, DROP + 1.5 - OFFSET);
      await page.screenshot({ path: info.outputPath(`${scene}-drop.png`) });

      const s = await page.evaluate(() => {
        const d = (window as any).__drop;
        return {
          scene: d.renderer.sceneName, bpm: d.musicState.bpm, calls: d.renderer.stats.calls, fps: d.debug.fps,
          section: d.musicState.section, dropTime: d.musicState.dropTime,
        };
      });
      expect(build).toBe('build');
      expect(s.section).toBe('drop');
      expect(s.dropTime).toBeGreaterThan(0);
      expect(s.scene).toBe(scene); // ?scene locks it: no drop cut
      expect(Math.abs(s.bpm - 128)).toBeLessThanOrEqual(1);
      expect(s.calls).toBeGreaterThan(0);
      console.log(`${scene} fps`, s.fps.toFixed(1));
      expect(s.fps).toBeGreaterThan(30);
      expect(consoleErrors).toEqual([]);
    });
  }
});

// Demo story at 150 BPM with the strobe on: calm 8 bars, build 8, drop 16 (strobe burst), breakdown 8.
// One loop is 160 beats = 64 s; sample the limiter through build -> drop -> into the drop.
test('demo story: director cuts on the drop, measured output stays <= 3 flashes/s', async ({ page, consoleErrors }, info) => {
  await page.goto('/?demo=150&story=1&strobe=1&safe=1');
  await page.waitForFunction(() => (window as any).__drop.musicState.section === 'build', undefined, { timeout: 30_000 });
  const before = await page.evaluate(() => (window as any).__drop.renderer.sceneName);
  let maxFlashes = 0;
  let maxRed = 0;
  let sawDrop = false;
  const until = Date.now() + 22_000;
  while (Date.now() < until) {
    const s = await page.evaluate(() => {
      const d = (window as any).__drop;
      return { ...d.renderer.limiter.stats(), section: d.musicState.section, scene: d.renderer.sceneName };
    });
    maxFlashes = Math.max(maxFlashes, s.flashes);
    maxRed = Math.max(maxRed, s.redFlashes);
    if (s.section === 'drop' && !sawDrop) {
      sawDrop = true;
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath('story-drop.png') });
      const after = await page.evaluate(() => (window as any).__drop.renderer.sceneName);
      expect(after).not.toBe(before);
    }
    await page.waitForTimeout(50);
  }
  expect(sawDrop).toBe(true);
  expect(maxFlashes).toBeLessThanOrEqual(3);
  expect(maxRed).toBeLessThanOrEqual(3);
  expect(consoleErrors).toEqual([]);
});
