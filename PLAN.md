# Plan: "Drop" — a browser VJ that listens to any DJ set and plays visuals to it

## Context
The goal is EDM-style visuals (strobes, moving shapes, colors) that follow the beat, build tension during buildups, and hit hard on drops. It should run next to any existing DJ setup with almost no setup.

**What pros do today (research):**
- **Resolume / TouchDesigner / Synesthesia**: a VJ runs the visuals live. Tempo comes from Ableton Link, a tap button, or audio analysis.
- **Pro DJ Link** (Pioneer/AlphaTheta CDJs + PRO DJ LINK Bridge) and **SoundSwitch** (now built into rekordbox, 2026) send exact beatgrid and phrase data to lighting and video software. They need pro gear and subscriptions.
- **Open-source bridges** (rkbx_osc, beat-link, prolink-connect) get beat position out of rekordbox or CDJs over Ableton Link or OSC.
- **What's missing**: a free tool you open in a browser, point at the music, and get pro-style, structure-aware visuals (buildups and drops, not just bouncing bars). That's the niche for this app.

**Decisions made:** web app (WebGL + Web Audio), and audio comes in from a mic or line-in (mixer booth/record out into an audio interface). rekordbox sync comes later as an optional add-on.

Project lives in `/Users/nick.chen/Klaviyo/SideProject`. Status: Phases 1-3 done (Phase 3 built 2026-11-18, not yet reviewed by a fresh agent). Real-track findings (2026-11-19, `test-tracks/same-la.wav`, 135 BPM):
- The clean file finds the main build and drop (drop at 78.45 s matches the user's mark).
- The first half of the 16-bar build reads as breakdown.
- There is probably a false "drop" at 23 s.
- Beat confidence stays at 0-45% through the drop, so the beat gate mutes beat visuals and the strobe there.
- A live mic run stayed calm throughout. Small speakers (simulated 250 Hz high-pass) don't reproduce the sub band, and the detector needs it.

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

**Pace (2026-11-23):** the user said the visuals switched too much outside drops. The cause was fixed clocks: shapes changed polygon every bar and layout every 4 bars, both scenes stepped colour every bar, and the palette changed every 4 bars. The director now owns the pace and sends cues (`variation`, `colorStep`):
- Layout changes on each drop, every 8 bars inside a drop and every 16 bars in calm. It never changes in a build or breakdown.
- Colour steps every bar in drops and builds, every 4 bars otherwise.
- The palette changes every 16 bars. A section change only brings a new palette if the old section lasted at least 4 bars.
- The scene changes every 32 bars of calm. Drops still cut.

How the visuals use it: during a buildup, `buildProgress` speeds up the tunnel, fades the colors toward white, and adds shake. On the drop, the scene cuts on the downbeat, palette and scene change, and the visuals go to maximum intensity.

### Build anatomy (research 2026-11-23) and what it drives
How producers build to a drop, from production guides and one music-theory paper (sources below):
- **Phrase lengths.** Builds sit on 8- or 16-bar phrases (sometimes 4 or 32). The drop lands on the next phrase line. Smith (MTO 27.2) puts the typical rise at "about seven measures" plus the break.
- **The snare roll doubles in halving stages.** It goes from quarters to 8ths to 16ths to 32nds. Each stage is half as long as the one before. 8 bars: 4 bars of quarters, 2 of 8ths, 1 of 16ths, 1 of 32nds. 16 bars ("Be Strong", Elite Force): 8, 4, 2, 2. The tempo stays the same; the roll only sounds faster.
- **Continuous processes.** Risers, white-noise sweeps, pitch slides and a high-pass filter that opens over 4-8 bars. The lows are removed so they hit harder when they return.
- **The break.** Just before the drop, the energy falls off a cliff for 1 beat, 2 beats or 1 bar (rarely 3). The gap often holds a vocal cue or a single snare hit. "Fake drops" end the break with more build instead of the drop.
- **Build vs breakdown.** A build keeps the drums articulating the beat (snare, hats, claps). A breakdown drops them and drifts.

What the app does with it:
- **`expectedDrop`** (detector). The build start is the kick's exit, corrected for the slow EMA's lag (tau * ln(level before / level now)), then snapped to a beat. The detector expects the drop at start + 8 bars. Past that line plus 1 bar of grace, it expects 16, then 32. It remembers the length of the last build that dropped, because songs repeat their structure. On Same LA (16 bars) the prediction is one beat early, because the track drops its kick on beat 4 before the phrase line. On synthetic tracks it is exact.
- **`rollRate`** (detector). The roll stage (1/2/4/8 hits per beat) comes from the time left to `expectedDrop`, not from hearing the hits. Counting onsets per beat worked on synthetic tracks but read 3-6 per beat all through Same LA's build (vocals, hats, risers). `buildProgress` now reaches 1 at the expected drop. It is rate-limited after 0.3, so a build that is labelled late catches up over about 2 bars and does not jump.
- **`gap`** (detector). In a build at least 2 bars long, a gap is set when the fast RMS (50 ms) stays 12 dB below the build's 1 s RMS for a quarter beat, or when the input is digital silence. The gap ends when the sound returns, whether that is the drop or a fake. It is tested with 1-, 2- and 4-beat breaks, clean and through the laptop-mic simulation.
- **Visuals.** The roll's grid drives *motion* only, never brightness: 8 hits per beat at 135 BPM is 18 Hz. Shapes steps its rotation once per roll hit, using half-size steps at 32nds. The tunnel gets a speed surge per hit at the first three stages, and the 32nds are a continuous rush.
- **The "inhale".** On a gap the output dims 60% in about 0.1 s, shapes pulls its rings in and stops rotating, and the tunnel coasts almost to a stop. On a fake drop it eases back over about 0.25 s.
- **The drop out of a break.** The inhale snaps back to full and the scene cuts. That release is the hit, so there is no white flash on top: the break already used a transition from the flash budget.
- **Pre-drop quiet.** For the last 2 s before `expectedDrop`, and during a gap, beat-locked brightness pulses fade out. This empties the flash limiter's 1 s window and lets it recover, so the drop gets a fresh budget. It matches the producers' rule of removing elements before the drop so it lands harder.
- **Flash fixes found on the way.**
  - The tunnel's 18 Hz random sparkle on its large outer panels was a flicker hazard, and it peaked in builds. It is now a smooth twinkle per panel under 2 Hz.
  - The depth patterns (checker, fine rings, ring glow) fade toward their average once each pixel would see them alternate faster than 3-6 Hz.
  - The limiter's latency prediction read the lum and red transitions of one red-palette change as a 0 ms gap. That predicted about 60 transitions and damped the output for about 1 s. The prediction is now per kind, only for a sustained flicker that is still running.
- **Still open.** In the demo story the tunnel stays partly damped through the last bars of a build (the busy build wash), but its drop is now clean. The roll stage is predicted, not heard, so a track that rolls on a different layout shows the standard ladder.

## Build phases
1. **Audio core**: input picker, analyzer worklet, debug overlay showing spectrum, beat ticks and BPM. Test with an audio file before using the mic.
2. **First visuals**: renderer plus two scenes (shapes, tunnel) driven by beats and band energies; full-screen.
3. **Structure awareness**: section detector, director, palettes, strobe with its safety cap.
   - **Low-confidence behavior** (started early, `src/visuals/beatGate.ts`): beat flashes and punches use **beat confidence**, a fast per-beat score (are onsets landing on the predicted beats, vs the 8th/16th positions around them). It reacts within ~3 beats, unlike the 8 s tempo confidence, which is ~0 through builds and lags 4-8 s after a drop. Below ~40% beat confidence, beat-synced effects fade out (in ~0.15 s) and scenes run on energy and spectrum only. Above ~70% they are fully on.
   - **Strobe gate**: the strobe fires only when beat confidence is about 75% or more, in addition to the 3 flashes/s cap.
   - **Output-wide flash limiter** (`flashLimiter.ts`): WCAG 2.3.1 counts any large swing in brightness as a flash, not only strobe events. A flash is a pair of opposite changes of >= 10% relative luminance where the darker state is below 0.8; red flashes (to/from saturated red) count separately. Limit: no more than 3 of either in any 1 s window, unless the changing area is under ~25% of the screen. On a projector, treat the full screen as the field of view. Measure on a downsampled copy of the final frame (mean luminance + fraction of pixels changed). When the limit would be hit, damp the output (hold brightness, slow the cut). This also covers beat pulses, palette cuts, scene cuts and user shaders. Source: https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html
   - **As built (2026-11-18)**: `sections.ts` runs in the worklet next to the beat tracker and uses the sub band (20-60 Hz) for kick/sub presence, plus high band and flux for the build rise. Kickless = sub < 50% of its groove level (through a laptop mic the sub only falls ~3x). A drop = the kick returns after a build of >= 2 bars, with a 2x sub jump within a beat. It snaps to the nearest predicted beat and re-anchors the bar count (`downbeatIndex`). Builds are labelled ~2-4 bars in. Until then the previous label holds, and `buildProgress` counts from when the kick left. A very noisy mic (200 Hz high-pass, heavy noise) buries the kick: the detector then stays calm and never invents a drop.
   - **Flash limiter as built**: final frame -> two 8x8 box downsamples -> async readback -> per-pixel transition counter. Damping comes in tiers. From 3 transitions/s the scenes' beat pulses are softened (through `beatAmount`) and the strobe and drop flash are refused. From 6 transitions (or a fast rate, because the readback is ~2 frames late) the whole output is low-passed (tau 0.8 s). Unit tests check the closed loop with their own WCAG counter.
   - **Don't overdo the strobe** (user feedback): full-screen strobe is for drops only, not every beat. At most one short burst per drop (about 1-2 bars), then normal beat pulses. Per-beat flashes in scenes stay soft (no full-white frames). Builds use rising brightness and shake, not strobing. A strobe on/off toggle is in the controls, and strobe is off until the user turns it on.
   - **Strobe v2 (2026-11-23).** The user found the first version weak. A trace showed only 1 or 2 of its 8 tries fired: the limiter refused the rest. On real tracks the 75% beat-confidence gate meant it never fired.
     - **Now:** on a drop it blinks on each beat of the first bar (4 blinks) in the palette's brightest colour, mixed 35% toward white. Between blinks the scene drops to 8%; after the bar it comes back.
     - **Gate:** beat confidence >= 75%, OR the drop landed within 1.5 beats of `expectedDrop` (confidence lags right after a drop).
     - **Safety is exact, not heuristic.** The strobe counts its own transitions plus the ones already measured on the output. A blink is skipped if it would put more than 6 transitions (3 flashes) in any 1 s window. The scene goes dark only when the first blink ends, so that blink's "off" doubles as the scene going dark, and all 4 blinks fit at 120-174 BPM. The burst starts only if the first blink fits and the limiter isn't damping. That way the strobe owns the output from its first frame.
     - **Limiter hold.** During the burst the limiter is on hold: frames only rebase its reference and there is no low-pass. Afterwards the strobe injects the burst's transitions into the limiter's window.
     - **No drop flash during a burst:** the strobe is the hit.
     - **Fix found on the way:** the composite applied the scene dim to the overlay as well, so every blink after the first came out at 7% brightness. `post.ts` now has a separate `uSceneDim`.
4. **Polish and controls**: more scenes, post FX, control panel, tap tempo and manual override, pop-out output window, saved settings (localStorage).
   - **Manual override**: after tap tempo or BPM lock, the tracker keeps the tempo and only trims the beat phase. A big tap / resync-on-the-1 button (Resolume-style): club VJs mostly time from tap tempo or a sync source, and use audio for movement.
   - **Phase confidence**: done early as beat confidence (see Phase 3). Shown next to tempo confidence in the debug overlay, with a yellow trace.
   - **Record input** (debug, done 2026-11-19): R or the Record button saves what the analyzer heard (mono, after gain) as a WAV, plus a `-marks.json` with each mark's `wavTime`. Replay with `npm run analyze -- rec.wav rec-marks.json [--table]`.
   - **Web MIDI** (Chrome/Edge/Firefox): map controller pads and faders (scene, intensity, strobe, blackout, tap). Read **MIDI clock** (0xF8, 24 per beat; start/stop) as another tempo source.
   - **Layers**: 2 layers with blend modes (add, screen, multiply) and opacity. Scene cuts quantized to the next beat or bar.
   - **Butterchurn scene** (MilkDrop presets in WebGL, MIT): optional scene fed from our audio, for instant variety. Check its maintenance and WebGL2 needs first. https://github.com/jberg/butterchurn
5. **Custom visuals**: users bring their own shaders; the built-in scenes stay the default.
   - **Status (2026-11-23): step 1 done (Shadertoy paste/drop).**
     - **Use it:** open the panel with **Custom…** or **C**. Paste an Image shader, or drop a `.glsl`/`.frag`/`.txt` file anywhere on the page, then press **Add scene** (Cmd/Ctrl+Enter). The shader becomes scene 3, 4, … (pick it with the number keys) and joins auto rotation.
     - **Errors:** compile errors are listed by user line; click one to select that line. A `#line 1` before the user code makes the driver count lines from the user's own source.
     - **Saving:** shaders are kept in localStorage (`src/visuals/custom/library.ts`) and come back on reload. They can be edited, saved again or removed.
     - **Sound texture:** `iChannel0` is filled from a main-thread AnalyserNode (fftSize 2048, first 512 bins = 0 to ~12 kHz, plus 512 waveform samples). It follows Shadertoy's layout; I still need to check it against Shadertoy itself with a known shader.
     - **Output:** Shadertoy output is display-referred, so the wrapper converts it to linear.
     - **Files:** `src/visuals/custom/{shadertoy,customScene,library}.ts`, `src/ui/customPanel.ts`, `src/ui/pointer.ts` (iMouse).
     - **Tests:** `tests/unit/shadertoy.test.ts` and `tests/e2e/custom.spec.ts`. The e2e test checks that the FFT reaches the shader, that error lines are right, that typing in the editor doesn't fire shortcuts, and that a shader survives a reload.
     - **Not done yet:** multi-pass buffers, iChannel1-3 textures (black for now), the resolution scale for heavy shaders, director tags, IndexedDB packs, and ISF.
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

## Drop detection on real tracks: SSME evaluation (in progress, 2026-11-23)
- **Data:** SSME (TU Delft, https://osf.io/eydxk/). 402 CC-licensed EDM tracks, MP3 included, with expert drop/build/break labels in whole seconds (about ±2 s).
  - It lives in `datasets/ssme/` (gitignored, ~1.9 GB).
  - The labels only cover events that listeners commented on, so precision is understated. Recall is the number to trust.
- **Tools:**
  - `npm run eval -- --split dev|test|all [--list]` scores the detector. The split is by hash of the track ID: tune on dev, and touch test only at the end.
  - `npx tsx scripts/diagnose-ssme.ts [--timeline]` explains each miss.
  - `scripts/lib/mat.ts` reads the `.mat` label files; `afconvert` makes the WAVs.
- **Baseline (dev, 207 tracks, 212 drops):** recall 27% at ±3 s, 14% at ±1 s.
- **Why drops are missed (154 misses):**
  - 100: the kick and sub cut out before the drop, but the detector labelled that stretch "breakdown" (pads and vocals keep the highs from rising 1.7x), and drops were only allowed out of "build".
  - 27: found but more than 3 s off, mostly 13-15 s (8 bars) early. The build has a kick in it, and its kick-in was taken as the drop.
  - 18: no low-end cut at all. 5: only the bass dips.
  - The timelines also show many builds that keep the kick or bass and cut it only for the last beat to bar before the drop.
- **Experiment 1 (worth keeping): allow a drop out of a breakdown at least 4 bars long** when the sub comes back with the 2x jump. Dev recall 27% -> 40% at ±3 s, precision steady at ~17% (2 bars: 46% recall but far more detections; 8 bars: 30%).
- **Experiment 2 (unfinished): a short-gap route.** The sub falls near zero for 1 beat to 2 bars, then slams back = drop. The first version never fired: the fast gap envelope recovers before the kick-back test (`lowFast > 0.6 x lowRef`) passes. Fix written but not yet run: stay armed for 1 beat after the sound comes back.
- **The experiment code is in `datasets/ssme/drop-experiments.patch`.** It uses `process.env` switches, which crash the browser worklet: turn them into constants before shipping.
- **Next:**
  1. Run experiment 2 with the fix.
  2. Check `KICK_BACK_RATIO` against the 30 s peak reference. A drop quieter than the loudest earlier section may never count as "kick back".
  3. Reject the early mid-build kick-ins.
  4. Re-run the unit tests (synthetic tracks plus Same LA).
  5. Then score the held-out test split once.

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
- Build anatomy (2026-11-23): J. W. Smith, "The Functions of Continuous Processes in Contemporary Electronic Dance Music", MTO 27.2 https://mtosmt.org/ojs/index.php/mto/article/view/466/154 ; EDMProd build-ups https://www.edmprod.com/ultimate-guide-build-ups/ ; Attack Magazine snare rolls https://www.attackmagazine.com/technique/tutorials/10-snare-rolls-for-the-drop/ ; MusicRadar snare-roll build-up https://www.musicradar.com/how-to/how-to-create-the-ultimate-snare-roll-build-up ; MusicRadar drop recipes https://www.musicradar.com/how-to/8-classic-recipes-for-a-perfect-drop
- Three.js audio-reactive particles: https://tympanus.net/codrops/2023/12/19/creating-audio-reactive-visuals-with-dynamic-particles-in-three-js/
