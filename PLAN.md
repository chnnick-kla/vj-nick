# Plan: "Drop" — a browser VJ that listens to any DJ set and plays visuals to it

## Context
The goal is EDM-style visuals (strobes, moving shapes, colors) that follow the beat, build tension during buildups, and hit hard on drops. It should run next to any existing DJ setup with almost no setup.

**What pros do today (research):**
- **Resolume / TouchDesigner / Synesthesia**: a VJ runs the visuals live. Tempo comes from Ableton Link, a tap button, or audio analysis.
- **Pro DJ Link** (Pioneer/AlphaTheta CDJs + PRO DJ LINK Bridge) and **SoundSwitch** (now built into rekordbox, 2026) send exact beatgrid and phrase data to lighting and video software. They need pro gear and subscriptions.
- **Open-source bridges** (rkbx_osc, beat-link, prolink-connect) get beat position out of rekordbox or CDJs over Ableton Link or OSC.
- **What's missing**: a free tool you open in a browser, point at the music, and get pro-style, structure-aware visuals (buildups and drops, not just bouncing bars). That's the niche for this app.

**Decisions made:** web app (WebGL + Web Audio), and audio comes in from a mic or line-in (mixer booth/record out into an audio interface). rekordbox sync comes later as an optional add-on.

Project lives in `/Users/nick.chen/Klaviyo/SideProject`. Status: Phases 1-2 done; beat confidence and beat gate (Phase 3) started early.

## Architecture
```
Audio in (getUserMedia: mic / interface, or an audio file in dev mode)
  → Analysis (AudioWorklet + FFT): band energies, onsets, BPM, beat phase
  → Music state: { bpm, beatPhase, barPhase, energy, section: calm|build|drop|breakdown }
  → Director: picks scenes and palettes, changes them on 16/32-beat phrase boundaries
  → Renderer (Three.js + GLSL): layered scenes, post FX, strobe (with a safety cap)
  → Output: full-screen on a projector or TV; control panel on the laptop
```

## Stack
- Vite + TypeScript, no backend. Deploy as a static site (or run with `npm run dev` locally).
- Three.js for rendering, plus custom GLSL shaders for backgrounds and post FX (bloom, chromatic aberration, feedback trails).
- Web Audio API: `getUserMedia({ audio: { echoCancellation:false, noiseSuppression:false, autoGainControl:false } })`. Those three processing options must be turned off, or the browser removes the bass and the beats.
- No third-party APIs or credentials, so there is no integration-identity concern.

## Files to create
```
index.html
src/main.ts                  app bootstrap, start-audio button (browsers need a click before audio starts)
src/audio/input.ts           device picker (mic / interface / file), gain
src/audio/analyzer.worklet.ts FFT per frame → band energies (sub 20-60, bass 60-250, mid, high 4k+), spectral flux
src/audio/beat.ts            onset detection (adaptive threshold on low-band flux), BPM via autocorrelation of
                             the onset envelope (limit to 110-180 BPM for EDM), beat phase tracking with a
                             phase-locked loop so beats are predicted, not only reacted to
src/audio/sections.ts        buildup / drop / breakdown detector (see below)
src/state/musicState.ts      single shared state object, read by the renderer every frame
src/director/director.ts     chooses scene + palette per section, swaps on phrase boundaries, intensity curve
src/visuals/renderer.ts      Three.js setup, layer compositing, post FX chain
src/visuals/scenes/*.ts      scenes, each with update(musicState, dt):
                               tunnel.ts (shader tunnel, speed = energy), shapes.ts (polygons that pulse/rotate
                               on beats), particles.ts (burst on kicks), lasers.ts (line beams sweeping on bars),
                               kaleido.ts (kaleidoscope feedback)
src/visuals/strobe.ts        white/colored flashes on drops, capped at 3 flashes/sec (photosensitive safety)
src/visuals/flashLimiter.ts  output-wide flash check on the final frame (covers scenes, cuts and custom shaders)
src/visuals/beatGate.ts      fades beat-synced effects by beat confidence (done)
src/visuals/custom/*.ts      custom scenes: Shadertoy/ISF import, uniform contract, library storage (Phase 5)
src/visuals/palettes.ts      color palettes; hue shifts on bars; drop = saturated/contrast, breakdown = cool/soft
src/ui/controls.ts           overlay panel: input device, sensitivity, tap tempo, BPM lock, scene lock,
                             strobe on/off, blackout. Keyboard shortcuts (space = tap, 1-5 = scenes, B = blackout)
src/ui/debug.ts              debug overlay: live spectrum, beat ticks, BPM, current section
src/ui/output.ts             full-screen button; optional pop-out output window for a second screen
                             (window.open + BroadcastChannel to sync state)
```

## How buildups and drops are detected (`sections.ts`)
Use rolling windows of about 2-8 seconds over the band energies:
- **Buildup**: low-band (kick/bass) energy falls or the kick disappears, AND high-band energy plus onset density rise over 4-16 bars (snare rolls, risers, white-noise sweeps). Output a `buildProgress` value from 0 to 1.
- **Drop**: after a buildup, low-band energy jumps sharply within one beat (more than about 2x the recent average). Snap the drop to the nearest predicted downbeat.
- **Breakdown**: overall energy stays low for several bars and there's no kick.
- Use hysteresis and a minimum time per section so the state doesn't flicker between sections.

