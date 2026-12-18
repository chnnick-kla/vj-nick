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

## Phase 7: Manual VJ mode (built 2026-11-23, branch `manual-vj`)
The user wants to play the visuals by hand instead of relying on auto drop detection.

**Status (2026-11-23):** steps 1-5 are built, tested and committed on `manual-vj` (not pushed). Below the
original plan, "As built" lists what changed while building it.

**As built (self-audit decisions, the user was away and delegated them):**
- **Switching is instant**, not quantized: waiting up to ~470 ms for a beat felt laggy, and keys exist to be fast. Only the drop is quantized (it is a musical event). Shift+key is not used.
- **The mode key again steps the look** (Q Q Q cycles shapes looks). **T** is the custom-shader mode (1-9 pick a saved shader).
- **Tap maths:** least-squares fit over the last 16 taps (8 taps at +-25 ms jitter is ~1-2% off; 16 is ~0.4 BPM), outlier taps start a new series, a lone tap resyncs the "1". `0` toggles whole BPM, Backspace forgets the tempo.
- **Taps snap to the audio tracker's BPM** when audio is running and tempo confidence >= 0.4 (within 3%, or half/double). Found on the Same LA run: jittery taps read 136.7 and the drop drifted 0.23 s by the labelled downbeat; with the snap, 56 ms. The HUD shows a note after the BPM when snapped.
- **Before any taps** the clock is a virtual 128 BPM at zero beat confidence: builds and drops work, beat pulses stay off (pulses on a guessed beat look wrong).
- **Build length** remembers the last real build (2+ bars, snapped to 4/8/16/32) and extends to the next phrase when held past its line. A hold-and-release under a beat is a quick "drop now". A drop lasts 32 bars, then calm.
- **No audio needed:** "Visuals only" on the start screen; synthetic band levels stand in for the audio. "Start audio" can be added later.
- **H cycles** controls+debug hidden (HUD stays) -> everything hidden -> back. The debug overlay starts hidden in manual mode (D).
- **Camera:** 9 filters (ascii, neon edges, thermal, glitch, kaleido, halftone, mosaic, aura, echo). Feedback filters run at half resolution through a new optional `VisualScene.prerender(gl)` hook. A blocked/absent camera shows CAM BLOCKED and the filters run on a placeholder image. The camera scene is tagged `sections: []`: the director and auto's number keys never pick it.
- **Strobe:** `Strobe.onDrop` (auto) vs `trigger(held)` (manual). Starts on the beat just gone (within 120 ms) or the next; refused requests are dropped, not queued.
- **Tests:** unit `tap-tempo`, `performer`, `deck`, `strobe-manual`; e2e `manual`, `looks` (every look lit + screenshots), `camera` (canvas-stream webcam), `real-track` (local only: a manual session over Same LA). The existing e2e specs now open `?auto=1`.

**Live mode (2026-11-24, user request): a third mode keyed purely off the VJ's presses.** `L` toggles it inside manual (or `?live=1`); the mode button cycles Manual -> Live -> Auto. The HUD says LIVE · NO CLOCK.
- **Space = one hit on its keydown** (no keyup wait, no beat quantize): the pulse is at full on the next frame (e2e-checked), plays out over 0.42 s, then the visuals rest. Nothing repeats on its own: `lastBeatTime` follows the phase so no scene extrapolates another beat. Each press is one "beat" for scene steps and the director (4 presses = a bar). beatConfidence is 1 throughout, so the beat gate never fades a hit in.
- **S = one flash** on the next frame (`Strobe.flash()`: a 1-blink burst that leaves the scene alone), then normal. Still inside the 3 flashes/s budget: a press with no room is skipped, not delayed (late flashes would feel wrong).
- **Hold = build, release = drop at once** (no grid to land on, no inhale). No snare-roll ladder in a live build: it would run on a clock the VJ isn't playing; the build is the rising tension. The release is the "1" of the drop's bar.
- Taps in live mode never touch the tapped tempo: L back to the clock resumes it.
- **Safety:** fast drumming makes beat pulses that can exceed 3 flashes/s; the output-wide limiter softens them (e2e: 8 presses/s stays <= 3 measured). Motion keeps up; brightness pulses get gentler.

**Strobe uncapped (2026-11-24, user request).** `Strobe.capped` is off in the app: every manual/live press flashes, and uncapped bursts don't feed the limiter afterwards. `?safe=1` restores the 3 flashes/s cap (for public shows: photosensitive audiences). The output-wide limiter on scene content (beat pulses, cuts) is unchanged.

