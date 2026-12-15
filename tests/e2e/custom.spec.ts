import { expect, test, waitForAudioSeconds } from './fixtures.ts';

// Custom visuals, step 1 (PLAN.md Phase 5): paste a Shadertoy Image shader, it compiles into a scene
// that reads the sound texture; errors point at the user's lines; saved shaders come back on reload.

// Red = low FFT bins from iChannel0 (the kick), green = constant, blue = uBeatPulse.
const SHADER = `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  float fft = texture(iChannel0, vec2(0.02, 0.25)).x;
  fragColor = vec4(fft, 0.6, 0.0, 1.0);
}`;
const BROKEN = `void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  fragColr = vec4(uv, 0.0, 1.0);
}`;

/** Mean linear RGB of the flash limiter's measured output frames over `ms`, plus the max red. */
async function sampleOutput(page: import('@playwright/test').Page, ms: number) {
  return page.evaluate(
    (ms) =>
      new Promise<{ r: number; g: number; b: number; maxR: number; frames: number }>((res) => {
        const L = (window as any).__drop.renderer.limiter;
        const orig = L.measure.bind(L);
        let n = 0, r = 0, g = 0, b = 0, maxR = 0;
        L.measure = (px: Uint8Array, t: number, s: number) => {
          let fr = 0, fg = 0, fb = 0;
          const k = px.length / 4;
          for (let i = 0; i < px.length; i += 4) { fr += px[i]; fg += px[i + 1]; fb += px[i + 2]; }
          fr /= k * 255; fg /= k * 255; fb /= k * 255;
          r += fr; g += fg; b += fb; maxR = Math.max(maxR, fr); n++;
          return orig(px, t, s);
        };
        setTimeout(() => { L.measure = orig; res({ r: r / n, g: g / n, b: b / n, maxR, frames: n }); }, ms);
      }),
    ms,
  );
}

test.describe('custom visuals', () => {
  test.use({ injectWav: '/tests/fixtures/kick128.wav' });

  test('paste a Shadertoy shader: it becomes the live scene and hears the music; survives a reload', async ({ page, consoleErrors }) => {
    await page.goto('/?auto=1');
    await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
    await page.locator('#start-btn').click();
    await expect(page.locator('#start')).toBeHidden();
    await waitForAudioSeconds(page, 2);

    await page.getByRole('button', { name: 'Custom…' }).click();
    await page.getByLabel('Name').fill('fft test');
    await page.getByLabel('Shader source').fill(SHADER);
    await page.getByRole('button', { name: 'Add scene' }).click();
    await expect(page.locator('#custom-errors')).toContainText('"fft test" is live');
    expect(await page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('fft test');

    // Green is the constant 0.6 (sRGB) -> ~0.32 linear; red follows the kick's FFT bins.
    const out = await sampleOutput(page, 2500);
    expect(out.frames).toBeGreaterThan(20);
    expect(out.g).toBeGreaterThan(0.25);
    expect(out.g).toBeLessThan(0.4);
    expect(out.maxR, 'the sound texture reaches the shader').toBeGreaterThan(0.05);
    expect(out.b).toBeLessThan(0.02);

    // Typing in the editor must not trigger shortcuts (e.g. "b" = blackout, "1" = scene 1).
    await page.getByLabel('Shader source').press('End');
    await page.getByLabel('Shader source').type(' b1 ');
    expect(await page.evaluate(() => (window as any).__drop.renderer.blackout)).toBe(false);
    expect(await page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('fft test');

    await page.reload();
    await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
    await page.locator('#start-btn').click();
    await expect(page.locator('#start')).toBeHidden();
    const names = await page.evaluate(() => (window as any).__drop.renderer.scenes.map((s: { name: string }) => s.name));
    expect(names).toEqual(['shapes', 'tunnel', 'camera', 'fft test']);
    await page.keyboard.press('3');
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('fft test');
    expect(consoleErrors).toEqual([]);
  });

  test('compile errors point at the user line; nothing is added', async ({ page, consoleErrors }) => {
    await page.goto('/?auto=1');
    await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
    await page.locator('#start-btn').click();
    await expect(page.locator('#start')).toBeHidden();
    await page.keyboard.press('c');
    await page.getByLabel('Shader source').fill(BROKEN);
    await page.getByRole('button', { name: 'Add scene' }).click();
    await expect(page.locator('#custom-errors')).toContainText('Line 3:');
    await expect(page.locator('#custom-errors')).toContainText('fragColr');
    expect(await page.evaluate(() => (window as any).__drop.renderer.scenes.length)).toBe(3);

    await page.getByLabel('Shader source').fill('void foo() {}');
    await page.getByRole('button', { name: 'Add scene' }).click();
    await expect(page.locator('#custom-errors')).toContainText('No mainImage');
    expect(consoleErrors).toEqual([]);
  });
});
