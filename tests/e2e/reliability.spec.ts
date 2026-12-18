import type { Page } from '@playwright/test';
import { expect, test, waitForAudioSeconds } from './fixtures.ts';

// Stage reliability (PLAN.md Phase 9, items 5-7): the output survives a lost WebGL context, audio and device
// trouble shows a plain message that clears on recovery, and switching back to a scene compiles nothing.
test.setTimeout(90_000);

const frames = (page: Page, n = 6) =>
  page.evaluate((n) => new Promise<void>((r) => {
    let k = 0;
    const tick = () => (++k >= n ? r() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);

/** Lose (and optionally restore) the renderer's WebGL context with WEBGL_lose_context. */
const loseContext = (page: Page, restore: boolean) =>
  page.evaluate(async (restore) => {
    const d = (window as any).__drop;
    // Kept: a lost context hands out no extensions.
    const w = window as any;
    const ext = (w.__loseExt ??= (d.renderer.canvas.getContext('webgl2') as WebGL2RenderingContext).getExtension('WEBGL_lose_context')!);
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 300));
    const lost = d.renderer.contextLost as boolean;
    if (restore) ext.restoreContext();
    return lost;
  }, restore);

/** Count the frames the flash limiter measures over `ms`, and their peak mean luminance. */
const measured = (page: Page, ms: number) =>
  page.evaluate((ms) => new Promise<{ n: number; lum: number }>((res) => {
    const L = (window as any).__drop.renderer.limiter;
    const orig = L.measure.bind(L);
    let n = 0, lum = 0;
    L.measure = (...a: unknown[]) => {
      const out = orig(...a);
      n++;
      lum = Math.max(lum, L.meanLuminance);
      return out;
    };
    setTimeout(() => { L.measure = orig; res({ n, lum }); }, ms);
  }), ms);

test('WebGL context loss: status while lost, frames render again after restore', async ({ page, consoleErrors }) => {
  await page.goto('/?demo=128&scene=tunnel');
  await frames(page);
  expect((await measured(page, 500)).n).toBeGreaterThan(5);

  expect(await loseContext(page, false)).toBe(true);
  await expect(page.locator('#error')).toContainText('Graphics reset');
  expect((await measured(page, 400)).n, 'nothing draws while lost').toBe(0);

  await page.evaluate(() => (window as any).__loseExt.restoreContext());
  await expect(page.locator('#error')).toBeEmpty();
  const after = await measured(page, 1000);
  expect(after.n, 'the flash limiter measures again').toBeGreaterThan(10);
  expect(after.lum, 'and the output is not black').toBeGreaterThan(0.005);
  const s = await page.evaluate(() => {
    const r = (window as any).__drop.renderer;
    return { lost: r.contextLost, scene: r.sceneName, calls: r.stats.calls };
  });
  expect(s).toEqual({ lost: false, scene: 'tunnel', calls: expect.any(Number) });
  expect(s.calls).toBeGreaterThan(0);
  expect(consoleErrors).toEqual([]);
});

test('a custom shader showing at two context losses gives way to a built-in scene', async ({ page, consoleErrors }) => {
  await page.goto('/');
  await page.locator('#start-btn').click(); // Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.getByRole('button', { name: 'Custom…' }).click();
  await page.getByLabel('Name').fill('gpu hog');
  await page.getByLabel('Shader source').fill('void mainImage(out vec4 c, in vec2 p) { c = vec4(0.2, 0.6, 0.9, 1.0); }');
  await page.getByRole('button', { name: 'Add scene' }).click();
  await expect(page.locator('#custom-errors')).toContainText('"gpu hog" is live');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('t'); // manual: custom shaders
  await expect.poll(() => page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('gpu hog');

  await loseContext(page, true);
  await frames(page);
  expect(await page.evaluate(() => (window as any).__drop.renderer.sceneName), 'one loss: keep it').toBe('gpu hog');
  await loseContext(page, true);
  await frames(page);
  expect(await page.evaluate(() => (window as any).__drop.renderer.sceneName)).toBe('shapes');
  await expect(page.locator('#error')).toContainText('Custom shader "gpu hog" lost the graphics twice: switched to shapes');
  expect(await page.evaluate(() => (window as any).__drop.manual.deck.mode), 'the deck follows').toBe('shapes');
  expect((await measured(page, 600)).n).toBeGreaterThan(5);
  expect(consoleErrors).toEqual([]);
});

test('switching back to a scene reuses its compiled programs', async ({ page, consoleErrors }) => {
  await page.goto('/?demo=128&scene=shapes');
  await frames(page);
  const programs = () => page.evaluate(() => (window as any).__drop.renderer.stats.programs as number);
  const pick = async (name: string) => {
    await page.evaluate((n) => (window as any).__drop.renderer.setSceneByName(n), name);
    await frames(page, 3);
  };
  await pick('tunnel');
  const both = await programs();
  const ids = await page.evaluate(() => (window as any).__drop.renderer.gl.info.programs.map((p: { id: number }) => p.id));
  await pick('shapes');
  await pick('tunnel');
  await pick('shapes');
  expect(await programs()).toBe(both);
  expect(await page.evaluate(() => (window as any).__drop.renderer.gl.info.programs.map((p: { id: number }) => p.id))).toEqual(ids);
  expect(consoleErrors).toEqual([]);
});

test.describe('audio and device loss', () => {
  test.use({ injectWav: '/tests/fixtures/kick128.wav' });

  test('suspended context, lost input, crashed analyzer: each says so and clears on recovery', async ({ page, consoleErrors }) => {
    await page.goto('/?auto=1');
    await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
    await page.locator('#start-btn').click();
    await expect(page.locator('#start')).toBeHidden();
    await waitForAudioSeconds(page, 1);
    // Every message the line shows, in order.
    await page.evaluate(() => {
      const el = document.getElementById('error')!;
      (window as any).__messages = [];
      new MutationObserver(() => el.textContent && (window as any).__messages.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    });
    const messages = () => page.evaluate(() => (window as any).__messages as string[]);

    // The system suspends the context: resumed by itself.
    await page.evaluate(() => (window as any).__drop.input.ctx.suspend());
    await expect.poll(() => page.evaluate(() => (window as any).__drop.input.ctx.state)).toBe('running');
    await expect(page.locator('#error')).toBeEmpty();
    expect((await messages()).some((m) => m.includes('Audio paused'))).toBe(true);

    // The interface is unplugged: a message until it is back, then it is re-opened.
    await page.evaluate(() => {
      const md = navigator.mediaDevices as any;
      md.__devices = [];
      md.enumerateDevices = async () => md.__devices;
      (window as any).__drop.input.micTrack.dispatchEvent(new Event('ended'));
    });
    await expect(page.locator('#error')).toContainText('disconnected: plug it back in');
    await page.waitForTimeout(300);
    await expect(page.locator('#error'), 'one message, no spam').toContainText('disconnected');
    const before = await page.evaluate(() => (window as any).__drop.input.micTrack);
    await page.evaluate(() => {
      const md = navigator.mediaDevices as any;
      md.__devices = [{ kind: 'audioinput', deviceId: (window as any).__drop.input.activeDeviceId, label: '', groupId: '' }];
      md.dispatchEvent(new Event('devicechange'));
    });
    await expect(page.locator('#error')).toBeEmpty();
    expect(await page.evaluate((t) => (window as any).__drop.input.micTrack !== t, before)).toBe(true);

    // The analyzer crashes: rebuilt, and the analysis runs again.
    await page.evaluate(() => (window as any).__drop.input.node.dispatchEvent(new Event('processorerror')));
    const t0 = await page.evaluate(() => (window as any).__drop.musicState.time as number);
    await expect(page.locator('#error')).toBeEmpty();
    await expect.poll(() => page.evaluate(() => (window as any).__drop.musicState.time as number)).toBeGreaterThan(t0 + 0.5);
    const all = await messages();
    expect(all.filter((m) => m.includes('disconnected')).length, 'one message per state').toBe(1);
    expect(all.some((m) => m.includes('Audio analysis crashed'))).toBe(true);
    expect(consoleErrors).toEqual([]);
  });
});

test('camera unplugged: a message, and it comes back on devicechange', async ({ page, consoleErrors }) => {
  await page.addInitScript(() => {
    const md = navigator.mediaDevices;
    const prev = md.getUserMedia.bind(md);
    md.getUserMedia = async (c?: MediaStreamConstraints) => {
      if (!c?.video) return prev(c);
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const g = canvas.getContext('2d')!;
      const draw = () => {
        g.fillStyle = `hsl(${(performance.now() / 10) % 360} 60% 50%)`;
        g.fillRect(0, 0, 320, 180);
        requestAnimationFrame(draw);
      };
      draw();
      return canvas.captureStream(30);
    };
  });
  await page.goto('/');
  await page.locator('#start-btn').click(); // Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE', key: 'e', bubbles: true }));
  });
  const cam = () => page.evaluate(() => (window as any).__drop.camera.status as string);
  await expect.poll(cam).toBe('on');

  await page.evaluate(() => (window as any).__drop.camera.stream.getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await expect(page.locator('#error')).toContainText('Camera disconnected');
  expect(await cam()).toBe('error');

  await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
  await expect.poll(cam).toBe('on');
  await expect(page.locator('#error')).toBeEmpty();
  expect(consoleErrors).toEqual([]);
});