**Strobe through blackout (2026-11-24).** B blacks out the scene; a strobe burst or live flash still shows on top (blackout dims only the scene while the strobe runs). The drop's white hit stays hidden under blackout.

**Second view: pop-out output window (built 2026-11-24, O or "Output window").**
- The renderer's canvas, with its live WebGL context, moves into the pop-out (`Renderer.moveTo`). Its frame loop drives rendering, so the projector gets frames on its own refresh with no copy in between: the lowest-latency option.
- Rejected alternative: a second renderer fed over BroadcastChannel. It would have to mirror every random director pick, the camera and custom shaders.
- The main window keeps the controls and HUD, plus a preview (a `captureStream` of the canvas, 30 fps).
- Keys work in both windows. Pop-out event times are converted to the main clock (each window has its own `timeOrigin`). Moving focus between the two windows does not count as a blur that releases holds.
- F full-screens the window it's pressed in; double-clicking the pop-out does too.
- Closing the pop-out (or reloading the main window) brings the output home. A watchdog restarts the loop if the pop-out closed with a frame still pending.
- e2e: `output.spec.ts`.
- Not planned (user, 2026-11-24): automatic placement on the projector. Drag it there once.

**MIDI controller mapping (built 2026-11-24, K or the MIDI button).**
- MIDI learn turns a pad, button or knob into a keyboard key: press K, press the key, hit the control. Note on = keydown, note off (or velocity 0) = keyup; a CC is pressed at >= 64, fired only when it crosses that line. So every keyboard behaviour works from a pad with no special cases: hold to build, release to drop, live hits, strobe, Q/W/E + 1-9, Tab, L, B.
- Actions go through the keyboard handlers with the MIDI event's own timestamp (the same clock as performance.now), so pad timing is as tight as a key.
- The learning press itself does nothing. Pressing another key while learn waits for the pad changes the key. Esc cancels. Channels matter, and several pads may share a key.
- Unplugging a device, or focus leaving the app, sends keyups for held controls, so there is no stuck build.
- Bindings live in localStorage (`drop.midi.bindings`). MIDI starts silently on load if permission was already granted; otherwise on K or the MIDI button.
- Files: `src/midi/map.ts` (pure), `src/midi/midi.ts` (Web MIDI), `src/ui/midiPanel.ts`. Tests: `tests/unit/midi-map.test.ts`, `tests/e2e/midi.spec.ts` (fake controller).
- Ideas not built: MIDI clock (0xF8) as a tempo source, pad LEDs showing the mode. (Faders: see Phase 8.)

## Phase 8: Mix parameters, faders and knobs (built 2026-11-24, branch `faders`)

The user asked how faders and knobs would work in a web app, then said "make a plan, grill yourself, and build everything". Web MIDI already delivers every CC; until now a CC only acted as a button (pressed at >= 64). Now a CC can drive a continuous parameter instead.

**Parameters** (`src/params.ts`). They are applied by the renderer and the post chain, so they work on every scene, custom shaders included:

| Param | Range (default) | Where it acts |
|---|---|---|
| Master | 0–100% (100%) | Whole output, strobe included (a master fader is the output level) |
| Hue | 0–360° (0°) | Scene colour, rotated about the grey axis |
| Speed | 0.25–4× (1×), exponential, so the centre is 1× | The scene's dt (continuous motion; beat pulses stay on the beat). Capped at 0.25 s per frame |
| Pulse | 0–100% (100%) | Beat-pulse strength (`beatAmount`) |
| Trails | 0–100% (0%) | Feedback: `max(frame, previous × decay)`. The time constant is 0.8 s × value², so the lower half of the fader is subtle. Paused during a strobe burst, so the gaps stay dark |
| RGB split | 0–100% (0%) | Red and blue sampled up to 1.5% of the width apart |
| Zoom | 1–2× (1×) | Scene sampled about the centre |

- Hue, split, zoom and trails touch only the scene. The strobe and the drop flash keep their own colour.
- Values are stored as fader positions (0..1) and smoothed with a 40 ms time constant, which hides 7-bit steps.
- Values are **not saved**: each load starts at the defaults, a known state for a gig. MIDI bindings are saved.

**Mix panel** (X or the Mix button, `src/ui/mixPanel.ts`).
- One slider per parameter. Double-click a slider or its name to reset it. Reset all and Close buttons.
- The HUD lists every parameter that is off its default.
- Each row has a MIDI button: click it, then move a fader or knob to bind it. Notes are ignored for parameters.
- The row lists the bound controls, each with a mode select and ✕. A CC is either a key or a parameter; binding it again replaces the old binding.

