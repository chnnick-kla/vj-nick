import { expect, test, waitForAudioSeconds } from './fixtures.ts';

// build-drop.wav ground truth: build 30.25 s, drop 45.25 s. Start 22 s in so BPM locks
// during the groove (~8 s) before the build begins.
const OFFSET = 22;
const BUILD = 30.25;
const DROP = 45.25;
test.use({ injectWav: '/tests/fixtures/build-drop.wav', injectOffset: OFFSET });
test.setTimeout(90_000);

for (const scene of ['shapes', 'tunnel']) {
  test(`${scene}: renders through build and drop without errors`, async ({ page, consoleErrors }, info) => {
    await page.goto(`/?scene=${scene}`);
    await page.getByRole('button', { name: 'Start audio' }).click();

    await waitForAudioSeconds(page, BUILD + 5 - OFFSET);
    await page.screenshot({ path: info.outputPath(`${scene}-build.png`) });

    await waitForAudioSeconds(page, DROP + 1.5 - OFFSET);
    await page.screenshot({ path: info.outputPath(`${scene}-drop.png`) });

    const s = await page.evaluate(() => {
      const d = (window as any).__drop;
      return { scene: d.renderer.sceneName, bpm: d.musicState.bpm, calls: d.renderer.stats.calls, fps: d.debug.fps };
    });
    expect(s.scene).toBe(scene);
    expect(Math.abs(s.bpm - 128)).toBeLessThanOrEqual(1);
    expect(s.calls).toBeGreaterThan(0);
    expect(s.fps).toBeGreaterThan(30);
    expect(consoleErrors).toEqual([]);
  });
}
