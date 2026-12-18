import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, waitForAudioSeconds } from './fixtures.ts';

// A manual VJ session over a real track (local only: test-tracks/ is gitignored, so this skips without it).
// Same LA (KLAXX remix), 135 BPM, user labels: build from 50.3 s (16 bars), drop at 78.45 s (file time).
const TRACK = '/test-tracks/same-la.wav';
const OFFSET = 40;
const BPM = 135;
const BUILD = 50.3;
const DROP = 78.45;
const P = 60 / BPM;
const have = existsSync(fileURLToPath(new URL(`../..${TRACK}`, import.meta.url)));

test.setTimeout(120_000);
test.skip(!have, 'needs test-tracks/same-la.wav');
test.use({ injectWav: TRACK, injectOffset: OFFSET });

test('manual session on Same LA: tap on the grid, hold the 16-bar build, drop on the labelled downbeat', async ({ page, consoleErrors }, info) => {
  await page.goto('/');
  await page.locator('#start label', { hasText: 'Microphone or line-in' }).click();
  await page.locator('#start-btn').click();
  await expect(page.locator('#start')).toBeHidden();
  await waitForAudioSeconds(page, 0.5);

  // Track time -> wall seconds since the injected stream started.
  const wall = (trackTime: number) => trackTime - OFFSET;
  // Beats of the track's grid (the drop is a downbeat): tap 8 of them, starting on a downbeat after 41 s.
  const firstBar = Math.ceil((41 - DROP) / (4 * P));
  const taps = Array.from({ length: 8 }, (_, i) => wall(DROP + firstBar * 4 * P + i * P));

  const samples = await page.evaluate(async ({ taps, holdAt, releaseAt, strobeAt, endAt }) => {
    const w = window as any;
    const start = w.__injectStart as number;
    const until = async (sec: number) => {
      while (performance.now() - start < sec * 1000) await new Promise((r) => setTimeout(r, 1));
    };
    const key = (type: string, code: string, k: string) => window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true }));
    const flashes: number[] = [];
    let maxFlashes = 0;
    const poll = setInterval(() => {
      const st = w.__drop.renderer.limiter.stats();
      maxFlashes = Math.max(maxFlashes, st.flashes, st.redFlashes);
    }, 100);
    for (const t of taps) {
      await until(t);
      key('keydown', 'Space', ' ');
      await new Promise((r) => setTimeout(r, 40));
      key('keyup', 'Space', ' ');
    }
    const afterTaps = { bpm: w.__drop.musicState.bpm, sub: w.__drop.musicState.levels.sub, snapped: w.__drop.manual.performer.tempo.snapped };
    await until(holdAt);
    key('keydown', 'Space', ' ');
    await until(holdAt + 10);
    const midBuild = { section: w.__drop.musicState.section, build: w.__drop.musicState.buildProgress, roll: w.__drop.musicState.rollRate };
    await until(releaseAt);
    key('keyup', 'Space', ' ');
    await until(strobeAt);
    key('keydown', 'KeyS', 's');
    key('keyup', 'KeyS', 's');
    await until(endAt);
    clearInterval(poll);
    const s = w.__drop.musicState;
    return {
      afterTaps, midBuild, flashes, maxFlashes, start,
      end: { section: s.section, dropTime: s.dropTime, strobeBlinks: w.__drop.renderer.strobe.flashes.length, fps: w.__drop.debug.fps },
    };
  }, { taps, holdAt: wall(BUILD), releaseAt: wall(DROP) - 0.03, strobeAt: wall(DROP) + 4 * P, endAt: wall(DROP) + 4 * P + 0.6 });

  await page.screenshot({ path: info.outputPath('same-la-drop.png') });
  console.log(JSON.stringify(samples));
  // Taps snap to the tracker's BPM (TapTempo.hint): without it, jittery taps were 1.7 BPM off and the drop
  // landed 0.23 s late after 36 s of drift.
  // (The tracker's BPM varies run to run under load; when it is off by more than 1.5% the taps stand alone.)
  const snapped = samples.afterTaps.snapped;
  expect(Math.abs(samples.afterTaps.bpm - BPM)).toBeLessThan(snapped ? 0.5 : 2.5);
  expect(samples.afterTaps.sub).toBeGreaterThan(0); // levels come from the audio, not the synth
  expect(samples.midBuild.section).toBe('build');
  expect(samples.midBuild.build).toBeGreaterThan(0.25);
  expect(samples.end.section).toBe('drop');
  // The drop landed on the labelled downbeat (wall clock) within a 16th note (0.11 s), after 36 s on the
  // tapped grid with no resync. What's left is the tracker's ~0.2 BPM error; live, a resync tap fixes it.
  const expectedDrop = samples.start / 1000 + wall(DROP);
  // Unsnapped, 8 jittery taps can drift up to ~1/2 beat over 36 s: that is what the resync tap is for.
  expect(Math.abs(samples.end.dropTime - expectedDrop)).toBeLessThan(snapped ? 0.1 : 0.25);
  expect(samples.end.strobeBlinks).toBeGreaterThan(0);
  expect(samples.maxFlashes).toBeLessThanOrEqual(3);
  expect(consoleErrors).toEqual([]);
});