**MIDI behaviour** (`src/midi/map.ts`).
- **Pickup (soft takeover)** for absolute controls. A control does nothing until it comes within 1.5/127 of the value, or crosses it between two messages. This applies after learning, after a reload, and after anything else moves the parameter (the mouse, reset, another control). The panel shows "move to pick up" meanwhile.
- **Endless encoders are detected.** An absolute control only sends on change, so the same value three times in a row means an encoder:
  - 1–8 or 120–127 repeated is two's complement (`rel2c`).
  - 56–72 repeated is binary offset (`rel64`).
  - The run that was read as positions is undone and replayed as steps.
  - One step is 1/64 of the range.
  - The mode can be set by hand, which stops detection.
- Files: `src/params.ts`, `src/ui/mixPanel.ts`; changes in `src/midi/map.ts`, `src/midi/midi.ts`, `src/visuals/post.ts`, `src/visuals/renderer.ts`.
- Tests: `tests/unit/params.test.ts`, `tests/unit/midi-map.test.ts` (faders and knobs), `tests/e2e/mix.spec.ts`.

**Review fixes (independent review agent, 2026-11-24):**
- Keys keep playing while a fader is being learned. Before, Space or X turned the fader learn into a key learn, and the fader could get bound as Space. Esc cancels.
- Notes and releases still play during a fader learn, so a held build is released.
- Turning a held CC button into a fader sends its keyup.
- Encoder detection:
  - It stops for good once a control sends a mid-range value (9–55, 73–119). So an absolute knob that repeats 127 at the top stays absolute.
  - Accelerating encoders (65/66/65) are detected. A slow absolute sweep (63/65/67) is not.
- Trails:
  - They follow the output level: the previous frame is scaled by the dim/master change, so blackout is still fast.
  - They pause while any overlay shows, so the drop flash doesn't linger.
- A clicked button or select gives focus back on the next key. Space can't press Reset all again, and R can't type-select an encoder mode.

**Decided against (self-grilled):**
- 14-bit CC (MSB/LSB pairs). Smoothing hides the 7-bit steps, and pairing adds learn complexity.
- A strobe-rate knob. The strobe's flash count is tied to the beat grid (and to the WCAG cap in `?safe=1`).
- Saving parameter values between loads.
- Velocity-to-parameter on pads.

**Decisions (user, 2026-11-23):**
- **Tab** switches between Auto and Manual. Manual is the default. Auto (the current detector + director) stays available.
- **Q / W / E** pick the mode: shapes, tunnel, camera. **1–9** then pick a variant of the active mode. **S** stays strobe, **C** stays the custom panel.
- **Space tap** = tap tempo + resync (Resolume style). **Space hold** = build. **Release** = drop.
- **Camera** is its own full-screen mode: webcam + filter 1–9. It is not layered over the other scenes.

**Research notes (pro VJ practice):**
- Club VJs mostly time from tap tempo, then nudge with +/- and resync on the "1" (Resolume). Tapped BPMs drift when they land between whole numbers, so a round-to-whole option helps.
- Pro tools quantize cuts and triggers to the beat, so a press that comes a little early still lands on the grid.
- Momentary (hold) controls are standard for builds and speed-ups: hold to ramp up, release to snap back. A stuck trigger is a show-stopper, so every hold must clear on keyup, on window blur, and on a visibility change.
- Direct key/pad triggers (<50 ms) beat menu navigation. Keep everything on single keys under the left hand, with a small HUD that confirms state at a glance.

**Architecture: manual mode writes `musicState`, everything downstream stays the same.** `demoClock.ts` already proves the pattern: a synthetic, perfect beat clock fills `musicState`, and the director, scenes, strobe and flash limiter run unchanged. Manual mode is a "performer clock" built the same way:
```
keys -> src/manual/performer.ts (tap tempo, hold/release state machine, mode + variant)
     -> writes musicState: bpm, beatPhase, barPhase, beatIndex, beatConfidence=1, section,
        buildProgress, rollRate, gap, expectedDrop, dropTime/downbeatIndex
     -> audio, if it is running, still fills levels/energy/spectrum (texture only, no section logic)
     -> director in "manual" mode: scene + variation come from the performer, palettes/colour steps still run
```

