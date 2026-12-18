# Drop

A browser VJ tool for EDM. You play the visuals live from the keyboard or a MIDI controller: tap the beat, hold
to build, let go to drop. An auto mode can also run the show from audio alone. It listens, finds the beat,
the builds and the drops, and cuts the visuals to them.

It runs in Chrome or Edge with no install and no account. Audio and camera stay on your machine.

## Quick start

```sh
npm install
npm run dev        # http://localhost:5173
```

The start page asks two things, then you press **Start** (or Enter):

- **How do you want to play?** Manual, Live or Auto (see [Modes](#modes)).
- **Sound:** none, a microphone or line-in, or an audio file. Without sound, your taps set the tempo. Auto
  needs sound.

The page also shows the flash warning and lets you turn on the flash limit. It remembers your last setup,
so next time one Enter starts the show. URL options (`?auto=1`, `?live=1`, `?safe=1`) override it for that
visit only. If the browser lacks WebGL 2, sound analysis or MIDI, the page says so before you start.

For a projector, press **O** to open the output window. Drag the window to the projector and press **F**.
Your laptop keeps the controls and shows a preview of the output.

## Modes

Use the mode button to switch. **Shift+Tab** switches between auto and manual (a plain Tab does nothing, so a
stray press next to Q can't reset your clock); **L** turns live on and off.

| Mode | What it does |
|---|---|
| **Manual** (default) | You set the tempo with taps, and the visuals follow that beat grid. Hold Space to build, release to drop on the beat. |
| **Live** | There is no clock. Each Space press is exactly one hit and each S press is one flash. Between presses the visuals hold still, even with music playing: the song alone doesn't move them. Hold still builds; release drops. Use **Spin** (, .) for a steady turn. |
| **Auto** | The audio analyser finds the beat, builds and drops, and a director picks scenes, palettes and cuts. |

### Auto mode on stage

- **The HUD shows the analyser's state:** LISTENING (no tempo yet), LOCKED (the beat lands), UNSURE (the beat
  is lost) or LOW INPUT (turn the source or Gain up). It adds CLIPPING when the input is too hot, and NO BASS
  when even the loud parts have no sub (small speakers into a mic). Drops need the sub.
- **Drops come in three strengths.** A sure drop cuts the scene, flashes, and can strobe (strobe on, beat
  locked). A likely drop cuts without the flash. An unsure one only changes the palette and swells.
- **A new track starts quietly.** Drops in the first 16 bars, and in the 8 bars after a tempo jump or a gap in
  the sound, only change the palette.
- **Gain is safe to move.** The analyser is told about Gain changes, so they never read as a drop. A fader
  dip on the mixer rarely does, and then it only changes the palette.

## Keys

| Key | Action |
|---|---|
| **Space** | Tap tempo (a lone tap resyncs beat 1). Hold: build. Release: drop. In live mode: one hit per press. |
| **Q / W / E / T** | Shapes / tunnel / camera / your custom shaders. Press the same key again for the next look. |
| **1–9** | Pick the look (camera: the filter). |
| **\`** then **1–9** | Save the look as a cue: mode and look, palette, and the whole mix. Cues are kept in the browser. |
| **Shift+1–9** | Recall a cue (manual mode). |
| **S** | Strobe: a burst on the beat. In live mode: one flash. In auto mode: strobe on drops, on or off. |
| **B** | Blackout, cut on the next frame. The strobe still shows through. |
| **N** | Whiteout: the whole screen white (at the Master level), cut on the next frame. It wins over the strobe and the drop flash. B and N turn each other off. |
| **P** | Palette lock: drops and phrases keep the palette (a cue still sets it). |
| **Z / G / V / I** (hold) | Momentary FX while held: freeze the scene, glitch, trails, invert. |
| **Esc** | Panic: blackout, whiteout, FX, palette lock, a held build and the strobe off, the mix back to defaults. The look, tempo and mode stay. In full screen, hold Esc to leave full screen. |
| **[ ]** | Nudge the beat ±10 ms (hold Shift for ×5). |
| **, .** | Spin slower / faster, 2 rpm a press (hold Shift for ×5). Through 0 it turns the other way. |
| **- =** | BPM ±0.1 (hold Shift for ×10). |
| **0** | Round the BPM to a whole number. |
| **Backspace** | Clear the tempo. |
| **X** | Mix panel (faders) |
| **K** | MIDI learn (pads and buttons) |
| **O** | Output window |
| **F** | Full screen |
| **H** | Hide the UI (press again to also hide the HUD) |
| **/** | Key legend |
| **C** | Custom shader panel |
| **Shift+R** | Record the input (a plain R does nothing: too easy to hit mid-set) |
| **Shift+Tab** | Auto / manual |
| **M** | Mark a moment |
| **D** | Debug overlay |

## Looks

- **Shapes:** 9 geometric arrangements.
- **Tunnel:** 9 looks (classic, square, hex, spiral, rings, triangle, wire, warp, kaleido).
- **Camera:** your webcam through 9 filters: ASCII, neon edges, thermal, glitch, kaleidoscope, halftone,
  mosaic, aura and echo. Only the first E press asks for camera access. The video never leaves the page.
- **Custom (C, then T):** paste a Shadertoy *Image* shader or drop a `.glsl` / `.frag` file on the page.
  - Shadertoy's inputs work: `iTime`, `iResolution`, `iMouse`, and `iChannel0` as the sound texture.
  - Drop adds music inputs such as `uBeatPulse`, `uBuildProgress` and `uDropPulse`. The panel lists them all.

## Mix (X): faders, knobs and sliders

The mix applies to every look, custom shaders included.

| Parameter | Range | What it does |
|---|---|---|
| Master | 0–100% | Output level (the strobe too) |
| Hue | 0–360° | Shifts the scene's colours |
| Speed | 0.25–4× | Motion speed (beat pulses stay on the beat) |
| Pulse | 0–100% | How hard the visuals hit on the beat |
| Trails | 0–100% | Feedback smear (paused during strobes) |
| RGB split | 0–100% | Chromatic offset |
| Zoom | 1–2× | Punches in on the centre |
| Spin | −30–+30 rpm | A steady turn either way (shapes and tunnel); centre = off. Keys **,** and **.** |

- Double-click a slider to reset it. The HUD lists everything that is off its default.
- Values start at their defaults on each load. MIDI bindings are saved.

## MIDI controllers

Use Chrome or Edge (Web MIDI). Plug the controller in and click **MIDI**.

- **Pads and buttons (K):** press K, press a keyboard key, then hit the pad. The pad now *is* that key: hold
  a pad mapped to Space to build, release it to drop. Note on is key down and note off is key up, timed by
  the MIDI event itself.
- **Faders and knobs (X):** click a row's **MIDI** button, then move the control.
  - **Absolute controls pick up the value.** A fader does nothing until it reaches the current value, so the
    value never jumps. The panel shows "move to pick up" until then.
  - **Endless encoders are detected automatically.** You can also set the mode by hand in the row.
- Shift is part of a binding: press Shift and the key during learn (Shift+Tab, Shift+3 for a cue).
- **MIDI clock in:** a DJ app, drum machine or DAW that sends MIDI clock (24 ticks a beat) sets the manual beat
  clock. After its Start, the clock's first beat is the "1"; without a Start, only the tempo follows and your taps
  keep the phase. **[ ]** add a latency offset. The HUD says MIDI CLOCK while ticks arrive.
- If you unplug the device, every held control is released. If the window loses focus, keys held on the keyboard
  are released; pads are not (MIDI still arrives), so a build can't stick and a held pad doesn't drop early.

## When something goes wrong mid-set

Trouble shows as a short message in the bottom-right corner. It goes away by itself when things recover.

- **Graphics reset** (the GPU driver restarted, or a heavy shader): the output comes back by itself in a
  second or two. If a custom shader was showing at two resets in a minute, Drop switches to Shapes.
- **Audio paused** by the system (a call, another app taking the device): Drop resumes it. If it stays paused,
  click or press any key.
- **Audio input or camera disconnected:** plug it back in. Drop opens it again. You can also pick another input.
- **Audio analysis crashed:** Drop restarts it. If it keeps crashing, reload the page.

## Photosensitivity

The strobe is uncapped by default. Open the app with **`?safe=1`** to cap it at 3 flashes per second
(WCAG 2.3.1). This is for shows where the audience may include people with photosensitive epilepsy. A flash
limiter also measures the output and softens beat pulses when the flashing gets dense. Blackout and whiteout
cut at once, but toggling them faster than 3 flashes a second is smoothed by the same limiter.

URL options for development:

| Option | Effect |
|---|---|
| `?auto=1` | Start in auto mode |
| `?live=1` | Start in live mode |
| `?demo=128` | Fake 128 BPM clock instead of audio |
| `&story=1` | Cycle calm / build / drop / breakdown |
| `?scene=tunnel` | Lock a scene |
| `&strobe=1` | Strobe on |

## Development

```sh
npm run dev         # dev server
npm run build       # typecheck + production build (dist/)
npm test            # unit tests (Vitest)
npm run e2e         # browser tests (Playwright, headless Chrome)
npm run typecheck
npm run eval -- --split dev --aug all   # drop detection on the SSME dataset (see PLAN.md)
```

- **Stack:** Vite, TypeScript, three.js r186, and Web Audio (an AudioWorklet analyser).
- **Shared state:** everything is driven by one `musicState`. Auto mode fills it from the analyser; manual
  and live modes fill it from your keys (`src/manual/`). The director, scenes, strobe and flash limiter don't
  care which one wrote it.

| Path | What it holds |
|---|---|
| `src/audio/` | Input, worklet, beat and section analysis |
| `src/state/` | `musicState`, the demo clock |
| `src/director/` | Auto-mode scene, palette and cut choices |
| `src/manual/` | Tap tempo, the performer state machine, the look deck, key handling |
| `src/visuals/` | Renderer, post chain, strobe, flash limiter, scenes, camera filters, custom shaders |
| `src/midi/` | MIDI mapping (pure) and Web MIDI input |
| `src/params.ts` | Mix parameters |
| `src/ui/` | HUD, panels, output window |

- **e2e tests:** the audio tests play WAV fixtures that `npm run fixtures` generates.
  `tests/e2e/real-track.spec.ts` uses a local track in `test-tracks/` (not in git) and skips without it.
  A few timing-sensitive tests can fail on a busy machine; rerun them alone with `--workers=1`.
- **Design notes:** [PLAN.md](PLAN.md) has the design history, the decisions and the reasons for them.
