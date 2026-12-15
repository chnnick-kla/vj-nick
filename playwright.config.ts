import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const fixture = (name: string) => fileURLToPath(new URL(`./tests/fixtures/${name}`, import.meta.url));
// E2E_PORT: run a second checkout (a git worktree) without reusing the other one's dev server.
const PORT = Number(process.env.E2E_PORT) || 5179;

/** Chrome replaces the mic with a looping WAV, so the real getUserMedia -> worklet path is tested. */
const fakeMic = (wav: string) => ({
  browserName: 'chromium' as const,
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture(wav)}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

export default defineConfig<{ injectWav?: string; injectOffset?: number }>({
  testDir: 'tests/e2e',
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 720 } },
  webServer: { command: `npx vite --port ${PORT} --strictPort`, port: PORT, reuseExistingServer: true },
  projects: [
    // Real capture path. Opt-in: on some macOS setups getUserMedia never resolves in Chrome for
    // Testing even with fake-device flags (likely the OS microphone privacy gate).
    ...(process.env.FAKE_MIC
      ? [{ name: 'fake-mic-kick128', use: fakeMic('kick128.wav'), testMatch: 'fake-mic.spec.ts' }]
      : []),
    // Same spec, mic replaced in-page by a MediaStream playing the WAV (see tests/e2e/inject-stream.ts).
    { name: 'injected-kick128', use: { browserName: 'chromium' as const, injectWav: '/tests/fixtures/kick128.wav' } },
  ],
});