How the visuals use it: during a buildup, `buildProgress` speeds up the tunnel, tightens the strobe rate, fades the colors toward white, and adds shake. On the drop, the scene cuts on the downbeat, a full flash fires, palette and scene change, and the visuals go to maximum intensity.

## Build phases
1. **Audio core**: input picker, analyzer worklet, debug overlay showing spectrum, beat ticks and BPM. Test with an audio file before using the mic.
2. **First visuals**: renderer plus two scenes (shapes, tunnel) driven by beats and band energies; full-screen.
3. **Structure awareness**: section detector, director, palettes, strobe with its safety cap.
   - **Low-confidence behavior** (started early, `src/visuals/beatGate.ts`): beat flashes and punches use **beat confidence**, a fast per-beat score (are onsets landing on the predicted beats, vs the 8th/16th positions around them). It reacts within ~3 beats, unlike the 8 s tempo confidence, which is ~0 through builds and lags 4-8 s after a drop. Below ~40% beat confidence, beat-synced effects fade out (in ~0.15 s) and scenes run on energy and spectrum only. Above ~70% they are fully on.
   - **Strobe gate**: the strobe fires only when beat confidence is about 75% or more, in addition to the 3 flashes/s cap.
   - **Output-wide flash limiter** (`flashLimiter.ts`): WCAG 2.3.1 counts any large swing in brightness as a flash, not only strobe events. A flash is a pair of opposite changes of >= 10% relative luminance where the darker state is below 0.8; red flashes (to/from saturated red) count separately. Limit: no more than 3 of either in any 1 s window, unless the changing area is under ~25% of the screen. On a projector, treat the full screen as the field of view. Measure on a downsampled copy of the final frame (mean luminance + fraction of pixels changed). When the limit would be hit, damp the output (hold brightness, slow the cut). This also covers beat pulses, palette cuts, scene cuts and user shaders. Source: https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html
   - **Don't overdo the strobe** (user feedback): full-screen strobe is for drops only, not every beat. At most one short burst per drop (about 1-2 bars), then normal beat pulses. Per-beat flashes in scenes stay soft (no full-white frames). Builds use rising brightness and shake, not strobing. A strobe on/off toggle is in the controls, and strobe is off until the user turns it on.
4. **Polish and controls**: more scenes, post FX, control panel, tap tempo and manual override, pop-out output window, saved settings (localStorage).
   - **Manual override**: after tap tempo or BPM lock, the tracker keeps the tempo and only trims the beat phase. A big tap / resync-on-the-1 button (Resolume-style): club VJs mostly time from tap tempo or a sync source, and use audio for movement.
   - **Phase confidence**: done early as beat confidence (see Phase 3). Shown next to tempo confidence in the debug overlay, with a yellow trace.
   - **Record input** (debug): save what the analyzer heard as WAV, with the marks, so real-room problems can be replayed in tests.
   - **Web MIDI** (Chrome/Edge/Firefox): map controller pads and faders (scene, intensity, strobe, blackout, tap). Read **MIDI clock** (0xF8, 24 per beat; start/stop) as another tempo source.
   - **Layers**: 2 layers with blend modes (add, screen, multiply) and opacity. Scene cuts quantized to the next beat or bar.
   - **Butterchurn scene** (MilkDrop presets in WebGL, MIT): optional scene fed from our audio, for instant variety. Check its maintenance and WebGL2 needs first. https://github.com/jberg/butterchurn
5. **Custom visuals**: users bring their own shaders; the built-in scenes stay the default.
   - **Shadertoy-style GLSL first**: paste a `mainImage(out vec4, in vec2)` shader, or drop a `.glsl`/`.frag` file. We supply `iTime`, `iTimeDelta`, `iFrame`, `iResolution`, `iMouse`, and `iChannel0` as Shadertoy's sound texture (512x2: row 0 FFT, row 1 waveform; layout from community docs, verify). It compiles into a ShaderMaterial on the existing full-screen quad and becomes one more `VisualScene`. Compile errors show inline. Single pass only at first; multi-pass buffers later.
   - **Our uniform contract** (documented on a help page, offered in both formats): `uBpm`, `uBeatPhase`, `uBarPhase`, `uBeatConfidence`, `uSub`, `uBass`, `uMid`, `uHigh`, `uEnergy`, `uBuildProgress`, `uSection` (0 calm, 1 build, 2 drop, 3 breakdown), `uDropPulse`, `uSpectrum`. Derived, Synesthesia-style: `uBeatPulse` (already multiplied by the beat gate, so custom scenes fade at low confidence for free), per-band hits, and `uBassTime` (a clock that runs faster when the bass is loud). Ref: https://app.synesthesia.live/docs/ssf/audio_uniforms.html
   - **Drive shaders that don't use audio**: make `iTime` run faster with energy, and add a soft beat zoom/brightness pulse as a post layer (through the beat gate). No code edits needed.
   - **ISF second** (`.fs` files with a JSON header; VDMX/MadMapper format): declared INPUTS become auto-generated sliders (and MIDI targets); audio INPUTS bind to our spectrum. Spec: https://github.com/mrRay/ISF_Spec, sample library: https://github.com/vidvox/ISF-FILES
   - **Director tags**: optional metadata (`"sections": ["drop"]`, `"energy": "high"`) so the director can pick custom scenes per section.
   - **Library**: imported scenes saved in the browser (IndexedDB), exportable/importable as a pack file. No Shadertoy API (needs a key; only covers opted-in shaders).
   - **Safety and speed**: the flash limiter covers custom scenes. Heavy shaders render at a lower resolution scale with auto-adjust from the fps. Show the fps and a warning.
   - **Licensing**: Shadertoy shaders default to CC BY-NC-SA 3.0. Users may use them at their own shows; we don't bundle other people's shaders without permission. Show the author/licence field on import.
