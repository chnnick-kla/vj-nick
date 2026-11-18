import { expect, test as base, type Page } from '@playwright/test';
import { injectFakeMic } from './inject-stream.ts';

/** `injectWav` set -> getUserMedia is replaced by a stream playing that WAV from `injectOffset` s. */
export const test = base.extend<{ injectWav: string | undefined; injectOffset: number; consoleErrors: string[] }>({
  injectWav: [undefined, { option: true }],
  injectOffset: [0, { option: true }],
  page: async ({ page, injectWav, injectOffset }, use) => {
    if (injectWav) await page.addInitScript(injectFakeMic, { url: injectWav, offset: injectOffset });
    await use(page);
  },
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await use(errors);
  },
});

export { expect };

/** Wait until the injected audio has played for `seconds` (wall clock since getUserMedia). */
export async function waitForAudioSeconds(page: Page, seconds: number) {
  await page.waitForFunction(
    (s) => {
      const start = (window as unknown as { __injectStart?: number }).__injectStart;
      return start !== undefined && performance.now() - start >= s * 1000;
    },
    seconds,
    { timeout: (seconds + 15) * 1000, polling: 50 },
  );
  // Make sure at least one frame rendered after the moment we waited for.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