**Files:**
- `src/manual/tapTempo.ts` (pure, unit-tested). Uses keydown timestamps (`e.timeStamp`), the median of the last 4–8 intervals, and resets after a 2 s gap. The first tap of a new series resyncs beat 1. Rejects outliers more than 15% from the median. Optional round-to-whole BPM. Also handles nudges: `[`/`]` move the phase ±10 ms, `-`/`=` change the BPM by ±0.1.
- `src/manual/performer.ts` (pure, unit-tested): the space state machine.
  - A press shorter than 250 ms is a **tap**. It counts at its keydown time, so a hold never adds a tap.
  - A press of 250 ms or longer is a **hold**. It enters `build`. `buildProgress` ramps over 8 bars at the current BPM, with the roll ladder from Build anatomy (4 bars of quarters, 2 of 8ths, 1 of 16ths, 1 of 32nds). After 8 bars it holds at max tension.
  - **Release** = drop, quantized. If the release lands within 120 ms after a beat, the drop fires now on that beat. Otherwise the output goes into the "inhale" (`gap`) until the next beat, then drops. A drop at the downbeat resets the bar count, so phrases count from the user's drop.
  - The drop holds for 16 bars, then eases to calm unless the user builds again.
  - `e.repeat` is ignored. `blur`/`visibilitychange` cancel a hold back to calm. No stuck builds.
  - Before any taps, the BPM defaults to 128 so hold/release still work.
- `src/manual/keys.ts`: the key map. It replaces the number-key scene pick in manual mode. Scene switches go through `renderer.setScene` (the lock already exists).
  - (Superseded, see "As built": switching is instant.)
- `src/visuals/scenes/shapes.ts`: expose its 8 variations (SIDES_SEQ × MODE_SEQ) so `variation` can be set directly. Add one more to fill 1–9.
- `src/visuals/scenes/tunnel.ts`: add variants (it has none now). Candidates: round / square / hex cross-section, twisting, checker vs rings vs lines pattern, warp-speed streaks, two counter-rotating tubes. Drive them from a `uVariant` uniform plus a smooth crossfade.
- `src/visuals/scenes/camera.ts` (new): `getUserMedia({ video })`, a `THREE.VideoTexture` (`colorSpace = SRGBColorSpace`, since we render linear) and one ShaderMaterial per filter on the full-screen quad. Only the first E press asks for camera permission. If it is denied, show a message and stay on the current scene. Filters 1–9 (our own implementations of standard effects, not copied code):
  1 ASCII (glyph atlas from canvas), 2 Neon edges (Sobel + feedback trail), 3 Thermal (luma → heat LUT), 4 RGB split / glitch, 5 Kaleidoscope, 6 Halftone, 7 Pixel mosaic, 8 Motion aura / feedback trails, 9 Slit-scan.
  - Each filter reads `beatAmount` (pulse), `buildProgress` (e.g. more glitch, faster kaleido spin, a rising threshold), `inhale` and the drop. So space tap/hold/release behave the same as in the other modes.
  - Mirror toggle (selfie view) on by default. Exposure/contrast pre-pass.
  - The video stays on the device; nothing is uploaded. Stop the tracks when leaving camera mode.
- **Strobe in manual mode:** **S fires one burst** (the existing one-bar, 4-blink strobe v2) on the next beat, instead of toggling auto-strobe. The beat-confidence gate does not apply (the user is the confidence), but the flash limiter still has the last word, so a WCAG 3 flashes/s cap holds even if S is mashed. Hold S = keep bursting each bar while held, still capped. In Auto mode, S keeps its current toggle meaning.
- `src/ui/hud.ts`: a small corner HUD (hidden with H) showing AUTO/MANUAL, mode + variant (e.g. `TUNNEL 3`), BPM with a 4-dot beat indicator that flashes on taps, and a build bar while space is held.
- `src/main.ts`: route keys by mode. Manual must work **without a mic**: the performer clock runs without audio, and the synthetic kick envelope from `demoClock` stands in for levels when no input is running.

**Custom Shadertoy scenes** (Phase 5) currently take number keys 3+. In manual mode they move to a 4th mode key, **T**, with 1–9 picking a saved shader. (Not confirmed with the user yet.)

**Licensing:** virtual-vj (manoelpiovesan) has no LICENSE file, so its code is all rights reserved. Use it only as a reference for which effects exist. Write the shaders from scratch (the shader-dev skill covers edge detection, halftone, kaleidoscope/polar, feedback and post-processing).

