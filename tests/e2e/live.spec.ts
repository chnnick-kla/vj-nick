import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// Live mode (L, or ?live=1): no beat clock; each Space press is one hit, each S press one flash.
test.setTimeout(60_000);

const st = (page: Page) =>
  page.evaluate(() => {
    const d = (window as any).__drop;
    const m = d.musicState;
    return { pulse: m.beatPulse as number, beat: m.beatIndex as number, section: m.section as string, flashes: d.renderer.strobe.flashes.length as number, live: d.manual.performer.live as boolean };
  });
const key = (page: Page, type: string, code: string, k: string) =>
  page.evaluate(([type, code, k]) => window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true })), [type, code, k]);

test.beforeEach(async ({ page }) => {
  await page.goto('/?live=1');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.waitForTimeout(300);
});

test('starts in live mode, nothing moving on its own', async ({ page, consoleErrors }) => {
  await expect(page.locator('#hud .mode')).toHaveText('LIVE');
  await expect(page.locator('#hud .bpm')).toHaveText('NO CLOCK');
  const s = await st(page);
  expect(s.live).toBe(true);
  expect(s.pulse).toBe(0);
  expect(consoleErrors).toEqual([]);
});

test('a press shows on the very next frame, plays out once, then rests', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const d = (window as any).__drop;
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    await frame(); // line up with a frame boundary
    const before = d.musicState.beatIndex;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    await frame();
    const next = { beat: d.musicState.beatIndex - before, pulse: d.musicState.beatPulse };
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true }));
    // rest: sample for 2 s after the pulse has played out
    await new Promise((res) => setTimeout(res, 600));
    let maxRest = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 2000) {
      await frame();
      maxRest = Math.max(maxRest, d.musicState.beatPulse);
    }
    return { next, maxRest, beatsLater: d.musicState.beatIndex - before };
  });
  expect(r.next.beat).toBe(1);
  expect(r.next.pulse).toBeGreaterThan(0.5);
  expect(r.maxRest).toBeLessThan(0.01);
  expect(r.beatsLater).toBe(1); // no beats of its own
});

test('uncapped (default): every S press flashes, even 10 a second', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const d = (window as any).__drop;
    const strobe = d.renderer.strobe;
    let flashes = 0;
    const push = strobe.flashes.push.bind(strobe.flashes);
    strobe.flashes.push = (...a: number[]) => ((flashes += a.length), push(...a));
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
      await frame();
      await frame();
    }
    return { flashes, seconds: (performance.now() - t0) / 1000 };
  });
  expect(r.flashes).toBe(10);
  expect(r.seconds).toBeLessThan(1.5); // i.e. well past 3 a second
});

test('S is one flash right away; with ?safe=1 mashing it stays within 3 flashes/s', async ({ page }) => {
  await page.goto('/?live=1&safe=1');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.waitForTimeout(300);
  const one = await page.evaluate(async () => {
    const d = (window as any).__drop;
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    await frame();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
    await frame();
    const now = d.renderer.strobe.flashes.length;
    await new Promise((res) => setTimeout(res, 300));
    return { now, after: d.renderer.strobe.flashes.length };
  });
  expect(one.now).toBe(1);
  expect(one.after).toBe(1);
  const maxSeen = await page.evaluate(async () => {
    const d = (window as any).__drop;
    let max = 0;
    for (let i = 0; i < 40; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
      await new Promise((res) => setTimeout(res, 70));
      max = Math.max(max, d.renderer.strobe.flashes.length);
    }
    return max;
  });
  expect(maxSeen).toBeLessThanOrEqual(3);
});

test('hold builds, release drops on the next frame', async ({ page }, info) => {
  await key(page, 'keydown', 'Space', ' ');
  await page.waitForTimeout(2500);
  expect((await st(page)).section).toBe('build');
  await page.screenshot({ path: info.outputPath('live-build.png') });
  const section = await page.evaluate(async () => {
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true }));
    await new Promise((res) => requestAnimationFrame(res));
    return (window as any).__drop.musicState.section;
  });
  expect(section).toBe('drop');
  await page.screenshot({ path: info.outputPath('live-drop.png') });
});