6. **Later (optional)**:
   - rekordbox/CDJ exact beatgrid via a small local helper (rkbx_osc or prolink-connect → WebSocket → browser) that replaces the estimated beat phase when it's connected.
   - Ableton Link through the same helper (browsers can't do UDP multicast): Carabiner (GPL-2, runs as a separate program) → WebSocket. https://github.com/Deep-Symmetry/carabiner
   - Video out to other VJ software: document the OBS browser-source route (Syphon on Mac, NDI via plugin); an Electron wrapper later if needed.
   - Avoid AGPL/GPL libraries in the app bundle (hydra-synth, essentia.js, aubio).

## Testing approach (agreed 2026-11-18)
- **Pure analysis code**: write `beat.ts` / `sections.ts` / `strobe.ts` as plain TS functions over PCM frames or spectra, with no DOM or Web Audio inside them, so they run in Node.
- **Vitest (dev only)**: generated test signals with known answers, created in code. Examples: a 128 BPM kick, plus noise and hats, a tempo change, a half-time 140 track, and a fake build (bass cut, rising noise, faster snare roll) then a drop on a downbeat. Pass criteria: BPM within ±1, beats within ~20 ms, section labels correct, strobe never more than 3 flashes/s.
- **Playwright (dev only)**: headless Chrome with `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>` to test the real mic path. Each run checks for console errors, fps, the BPM shown on screen, and takes screenshots at the build and drop (render at least one frame before capturing).
- **Real tracks**: the user supplies 3–5 tracks plus hand-labeled BPM and build/drop timestamps, kept local and gitignored (`test-tracks/`). No librosa (the user declined it).
- **Mark key (M)**: logs a timestamp plus the current detector state when something feels off. Exportable as JSON so it can be analyzed.
- **Agents**: build the audio core and `musicState` in the main session. Build the scenes in parallel subagents, each in its own git worktree. A separate tester subagent writes tests from the requirements in this plan only. At the end of each phase, a fresh review agent checks the code against this plan.
- **Project skills** (`.claude/skills/`): threejs-shaders, threejs-postprocessing, threejs-performance (r186; pin three to r186), and shader-dev (a raw WebGL2 effect catalog, adapt it to ShaderMaterial).

## Verification
- `npm run dev`, open in Chrome, use the **file input** mode with known tracks (for example a 128 BPM house track and a 150 BPM dubstep track). The debug overlay must show the correct BPM within ±1 after about 8 seconds, beat ticks that line up with the kick, and build/drop labels that change at the audible buildup and drop.
- Switch to **mic input** and play the same tracks through speakers. Check that BPM and drops still track at normal party volume.
- Check performance: the renderer holds 60 fps full-screen at 1080p on a laptop (use the Chrome performance panel).
- Check the flash limit on the final output: never more than 3 flashes (or 3 red flashes) in any 1 s window, even during fast rolls, palette/scene cuts and custom shaders.
- Live test: run it next to a rekordbox set using the mixer's booth out → audio interface → laptop, and show it on a TV or projector.

## Sources
- SoundSwitch in rekordbox: https://magneticmag.com/2026/09/alphatheta-brings-soundswitch-into-rekordbox/
- PRO DJ LINK Bridge + Resolume: https://www.leisuretec.co.uk/news/pro-dj-link-bridge-now-officially-supports-resolume-arena
- rkbx_link / rkbx_osc: https://github.com/grufkork/rkbx_link
- beat-link (Pro DJ Link library): https://github.com/Deep-Symmetry/beat-link/wiki
- Spectral-flux beat detection: https://dev.to/hacker_ea/real-time-beat-detection-in-web-based-dj-applications-40p3
- VJ workflow / tool research (2026-11-18): Synesthesia audio uniforms https://app.synesthesia.live/docs/ssf/audio_uniforms.html, ISF https://github.com/mrRay/ISF_Spec, Butterchurn https://github.com/jberg/butterchurn, Carabiner https://github.com/Deep-Symmetry/carabiner, WCAG 2.3.1 https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html
- Three.js audio-reactive particles: https://tympanus.net/codrops/2023/12/19/creating-audio-reactive-visuals-with-dynamic-particles-in-three-js/