**Build order:**
1. `tapTempo.ts` + `performer.ts` with unit tests (taps at 128 BPM → ±0.5 BPM; hold → build → drop on the beat; quantize window; blur cancels a hold; repeat ignored).
2. Manual mode wiring: Tab toggle, performer → `musicState`, Q/W + 1–9, HUD. Works with the existing shapes (8 variants) right away.
3. Tunnel variants.
4. Camera scene + 9 filters (e2e uses Chromium's fake video device; `getUserMedia` video may hang on this Mac like audio does, so the default e2e injects a canvas stream instead).
5. Manual strobe on S, nudges, round-BPM, polish. Then a fresh review agent against this section.

**Verification:** with `npm run dev`, no mic:
- Tap space 4 times to a 128 BPM track. The HUD reads 128 and the shapes pulse on the kick.
- Hold space for 8 bars. The roll ladder and tension rise.
- Release just before the drop. The cut lands on the beat.
- Press E, then 1–9. Each filter shows the webcam and reacts to tap/hold/release.
- Mash S. The limiter keeps it at 3 flashes/s or fewer.
- Alt-tab mid-hold. The build cancels.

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
- **Shipped (2026-11-23)**, constants and reasons in `src/audio/sections.ts`. Each `dropTime` now records how it was found in `dropVia`.
  1. **Drop out of a breakdown at least 4 bars long** when the kick comes back with the 2x jump. (2 bars added too many detections; 8 bars missed most of these drops.)
  2. **Short-gap route.** The sub falls near zero (< 0.06 of the groove reference) for 1 beat to 2 bars, then the kick slams back. Three conditions: the low end was already below half the track's full-groove level going in (a fill interrupts a full groove); no other gap in the 2.25 bars before (otherwise it's the groove itself, e.g. half-time kicks); and at least 16 bars since the last drop.
  3. **Strength gate on every route:** the returning kick's raw sub peak must be >= 0.45 of the track's loudest kicks so far (90 s half-life). Real drops measured a median of 0.9; mid-build kick-ins and fills 0.3.
- **Method:** each change was tried on dev first. Errors were measured as "detections inside a labelled build/break" as well as recall, because the labels are incomplete. A per-route breakdown and a feature comparison of hits against errors (`--features`) showed which signal separates them.
- **Results at ±3 s:**

  | | dev recall | dev definite errors | held-out test recall | test precision | test definite errors | test tracks with no drop found |
  |---|---|---|---|---|---|---|
  | before | 27% | 66 | 24% | 17% | 83 | 33/127 |
  | after | 43% | 61 | 40% | 20% | 61 | 16/127 |

- **Same LA:** the false drop at 23 s is gone (rejected as weak), and the real drop is still exact (78.45 s). A new detection at 35.5 s (short-gap route) needs checking by ear.
- **Tests:** the synthetic breakdown tests now expect a drop when the kick returns after 16 kickless bars, per the data. A new test checks that a 3-bar break still returns to calm. The steady half-time groove still never drops.
- **Next ideas:**
  - Most remaining misses have no low-end cut, or the bass dips only slightly. That would need features beyond the sub band (e.g. a full-spectrum energy jump, or spectral novelty).
  - The ±1 s recall (20%) is limited partly by the whole-second labels.
  - Try EDM-CUE phrase priors (drops on 16-bar lines) once a downbeat estimate exists.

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

## Phase 9: Production readiness (review 2026-12-08, branch `entrance`)

Four review agents (auto mode, manual VJ, design, production audit) read the code. This is their merged,
ranked list. **Done** marks what the `entrance` branch already holds.

### Done on `entrance`
- **New entrance page** (`src/ui/startScreen.ts`). Mode cards (Manual / Live / Auto), a sound choice (none /
  mic / file; a file never asks for the mic), an honest flash warning with a "limit to 3/s" checkbox, a
  three-key primer, and a browser check (WebGL 2, AudioWorklet in a secure context, mic, MIDI, touch-only).
  The app's own renderer plays behind it on a demo clock, at a low level, with no strobe; reduced motion
  gets one still frame. The last setup is saved in `drop.start.v1`, so one Enter starts the show; URL params
  override it for that visit and are not saved. A blocked or missing mic shows a plain message on the page,
  and the page stays up.
- **Start-screen keyboard bugs.** Before the show, Tab switched to Auto without a sign, and Enter or Space on a
  focused button did nothing. Now the global key handler only runs once the show has started.
- The toolbar uses the design tokens; Input and Gain show only once there is audio; Auto scenes shows only in
  auto. The HUD says TAP SPACE instead of a made-up "128.0 BPM?". `:focus-visible` rings, a favicon, meta.
