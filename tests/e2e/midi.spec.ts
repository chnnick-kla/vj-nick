import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// MIDI mapping (K / the MIDI button) with a fake controller: window.__midi.send([status, data1, data2]).
test.setTimeout(60_000);

function fakeMidi() {
  const listeners: { onmidimessage: ((e: unknown) => void) | null; name: string; state: string; type: string } = {
    onmidimessage: null, name: 'Fake Pads', state: 'connected', type: 'input',
  };
  const access = { inputs: new Map([['1', listeners]]), outputs: new Map(), onstatechange: null as null | ((e: unknown) => void) };
  (navigator as any).requestMIDIAccess = async () => access;
  (window as any).__midi = {
    send: (bytes: number[]) => listeners.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp: performance.now() }),
    unplug: () => {
      listeners.state = 'disconnected';
      access.onstatechange?.({ port: listeners });
    },
  };
}

const send = (page: Page, bytes: number[]) => page.evaluate((b) => (window as any).__midi.send(b), bytes);
const press = (page: Page, code: string, key: string) =>
  page.evaluate(([code, key]) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
  }, [code, key]);
const st = (page: Page) =>
  page.evaluate(() => {
    const d = (window as any).__drop;
    return { scene: d.renderer.sceneName as string, section: d.musicState.section as string, beat: d.musicState.beatIndex as number };
  });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMidi);
  await page.goto('/');
  await page.getByRole('button', { name: 'Visuals only' }).click();
});

async function learn(page: Page, code: string, key: string, note: number) {
  await press(page, 'KeyK', 'k');
  await press(page, code, key);
  await send(page, [0x90, note, 100]);
  await send(page, [0x80, note, 0]);
}

test('learn a pad for W: the pad then switches to the tunnel; the learning press itself does nothing', async ({ page, consoleErrors }) => {
  await press(page, 'KeyK', 'k');
  await expect(page.locator('#hud .flags')).toContainText('MIDI LEARN: press a key');
  await press(page, 'KeyW', 'w');
  expect((await st(page)).scene).toBe('shapes'); // the key was captured, not played
  await expect(page.locator('#hud .flags')).toContainText('hit a pad for W');
  await send(page, [0x99, 36, 100]); // note on, channel 10
  await send(page, [0x89, 36, 0]);
  expect((await st(page)).scene).toBe('shapes');
  await send(page, [0x99, 36, 100]);
  await page.waitForTimeout(100);
  expect((await st(page)).scene).toBe('tunnel');
  await page.getByRole('button', { name: 'MIDI', exact: true }).click();
  await expect(page.locator('#midi')).toContainText('Note 36 ch 10 → W');
  await expect(page.locator('#midi')).toContainText('Connected: Fake Pads');
  expect(consoleErrors).toEqual([]);
});

test('a pad on Space: hold builds, release drops', async ({ page }) => {
  await learn(page, 'Space', ' ', 40);
  await send(page, [0x90, 40, 100]);
  await page.waitForTimeout(1200);
  expect((await st(page)).section).toBe('build');
  await send(page, [0x90, 40, 0]); // note on with velocity 0 = release
  await page.waitForTimeout(700);
  expect((await st(page)).section).toBe('drop');
});

test('live mode: each pad hit is one beat', async ({ page }) => {
  await press(page, 'KeyL', 'l');
  await learn(page, 'Space', ' ', 41);
  await page.waitForTimeout(200); // let a frame write the live clock before reading the count
  const a = (await st(page)).beat;
  for (let i = 0; i < 3; i++) {
    await send(page, [0x90, 41, 100]);
    await send(page, [0x80, 41, 0]);
  }
  await page.waitForTimeout(100);
  expect((await st(page)).beat - a).toBe(3);
});

test('unplugging mid-hold releases it (no stuck build); mappings survive a reload', async ({ page }) => {
  await learn(page, 'Space', ' ', 42);
  await send(page, [0x90, 42, 100]);
  await page.waitForTimeout(800);
  expect((await st(page)).section).toBe('build');
  await page.evaluate(() => (window as any).__midi.unplug());
  await page.waitForTimeout(700);
  expect((await st(page)).section).toBe('drop'); // the release arrived: the build dropped
  await page.reload();
  await page.getByRole('button', { name: 'Visuals only' }).click();
  await page.getByRole('button', { name: 'MIDI', exact: true }).click();
  await expect(page.locator('#midi')).toContainText('Note 42 ch 1 → Space');
});

test('Esc cancels learn', async ({ page }) => {
  await press(page, 'KeyK', 'k');
  await press(page, 'Escape', 'Escape');
  await expect(page.locator('#hud .flags')).not.toContainText('MIDI LEARN');
  await press(page, 'KeyW', 'w');
  expect((await st(page)).scene).toBe('tunnel'); // keys play again
});
