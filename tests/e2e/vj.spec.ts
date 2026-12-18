import type { Page } from '@playwright/test';
import { fakeMidi } from './fake-midi.ts';
import { expect, test } from './fixtures.ts';

// Manual VJ features (PLAN.md Phase 9): instant blackout / whiteout, momentary FX, Esc panic, the cue bank,
// palette lock, the HUD flags and phrase counter, Shift through MIDI bindings and MIDI clock in.
test.setTimeout(60_000);

/** Key events dispatched in the page (their timing doesn't go through the test runner). */
const key = (page: Page, type: 'keydown' | 'keyup', code: string, k: string, shiftKey = false) =>
  page.evaluate(([type, code, k, shiftKey]) => window.dispatchEvent(new KeyboardEvent(type as string, { code: code as string, key: k as string, shiftKey: shiftKey as boolean, bubbles: true })), [type, code, k, shiftKey] as const);
async function press(page: Page, code: string, k: string, shift = false) {
  await key(page, 'keydown', code, k, shift);
  await key(page, 'keyup', code, k, shift);
}
const send = (page: Page, bytes: number[]) => page.evaluate((b) => (window as any).__midi.send(b), bytes);
const lum = (page: Page) => page.evaluate(() => (window as any).__drop.renderer.limiter.meanLuminance as number);
const state = (page: Page) =>
  page.evaluate(() => {
    const d = (window as any).__drop;
    const r = d.renderer;
    return {
      blackout: r.blackout as boolean, whiteout: r.whiteout as boolean, fx: { ...r.fx } as Record<string, boolean>,
      paletteLocked: r.director.paletteLocked as boolean, palette: r.director.paletteIndex as number, scene: r.sceneName as string,
      variation: r.variationOverride as number | null, hue: r.params.norm('hue') as number, section: d.musicState.section as string,
      manual: d.manual.enabled as boolean, bpm: d.musicState.bpm as number,
    };
  });
/** Shapes' ring-0 rotation (moves every frame while the scene updates and spins). */
const rotation = (page: Page) =>
  page.evaluate(() => (window as any).__drop.renderer.active.scene.children[0].material.uniforms.uRot.value[0] as number);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMidi);
  await page.goto('/');
  await page.locator('#start-btn').click(); // default: Manual, no sound
  await expect(page.locator('#start')).toBeHidden();
  await page.waitForTimeout(300);
});

test('B and N cut to black / white on the very next frame, both ways; trails do not smear the cut', async ({ page, consoleErrors }) => {
  await page.evaluate(() => (window as any).__drop.renderer.params.setNorm('trails', 1));
  await page.waitForTimeout(400);
  const base = await lum(page);
  // Each check reads what the next frame's composite was given (the app's frame callback runs before ours).
  const r = await page.evaluate(async () => {
    const o = (window as any).__drop.renderer.output;
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    const tap = (code: string, key: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
    };
    await frame();
    const before = o.dim;
    tap('KeyB', 'b');
    await frame();
    const black = { dim: o.dim, trail: o.trail };
    tap('KeyB', 'b');
    await frame();
    const back = { dim: o.dim, trail: o.trail };
    tap('KeyN', 'n');
    await frame();
    const white = o.white;
    tap('KeyN', 'n');
    await frame();
    return { before, black, back, white, afterWhite: { white: o.white, trail: o.trail } };
  });
  expect(r.before).toBe(1);
  expect(r.black).toEqual({ dim: 0, trail: 0 });
  expect(r.back).toEqual({ dim: 1, trail: 0 }); // the first frame back keeps nothing of the black
  expect(r.white).toBe(1);
  expect(r.afterWhite).toEqual({ white: 0, trail: 0 }); // nor of the white

  // The measured output (read back a few frames late) agrees. (After a pause: 6 cuts within a second would
  // rightly be damped by the flash limiter.)
  await page.waitForTimeout(1100);
  await press(page, 'KeyN', 'n');
  await expect.poll(() => lum(page), { timeout: 300, intervals: [16] }).toBeGreaterThan(0.95);
  await press(page, 'KeyB', 'b'); // exclusive: blackout turns whiteout off
  expect(await state(page)).toMatchObject({ blackout: true, whiteout: false });
  await expect.poll(() => lum(page), { timeout: 300, intervals: [16] }).toBeLessThan(0.005);
  await press(page, 'KeyB', 'b');
  await expect.poll(() => lum(page), { timeout: 300, intervals: [16] }).toBeLessThan(base + 0.05);
  expect(consoleErrors).toEqual([]);
});