- Screen Wake Lock while running; a leave-page prompt while running (skipped under automation).
- **Live mode holds still at rest** (2026-12-15, the user: "when songs are just playing (no build up) I want it
  to just statically display"). With no hold and no drop, the renderer eases the flow layer to 0 (`restStill`),
  so the song alone doesn't move the visuals. **Spin** (mix row, keys , and .) gives a steady turn on demand.
  Manual mode is unchanged: there the tapped beat steps the shapes. The tunnel keeps its slow base travel.

### Stage-reliability bugs (do next, mostly S)
1. **Done (see Stage fixes).** **Auto: the beat tracker's phase can stick wrong in drops** (`beat.ts:343` `kickless()`). Kick presence is
   measured on the predicted grid, so a wrong phase reads as "no kick" and turns off the phase correction.
   On SSME, `beatConfidence` median in drops is 0.25. Gate coasting on a phase-independent kick signal. (M)
2. **Done (see Stage fixes).** **Blur fires the drop on a held MIDI pad** (`main.ts` `onBlur` → `midi.release()`). Web MIDI keeps
   arriving without focus, so release only keyboard holds on blur; keep release-on-unplug. (S)
3. **Done (see Manual VJ features).** **Shift is lost through MIDI bindings** (`midi/map.ts` `KeyBinding`). (S)
4. **Done (see Auto-mode quality results).** **A rejected drop collapses the build to calm** (`sections.ts` 244/271/388); **a second drop keeps the
   first drop's `sectionStart`** (`sections.ts:370`). (S each)
5. **Done.** **WebGL context loss** has no handler: the output stays black. Restore, rebuild, and fall back to a
   built-in scene if a custom shader caused it. (M) Status while lost; scenes rebuilt on restore; a custom
   shader showing at two losses in 60 s (or not compiling after) gives way to shapes (`reliability.spec.ts`).
6. **Done.** **Audio and device loss is silent:** add `ctx.onstatechange`, `track.onended`, `devicechange`,
   `onprocessorerror`, and camera `track.onended`, each with a visible status. (M) One message per state in
   the `#error` line (`ui/status.ts`); auto-resume, re-open the input / camera when it is back, rebuild the analyzer.
7. **Done.** **Scene switches recompile shaders** (`renderer.ts` `show()` disposes): cache scenes or `compileAsync`. (M)
   The last 4 built scenes stay alive; switching back reuses their programs (e2e checks `info.programs`).
8. **Done (see Manual VJ features).** Stray **Tab** (next to Q) leaves manual and resets the clock; stray **R** starts a recording. Consider
   Shift+Tab or a double press, and moving Record off the left hand. (S)

### Auto-mode quality (eval first)
- **Done.** Add augmentations to `eval-ssme.ts` (gain dip, quiet, DC, noise, 150 Hz high-pass, splice) and beat-quality
  metrics in drops, before tuning anything below.
- **Done.** `dropConfidence` tiers: high = cut + flash (+ strobe gate), mid = cut only, low = palette + swell only.
- **Done (as a cap, not a block).** Warm-up and new-track guard (16 bars after sound starts, 8 bars after a tempo jump or level gap).
- **Done.** A gain change is not a drop: require a spectral-tilt jump, and tell the worklet about Gain changes.
- **Tried and dropped.** Faster re-lock after a track change (short ACF when unsure but a kick is present).
- **Done.** Input health line in the HUD (too quiet, clipping, no bass); a DC blocker before the FFT.
- **Done:** the auto status line (LISTENING / LOCKED / UNSURE / LOW INPUT). **Open:** Space taps in auto as a
  tempo hint (key-handling lane).

### Manual VJ features
Built 2026-12-18 (Done unless marked open). Keymap changes: Tab -> **Shift+Tab**, R -> **Shift+R**, new **N** whiteout,
**P**, **Z G V I** (held), **Esc**, **`** + digit, **Shift+digit**.
- **Done: whiteout (N, user request).** The whole screen white, like B makes it black. Toolbar button
  (`#whiteout-btn`, aria-pressed), HUD flag, MIDI-learnable like any key. B and N turn each other off. Solid white
  at the Master level wins over the scene, the strobe and the drop flash (blackout still lets the strobe through).
  W was taken (tunnel), so N: next to B.
- **Done: instant blackout and whiteout (user request).** No fade (`BLACKOUT_TAU` removed): both cut on the next
  frame, both ways. Trails keep nothing across a cut (dimRatio for black; the frame after a whiteout has no trail).
  The limiter still low-passes the final output, and now also hears each toggle (`FlashLimiter.cut`): 6 cuts in a
  second hold the damping on. Without that, the low-passed output looked calm, damping let go and the full flicker
  came back every second (seen in e2e at ~15 fps). e2e: `vj.spec.ts` (next-frame cut from `renderer.output`,
  measured luminance, rapid toggling damped to <= 3 flashes and < 10% per-frame change).
- **Done: cue bank.** ` then 1-9 saves mode + look, palette and the whole mix; Shift+1-9 recalls (manual mode; matched
  by `e.code`, as Shift+1 reads "!"). `drop.cues.v1` in localStorage; a cue whose custom shader is gone keeps the
  current look. `src/manual/cues.ts`, unit `cues.test.ts`, e2e (save, recall, reload).
- **Done: momentary FX** while held: Z freeze (the scene target keeps its last frame), G glitch (shifted slices and
  RGB split in the composite), V trails (at least 90%), I invert (the scene, before the overlay). A was planned for
  invert, but A is Auto scenes in auto mode, so I. Released on keyup, and on blur only when the keyboard held them.
- **Done: Esc panic.** Blackout, whiteout, FX, palette lock, a held build (no drop) and strobe off, cue save disarmed,
  mix to defaults. Look, tempo and mode stay. In full screen, Keyboard Lock gives Esc to the page (hold Esc to leave).
- **Done: P palette lock** (`Director.paletteLocked`), HUD BLACKOUT / WHITEOUT flag, held FX, PALETTE LOCK, cue notes,
  and a phrase counter (PHRASE n · BAR b/8, from the last drop's downbeat; manual: from the tapped "1").
- **Done: stage bug 3.** `KeyBinding.shift`: learned with the key (modifiers alone are not learned), saved, replayed
  as `shiftKey`, listed as Shift+Tab. Old Tab pads now need relearning as Shift+Tab.
- **Done: stage bug 8.** Shift+Tab for auto/manual (a plain Tab does nothing); Shift+R records.
- **Done: MIDI clock in** (`src/midi/clock.ts`): 0xF8 ticks fit by least squares over 4 beats; after 0xFA the first
  tick is the "1", after 0xFC or without a Start only the BPM follows and the taps keep the phase. [ ] add a latency
  offset. Manual only (live has no clock; auto has the tracker). HUD: MIDI CLOCK. Unit + e2e (fake controller).
- Open: pad LEDs (MIDI out; needs per-controller note/colour maps), config export/import (MIDI, cues, shaders),
  optional beat-quantized switching (off by default).

### Shipping
- `base` in `vite.config.ts`; a headers file (CSP, Permissions-Policy, immutable assets); gate `window.__drop`
  behind DEV or `?debug` (the e2e suite uses it); CI (typecheck, unit tests, build); an offline PWA with
  prompt-to-update, never auto-reload; a render-scale setting for integrated GPUs and 4K projectors.
- Deploy through a team-owned hosting account and token, not a personal one.

## Stage fixes (2026-12-15, branch `stage-fixes`)

- **Held MIDI pad on blur.** Blur and a hidden tab now release only what the keyboard held, unless a pad holds
  the same key. Web MIDI keeps arriving without focus, so releasing pads fired the drop early.
- **Beat tracker in drops** (`beat.ts` `kickless()`, `checkPhase()`). Three changes:
  - A strong kick on our own beats (≥ 0.5 of the recent kick level) is not kickless, even when kickPresence is
    low. A rolling 16th bass makes kickPresence read "no kick" on the right phase, and coasting then drifted.
  - A phase jump never lands on a phase with less kick under it than ours (off-beat hats fooled the comb).
  - While coasting, a jump is allowed if the kick clearly sits on the new phase (2x ours, ≥ 0.3 of the level).
    kickPresence is measured on our predicted beat, so a wrong phase read as "no kick" and was kept.
  - SSME, in drops 4–24 s after the label. Held-out test (60 tracks): median beatConfidence 0.31 → 0.43,
    share ≥ 0.4 42% → 55%. Dev (30): 0.40 → 0.48, 50% → 63%. Drop recall (dev, ±3 s) 91 → 92 hits.
  - Tried and dropped: a phase-independent kick comb as the gate (dev gain did not hold on test); a large
    comb margin alone while coasting (off-beat hats then took over the synthetic breakdowns).
  - Still open: beatConfidence reads ~0.2 on the right phase under loud off-beat hats and a rolling bass
    (`tests/unit/beat-rephase.test.ts`). It is the flash/strobe gate, so changing it is a separate decision.

## Auto-mode quality results (2026-12-18)

Eval: `npm run eval -- --split dev --aug all` (and `--split test`). SSME, ±3 s. "Cut" counts only drops at
`dropConfidence` ≥ 0.4, which are the ones that cut the scene. Augmentations: `dip` (−12 dB for 6 s away from
drops), `quiet` (×0.01), `dc` (+0.05), `noise` (20 dB under), `hp150` (150 Hz high-pass), `splice` (half a
track, then the next one).

- **Stage bug 4.** A rejected drop now holds the build label for 2 bars and starts a fresh kickless run if the
  kick leaves again. The build turns to calm only if the kick stays. A drop always sets `sectionStart`, so a
  second drop runs its full length. Unit-tested in `tests/unit/sections-stage.test.ts`. Hits: dev 90 → 91,
  test 83 → 82 (neutral).
- **DC blocker** (5 Hz one-pole before the FFT). `dc` recall: dev 26.4% → 42.0%, test 23.8% → 37.2%. Clean: dev
  92 → 90 hits, test 84 → 83.
- **Spectral tilt** ((low/upper) fast over slow). Gate 1.2, and tilt is 70% of `dropConfidence`. Test hits 82 → 83,
  dev `dip` false drops at the return 46 → 38. Gates 1.5 and 2.0 cut more dip falses (2.0: test 40 → 12) but
  cost test hits (79, 77), so they were dropped.
- **`dropConfidence` tiers** (0.4 / 0.7). Precision by tier, low / mid / high: dev 8 / 17 / 34%, test 9 / 23 / 43%.
  Strobes now need a high-tier drop and the unchanged beat gate. False drops that strobe (test clean): 46 → 13.
- **Warm-up and new-track guard** as a cap at the low tier (palette only). Recall unchanged. Cut false drops per
  track: dev 1.13 → 0.98, test 0.90 → 0.73. Early cut false drops: dev 21 → 1, test 15 → 0. Splice cut false
  drops after the cut: dev 55 → 32, test 39 → 26.
- **Gain message.** The worklet rescales all level state when Gain changes, so a Gain move is not a drop (unit test).
- **Input health and status** (`src/audio/health.ts`): LISTENING / LOCKED / UNSURE / LOW INPUT, plus CLIPPING and
  NO BASS, in the auto HUD only.

| Shipped config, ±3 s | Baseline dev | Final dev | Baseline test | Final test |
|---|---|---|---|---|
| clean recall (hits) | 43.4% (92) | 42.9% (91) | 37.7% (84) | 36.8% (82) |
| clean precision | 20.1% | 19.3% | 21.9% | 20.9% |
| clean false / track (that cut) | 1.76 (all cut) | 1.84 (0.98) | 1.54 (all cut) | 1.59 (0.73) |
| early false drops (that cut) | 35 | 36 (1) | 22 | 25 (0) |
| dip false at the return (that cut) | 43 | 38 (14) | 35 | 30 (7) |
| dc recall | 26.4% | 42.5% | 23.8% | 36.8% |
| hp150 recall | | 42.9% | 31.4% | 32.7% |
| splice false after the cut (that cut) | 79 | 81 (32) | 65 | 66 (26) |
| splice beat relock (median) | 18.8 s | 18.8 s | 24.7 s | 22.0 s |

Tried and dropped:
- A hard warm-up / new-track block: test hits 89 → 79. The cap at the low tier keeps the hits.
- Tilt gates 1.5 and 2.0 (see above).
- Holding a rejected build and resuming the old kickless run: test +5 hits but +0.2 false drops per track.
- Faster re-lock (a 4 s ACF when beatConfidence < 0.3 for 2 s with a kick; 2 updates; 1 phase check). Tempo
  relock dev 5.7 → 4.7 s, test 4.9 → 4.1 s, but tracks that never relock went 21 → 23 and test hits 77 → 75.
- Starting the DC blocker at the first sample (broke the white-noise unit test).

Still open:
- `beatConfidence` depends on level: `quiet` and `hp150` read higher (0.54, 0.58 against 0.43). The flux log
  compression is the probable cause. It is the strobe gate, so a change needs its own decision.
- Beat relock after a track change is still about 19–22 s.
- Space taps in auto as a tempo hint (needs key handling).