test('finger drumming at 8 presses/s: the measured output stays within 3 flashes/s', async ({ page }) => {
  const max = await page.evaluate(async () => {
    const d = (window as any).__drop;
    let m = 0;
    for (let i = 0; i < 32; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
      await new Promise((res) => setTimeout(res, 30));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true }));
      await new Promise((res) => setTimeout(res, 95));
      const s = d.renderer.limiter.stats();
      m = Math.max(m, s.flashes, s.redFlashes);
    }
    return m;
  });
  expect(max).toBeLessThanOrEqual(3);
});

test('L goes back to the beat clock (and Shift+Tab still goes to auto)', async ({ page }) => {
  await key(page, 'keydown', 'KeyL', 'l');
  await key(page, 'keyup', 'KeyL', 'l');
  await expect(page.locator('#hud .mode')).toHaveText('MANUAL');
  await expect(page.locator('#mode-btn')).toHaveText('Manual');
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', key: 'Tab', shiftKey: true, bubbles: true })));
  await expect(page.locator('#hud .mode')).toHaveText('AUTO');
});

test('strobe works on a blacked-out screen (B, then S)', async ({ page }) => {
  await key(page, 'keydown', 'KeyB', 'b');
  await key(page, 'keyup', 'KeyB', 'b');
  await page.waitForTimeout(600);
  // What each frame's composite was given (deterministic, unlike the readback, which can miss a 50 ms flash).
  const r = await page.evaluate(async () => {
    const d = (window as any).__drop;
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    const o = d.renderer.output;
    const black = o.dim * Math.max(o.sceneDim, o.overlay);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
    let flash = 0, sceneDuringFlash = 1;
    for (let i = 0; i < 6; i++) {
      await frame();
      if (o.overlay > 0) {
        flash = Math.max(flash, o.overlay * o.dim);
        sceneDuringFlash = Math.min(sceneDuringFlash, o.sceneDim);
      }
    }
    await new Promise((res) => setTimeout(res, 300));
    return { black, flash, sceneDuringFlash, after: o.dim * Math.max(o.sceneDim, o.overlay), blackout: d.renderer.blackout };
  });
  expect(r.blackout).toBe(true);
  expect(r.black).toBeLessThan(0.01);
  expect(r.flash).toBe(1); // the flash at full strength through the blackout
  expect(r.sceneDuringFlash).toBeLessThan(0.01); // the scene stays black under it
  expect(r.after).toBeLessThan(0.01); // and it's black again after
});

/** Shapes' ring-0 rotation and the mix's spin target, a few frames apart. */
const rotation = (page: Page) =>
  page.evaluate(() => (window as any).__drop.renderer.active.scene.children[0].material.uniforms.uRot.value[0] as number);

test('at rest the shapes hold still; , and . spin them either way and back to still', async ({ page }) => {
  await page.waitForTimeout(800); // the flow has faded out
  const a = await rotation(page);
  await page.waitForTimeout(1000);
  expect(Math.abs((await rotation(page)) - a)).toBeLessThan(1e-4);

  await key(page, 'keydown', 'Period', '.');
  await key(page, 'keydown', 'Period', '.');
  await expect(page.locator('#hud')).toContainText('Spin +4 rpm');
  const b = await rotation(page);
  await page.waitForTimeout(1000);
  const turned = (await rotation(page)) - b; // 4 rpm = 0.42 rad/s
  expect(turned).toBeGreaterThan(0.3);

  for (let i = 0; i < 4; i++) await key(page, 'keydown', 'Comma', ',');
  await expect(page.locator('#hud')).toContainText('Spin −4 rpm');
  const c = await rotation(page);
  await page.waitForTimeout(1000);
  expect((await rotation(page)) - c).toBeLessThan(-0.3);

  await key(page, 'keydown', 'Period', '.');
  await key(page, 'keydown', 'Period', '.');
  await page.waitForTimeout(300);
  const d = await rotation(page);
  await page.waitForTimeout(1000);
  expect(Math.abs((await rotation(page)) - d)).toBeLessThan(1e-4);
  await expect(page.locator('#hud')).not.toContainText('Spin');
});

test('a held build brings the motion back; it settles still again after', async ({ page }) => {
  await page.waitForTimeout(800);
  await key(page, 'keydown', 'Space', ' ');
  await page.waitForTimeout(400);
  const a = await rotation(page);
  await page.waitForTimeout(600);
  expect(Math.abs((await rotation(page)) - a)).toBeGreaterThan(0.05); // building: drift is back
  await key(page, 'keyup', 'Space', ' ');
  expect((await st(page)).section).toBe('drop');
});