test('whiteout: button and HUD flag, exclusive with blackout, and solid white wins over the strobe', async ({ page }) => {
  const btnW = page.locator('#whiteout-btn');
  const btnB = page.locator('#blackout-btn');
  await btnW.click();
  await expect(btnW).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#hud .flags')).toContainText('WHITEOUT');
  await btnB.click();
  await expect(btnB).toHaveAttribute('aria-pressed', 'true');
  await expect(btnW).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#hud .flags')).toContainText('BLACKOUT');
  await expect(page.locator('#hud .flags')).not.toContainText('WHITEOUT');
  await press(page, 'KeyN', 'n');
  await expect(btnB).toHaveAttribute('aria-pressed', 'false');
  const whites = await page.evaluate(async () => {
    const o = (window as any).__drop.renderer.output;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }));
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => requestAnimationFrame(res));
      seen.push(o.white);
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS', key: 's', bubbles: true }));
    return seen;
  });
  expect(whites.every((w) => w === 1)).toBe(true);
});

test('toggling whiteout faster than 3/s is damped by the flash limiter', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const lim = (window as any).__drop.renderer.limiter;
    let damping = 0, flashes = 0, step = 0, prev = -1, toggles = 0;
    const t0 = performance.now();
    // A toggle every 80 ms (12.5 transitions, ~6 flashes a second), on rendered frames, for 3 s.
    while (performance.now() < t0 + 3000) {
      const t = performance.now() - t0;
      if (t >= toggles * 80) {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: 'n', bubbles: true }));
        toggles++;
      }
      await new Promise((res) => requestAnimationFrame(res));
      const s = lim.stats();
      damping = Math.max(damping, s.damping);
      flashes = Math.max(flashes, s.flashes);
      // Once damped (the last second), each frame moves the measured output far less than a flash would.
      const l = lim.meanLuminance;
      if (t >= 2000 && prev >= 0) step = Math.max(step, Math.abs(l - prev));
      prev = l;
    }
    return { damping, flashes, step, toggles };
  });
  expect(r.toggles).toBeGreaterThanOrEqual(30);
  expect(r.damping).toBe(1);
  expect(r.flashes).toBeLessThanOrEqual(3);
  expect(r.step).toBeLessThan(0.1); // WCAG's general-flash threshold is a 10% luminance change
});

test('momentary FX: Z freezes the scene, V trails, G glitch and I invert while held; HUD shows them', async ({ page }) => {
  await press(page, 'Period', '.');
  await press(page, 'Period', '.'); // a steady spin, so the shapes move every frame
  await key(page, 'keydown', 'KeyZ', 'z');
  await expect(page.locator('#hud .flags')).toContainText('FREEZE');
  const a = await rotation(page);
  await page.waitForTimeout(400);
  expect(await rotation(page)).toBe(a);
  await key(page, 'keyup', 'KeyZ', 'z');
  await page.waitForTimeout(200);
  expect(await rotation(page)).not.toBe(a);
  await expect(page.locator('#hud .flags')).not.toContainText('FREEZE');

  await key(page, 'keydown', 'KeyV', 'v');
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as any).__drop.renderer.output.trail as number)).toBeGreaterThan(0.5);
  await key(page, 'keyup', 'KeyV', 'v');
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as any).__drop.renderer.output.trail as number)).toBe(0);

  await key(page, 'keydown', 'KeyG', 'g');
  await expect(page.locator('#hud .flags')).toContainText('GLITCH');
  await key(page, 'keyup', 'KeyG', 'g');

  const dark = await lum(page);
  await key(page, 'keydown', 'KeyI', 'i');
  await expect(page.locator('#hud .flags')).toContainText('INVERT');
  await expect.poll(() => lum(page), { timeout: 1000 }).toBeGreaterThan(dark + 0.3); // a dark scene comes out light
  await key(page, 'keyup', 'KeyI', 'i');
  expect((await state(page)).fx).toEqual({ freeze: false, glitch: false, trails: false, invert: false });
});

test('a blur releases keyboard-held FX, but not FX held by a MIDI pad', async ({ page }) => {
  await press(page, 'KeyK', 'k');
  await press(page, 'KeyG', 'g');
  await send(page, [0x90, 50, 100]);
  await send(page, [0x80, 50, 0]); // learned: the pad is G
  await key(page, 'keydown', 'KeyZ', 'z'); // keyboard
  await send(page, [0x90, 50, 100]); // pad
  expect((await state(page)).fx).toMatchObject({ freeze: true, glitch: true });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(50);
  expect((await state(page)).fx).toMatchObject({ freeze: false, glitch: true });
  await send(page, [0x80, 50, 0]);
  expect((await state(page)).fx.glitch).toBe(false);
});

test('Esc: blackout, FX, palette lock, a held build and the mix all back to clean; the show goes on', async ({ page }) => {
  await press(page, 'KeyW', 'w');
  await press(page, 'KeyB', 'b');
  await press(page, 'KeyP', 'p');
  await key(page, 'keydown', 'KeyZ', 'z');
  await page.evaluate(() => (window as any).__drop.renderer.params.setNorm('hue', 0.5));
  await key(page, 'keydown', 'Space', ' ');
  await page.waitForTimeout(1200);
  expect((await state(page)).section).toBe('build');
  await expect(page.locator('#hud .flags')).toContainText('PALETTE LOCK');

  await press(page, 'Escape', 'Escape');
  // musicState is per-frame: in manual the analyzer writes its own section between frames, the performer's wins each frame.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const s = await state(page);
  expect(s).toMatchObject({ blackout: false, whiteout: false, paletteLocked: false, hue: 0, section: 'calm', manual: true, scene: 'tunnel' });
  expect(s.fx).toEqual({ freeze: false, glitch: false, trails: false, invert: false });
  await key(page, 'keyup', 'Space', ' '); // the cancelled hold's release does not drop
  await page.waitForTimeout(700);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect((await state(page)).section).toBe('calm');
  await expect(page.locator('#start')).toBeHidden();
  await expect(page.locator('#hud .flags')).not.toContainText('BLACKOUT');
});

test('cue bank: ` then 3 saves the look, Shift+3 recalls it, and it survives a reload', async ({ page }) => {
  await press(page, 'KeyW', 'w');
  await press(page, 'Digit5', '5');
  await page.evaluate(() => (window as any).__drop.renderer.params.setNorm('hue', 0.25));
  const saved = await state(page);
  await press(page, 'Backquote', '`');
  await expect(page.locator('#hud .flags')).toContainText('SAVE CUE: 1-9');
  await press(page, 'Digit3', '3');
  await expect(page.locator('#hud .flags')).toContainText('CUE 3 SAVED');
  expect((await state(page)).variation).toBe(4); // the digit saved; it did not pick a look

  await press(page, 'KeyQ', 'q');
  await page.evaluate(() => (window as any).__drop.renderer.params.resetAll());
  await press(page, 'Digit3', '#', true);
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ scene: 'tunnel', variation: 4, hue: 0.25, palette: saved.palette });
  await press(page, 'Digit7', '&', true);
  await expect(page.locator('#hud .flags')).toContainText('CUE 7 EMPTY');

  await page.reload();
  await page.locator('#start-btn').click();
  await expect(page.locator('#start')).toBeHidden();
  await press(page, 'Digit3', '#', true);
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ scene: 'tunnel', variation: 4, hue: 0.25 });
});

test('P locks the palette through a drop; the HUD counts phrases once there is a tempo', async ({ page }) => {
  await press(page, 'KeyP', 'p');
  const before = (await state(page)).palette;
  await key(page, 'keydown', 'Space', ' ');
  await page.waitForTimeout(500);
  await key(page, 'keyup', 'Space', ' ');
  await page.waitForTimeout(700);
  expect((await state(page)).section).toBe('drop');
  expect((await state(page)).palette).toBe(before);

  await expect(page.locator('#hud .flags')).not.toContainText('PHRASE');
  for (let i = 0; i < 4; i++) {
    await press(page, 'Space', ' ');
    await page.waitForTimeout(469);
  }
  await expect(page.locator('#hud .flags')).toContainText(/PHRASE \d+ · BAR [1-8]\/8/);
});

test('MIDI keeps Shift: a pad learned as Shift+Tab switches to auto', async ({ page }) => {
  await press(page, 'KeyK', 'k');
  await key(page, 'keydown', 'ShiftLeft', 'Shift', true); // Shift alone is not the key
  await key(page, 'keydown', 'Tab', 'Tab', true);
  await key(page, 'keyup', 'Tab', 'Tab', true);
  await key(page, 'keyup', 'ShiftLeft', 'Shift');
  await expect(page.locator('#hud .flags')).toContainText('hit a pad for Shift+Tab');
  await send(page, [0x90, 60, 100]);
  await send(page, [0x80, 60, 0]);
  expect((await state(page)).manual).toBe(true); // the learning press does nothing
  await send(page, [0x90, 60, 100]);
  await send(page, [0x80, 60, 0]);
  await expect(page.locator('#hud .mode')).toHaveText('AUTO');
});

test('MIDI clock in: Start + 24 PPQN ticks at 140 BPM set the manual beat clock', async ({ page }) => {
  await page.getByRole('button', { name: 'MIDI', exact: true }).click(); // start Web MIDI
  await expect(page.locator('#midi')).toContainText('Connected: Fake Pads');
  await page.evaluate(async () => {
    const midi = (window as any).__midi;
    midi.send([0xfa]);
    const p = 60000 / 140 / 24;
    const t0 = performance.now();
    for (let i = 0; i < 24 * 6; i++) {
      while (performance.now() < t0 + i * p) await new Promise((r) => setTimeout(r, 1));
      midi.send([0xf8], t0 + i * p); // Web MIDI stamps each message; page timers here run late in bunches
    }
  });
  const s = await state(page);
  expect(Math.abs(s.bpm - 140)).toBeLessThan(0.5);
  await expect(page.locator('#hud .flags')).toContainText('MIDI CLOCK');
  await expect(page.locator('#hud .bpm')).toContainText('140');
  await page.waitForTimeout(700); // the clock went away: the tempo stays, the flag goes
  await expect(page.locator('#hud .flags')).not.toContainText('MIDI CLOCK');
  expect(Math.abs((await state(page)).bpm - 140)).toBeLessThan(0.5);
});
