# Music Universe 3D: architecture

This document explains how the parts of the system work together. The [README](../README.md) covers installation and daily use.

## Overview

The system has two parts:

1. **The web app** (`frontend/`). React, TypeScript and Vite for the interface, Three.js through React Three Fiber and Drei for the 3D scene, Zustand for state, Tailwind CSS for styling and the Web Audio API for playback and analysis.
2. **The local service** (`backend/`). FastAPI runs Demucs on PyTorch for uploaded songs and stores the results. Live AI uses Open-Unmix HQ on short windows of stereo audio without storing the input. The optional audio bridge reads local interface channels. Live connections are local only.

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web app
  participant S as Separation service
  participant D as Demucs
  U->>W: choose a song
  W->>W: check type and size
  W->>S: POST /api/tracks (upload with progress)
  S->>S: check format, length, cache key
  alt already separated
    S-->>W: completed, list of parts
  else new song
    S-->>W: queued
    S->>D: separate (background worker)
    loop every 0.8 s
      W->>S: GET /api/tracks/{id}
      S-->>W: stage and progress
    end
  end
  W->>S: GET each part (FLAC)
  W->>W: decode all parts, start them together
  W->>U: sound and 3D scene in sync
```

When the service is not running, an uploaded song is played and shown as one combined shape ("Full mix"). The *Demo signals* button loads a generated six-part test piece without the service.

## Web app

### Folders

| Folder | Responsibility |
|---|---|
| `app/` | `controller.ts` runs the main use cases (load demo, upload and separate, load a cached song, play, pause, seek, restart, start, switch and stop live input) and connects the audio engine, analysis and stores. `diagnostics.ts` registers read-only probes on `window.__MU3D__` for tests. |
| `api/` | Typed client for the separation service, including upload progress and cancellation. |
| `audio/` | `AudioEngine.ts` (playback and live analysis), `graph.ts` (shared analyser and tap helpers), `fileValidation.ts`, `demo/` (generated demo song), `live/` (browser capture, the Live Mix/AI/Studio graphs, service clients, binary formats, playout scheduler, Studio mapping rules) and `analysis/` (per-part feature extraction, the calibrated spectrum and the waterfall history). |
| `instruments/` | One React component per instrument shape, colour palettes and the instrument registry. |
| `scenes/` | Canvas, camera, orbit layout, central anchor, background environments, post-processing, quality governor and presets. |
| `shaders/` | Shared GLSL snippets and material factories. |
| `state/` | Zustand stores: `playerStore` (track and transport), `stemsStore` (parts, selection, solo/mute/visibility), `settingsStore` (visual settings, saved in the browser), `uiStore` (panels, dialogs, notices, live quality level) and `liveStore` (live input status, devices, errors). |
| `components/` | Interface: top bar, instrument panel and card, settings panel, transport bar, live input dialog and live bar, *Show controls* corner, welcome screen, processing overlay, help dialog, notifications. |

### Playback and synchronisation

`AudioEngine` decodes every part into an `AudioBuffer` and builds this graph per part:

```text
source ──► analyser                          (visual analysis, taken before solo/mute)
   ├─────► stereo tap                        (Soundstage: left, right and side analysers, before solo/mute)
   └─────► part gain ──► master gain ──► speakers
```

The stereo tap is a `ChannelSplitterNode` feeding three analysers (FFT size 8192): left, right and the side signal `(L - R) / 2`, built with two gains of +0.5 and -0.5. Mono files get a single analyser. The tap only listens: it has no path to the speakers, so the Soundstage can never change what you hear.

- **One clock.** The `AudioContext` clock is the only timeline. The playback position is always calculated as `offset + (context.currentTime - startedAt)`. Nothing counts animation frames, so the picture cannot drift away from the sound.
- **One start call for all parts.** Play, seek and restart stop all sources and create new ones that start with the same `start(when, offset)`, with `when` slightly in the future. All parts therefore begin on the same audio sample. The tests read these values back and check that they are identical for every part.
- **Solo and mute** only change the part gains, with a short ramp to avoid clicks. Mute always wins over solo. Because the analysers sit before the gains, a muted part keeps its analysis. Its shape dims to show that it is not heard, but it stays in place.
- **Changing songs** stops and disconnects all nodes, drops all buffer references and ignores late `ended` events from the old song. A counter of live buffers (using `FinalizationRegistry`) lets the browser tests confirm that old songs are really freed.

### Live input

`audio/live/LiveCapture.ts` opens and closes one browser input (microphone, USB audio interface or mixing desk) with `getUserMedia`. It has no Web Audio code and takes `navigator.mediaDevices` through a small interface, so unit tests pass a fake. `audio/live/rigs.ts` builds the Web Audio graph for each of the three live modes behind one `LiveRig` interface (`parts`, `inputTap`, `mixTap`, `spectrumSources()`, `channelLevels()`, `stats()`, `dispose()`). `AudioEngine.loadLiveRig()` installs a rig like a song: the analysis, the Soundstage and the Spectrum read its parts exactly as they read the parts of a file.

```text
Live Mix     MediaStream ─► source ─► analyser + stereo tap                       (one part, "Live input")

Live Studio  MediaStream ─┐
             bridge audio ┴► splitter ─► per-channel meters
                                  └─► one gain (mono) or merger (stereo pair) per instrument
                                        ─► analyser + stereo tap, and the "all" bus

Live AI      MediaStream ─► source ─► input tap ("now")
                              └─► capture worklet ─► WebSocket ─► AI service on 127.0.0.1
             AI service ─► WebSocket ─► playout scheduler ─► one buffer source per part and the delayed whole input
                                                             ─► analyser + stereo tap per part, and the "all" bus

None of these graphs has a path to the master gain or the speakers.
```

- **Permission only on Start.** Nothing calls `getUserMedia` until the user presses Start, after the dialog has explained what happens. The device list (`enumerateDevices`) is read only after the user opens the dialog. Live AI checks that the service reports support for the expected model before it asks for the microphone. The actual download and speed check happen afterwards and can still fail. The audio bridge does not use browser permission: the service opens the interface only when Start is pressed and closes it on Stop.
- **Raw sound.** Mix and AI prefer `channelCount: { ideal: 2 }`. Studio prefers 32, not an exact requirement. The app requests no `echoCancellation`, `noiseSuppression` or `autoGainControl` and reports processing left on by the browser. Channel counts from `track.getSettings()` are hints, not proof of signal.
- **Not monitored.** No live graph reaches the master gain or the speakers. Analysers and the capture worklet are pulled by the audio thread without an output connection (the worklet feeds a 32-sample analyser that is never read). Volume, solo and mute do not apply.
- **Clock.** In the engine state `live`, `getCurrentTime()` returns the time since the input started, from the same `AudioContext` clock.
- **Races and clean-up.** Every start gets a token, in `LiveCapture` and in the controller. A stream, service message or bridge block that arrives after a newer start, a stop or a file load is ignored and released. Stopping closes the WebSockets (after a `stop` message), posts `stop` to the worklet, disconnects every node and stops every track. A track `ended` event, a closed bridge or a bridge that stops sending sound stops live input and tells the user.
- **Errors.** Browser errors (`NotAllowedError`, `NotFoundError`, `OverconstrainedError`, `NotReadableError`, insecure page, missing API) and service errors (not running, old version, model missing, interface gone) each get a plain message that says what to do.
- **Permissions-Policy.** The service and the Vite servers send `microphone=(self), camera=(), geolocation=(), display-capture=()`.

#### Live AI

1. The capture worklet (`loadCaptureWorklet`, loaded from a Blob URL once per context) posts 4096-frame stereo blocks with their `currentFrame`. After eight unacknowledged blocks it skips and counts new blocks until the main thread catches up. `AiRig.stream()` takes the first block's frame as the origin of the timeline.
2. `LiveAIClient` sends each block as `MU3A` (16-byte header: magic, frame count, start frame; then interleaved float32). When more than 1 MiB (about 3 seconds) is waiting, it skips the block and counts it; the service fills gaps with silence. Browser service clients and the Vite proxy require loopback addresses. The service also checks the requesting client and page origin.
3. The service (`backend/live/streaming.py`) keeps one window plus two hops in a ring. It takes the newest complete hop, counts skipped hops, and returns only the region with context on both sides for all four sources. At start it measures the second of two passes to choose a hop with 30% headroom. At most three results wait for delivery; the oldest is dropped and counted.
4. Results come back as `MU3S` (32-byte header: magic, frames, group count, sequence, start in seconds, skipped seconds; then planar float32 per group and channel). Group 0 is the input itself, then one group per source.
5. `PlayoutScheduler` places every group of a result on the same sample: `origin + start + delay`. The delay is the service's estimate plus 0.5 s. A result that arrives late is cut to the part still in the future, and the delay is raised by the lateness plus a 0.5 s margin (up to 30 s); a result entirely in the past is dropped. Because the delayed input and all parts share one start time, the parts stay in sync with each other and with the "whole input, delayed" signal.
6. If the service fails, the controller keeps the same `MediaStream` and installs a `MixRig`, so the user does not have to grant permission again.

`backend/separation/umxhq.py` uses the four [Open-Unmix HQ checkpoints](https://zenodo.org/records/3370489) with [published MIT terms](https://api.datacite.org/dois/10.5281/zenodo.3370489). PyTorch checks the hash prefixes on download and loads only weights. Each four-second window uses one 44.1 kHz stereo STFT (4096-sample Hann, 1024-sample hop). Four bidirectional networks estimate masks; proportional masks share the mixture phase and sum to one, with unassigned bins sent to Other. Inverse STFT returns stereo parts of the original length. This avoids a separate torchaudio dependency and iterative filtering, at the cost of possible bleed and changes between windows. These are estimates, not isolated studio recordings. The file separation models are not used for live input.

#### Live Studio

`studio.ts` supports up to 32 inputs and 32 instrument rows. A row is a mono channel or an ordered pair of distinct channels. `defaultAssignments()` joins named "X left"/"X right" inputs. `kindFromName()` uses names only, never the sound. Before permission, two choices are provisional. `resizeMapping()` preserves valid mappings and adds newly discovered channels. The selected device must match the active one to apply edits. `StudioRig.remap()` rebuilds only the instrument nodes, leaving channel meters and capture running.

**Browser.** For mono and stereo, a `MediaStreamAudioSourceNode` feeds a `ChannelSplitterNode`. In a Chromium test a synthetic four-channel stream reported four inputs but this node mixed them down to two. For wider or unknown inputs, `openStudioFrames()` therefore checks for audio support in `MediaStreamTrackProcessor`. It requests an eight-frame queue, checks the first `AudioData` frame for actual width, then copies discrete planes into one scheduled `AudioBuffer` per frame. The reader is cancelled on disposal and frames are closed after use. If a known multichannel stream delivers no frame within five seconds, Studio stops with a bridge suggestion instead of silently using a downmix. If the API is unavailable or video-only, ordinary Web Audio uses the reported count with a warning for wider inputs. If neither source reports a width, only input 1 is used. Check the meters: a channel may be silent or the driver may have reduced the feed. No missing channels are synthesized.

**Local audio bridge.** `backend/live/bridge.py` opens the device through python-sounddevice and PortAudio. The service resamples to the page's sample rate and sends `MU3B` blocks (16-byte header: magic, channel count, frames, sequence; then interleaved float32). Its queue holds at most 0.5 s and drops the oldest audio when the page is slow. Bridge blocks and direct browser frames share a `PlayoutScheduler` with an initial 0.15 s lead. A gap over one second resets the timeline to avoid permanently late streams.

### Spectrum

`audio/analysis/spectrum.ts` turns the stereo taps that already exist for every part (8192-point FFT, Blackman window, no analyser smoothing) into a calibrated spectrum:

- **Calibration.** `AnalyserNode` returns `20·log10(|X|/N)` per bin. For a sine of amplitude A at a bin centre this is `A/2 · 0.42` (the Blackman coherent gain), so the view adds `20·log10(2/0.42)` dB: a full-scale sine reads 0 dBFS.
- **Power, not decibels.** Bins are converted to power before anything is combined. *Combined* is the average power of left and right, so opposite-phase content keeps its level; it is never the decibel average or a sum of samples.
- **Peak and bands.** The loudest frequency is interpolated from the peak bin and its neighbours, and its level is the sum of the whole main lobe divided by the window's mean square, so it does not depend on where the tone falls between bins. Octave bands are the summed power from `centre/√2` to `centre·√2`.
- **Display.** One value per pixel column on a log frequency axis from 20 Hz to `min(22 kHz, Nyquist)`; columns narrower than a bin interpolate, columns wider than a bin take the loudest bin. Smoothing (0.12 s), peak hold (1.5 s, then 12 dB/s) and the readout (every 250 ms) all run on elapsed time.
- **Sources.** `AudioEngine.spectrumSources()` returns, for a file, the sum of all parts (`all`) and each part; for a live rig, what `LiveRig.spectrumSources()` offers. All taps sit before mute, solo and volume.
- **Timing.** `audio/analysis/spectrumSignal.ts` keeps one `SpectrumSignal` per tap, replacing the set on track changes and Studio remaps. `spectrumGroup()` pairs Live AI's delayed whole input with its separated parts. Selecting the undelayed input shows only that tap. A single mix has a single layer. The mix always comes from a measured tap, so cancellation between parts is preserved.
- **History.** `audio/analysis/spectrumHistory.ts` holds the waterfall's past in a fixed ring buffer of 201 slices (10 s at one slice per 50 ms of audio time) with 192 log-frequency columns per signal, allocated once per signal set. `advance()` runs once per frame with `AudioEngine.getCurrentTime()` and adds a slice only when the audio clock reaches the next 50 ms step, so the time axis follows the sound, not the frame rate. A late frame fills up to 0.25 s of missed slots with its own reading (one 8192-point reading already spans about 0.19 s); longer gaps stay empty. Nothing is added while paused. `AudioEngine.seekCount` changes on every seek and restart; a change of it, or time going backwards while running, clears the history. For live input the clock is the elapsed input time. With Live AI the measured taps are the delayed parts and the delayed whole input, so every layer of a slice shares one timeline, a fixed delay behind the input, and the note under the chart states that delay.
- **Plan.** `waterfallPlan()` decides what may be coloured: *loudest* and *parts* need at least two genuine parts and the mix selected; one selected part draws alone in its colour; a full mix alone (song without separation, Live Mix, Live AI input) is always one labelled layer; *level* colours the selected signal by a heat scale.
- **3D projection.** `scenes/spectrumScene.ts` draws an oblique waterfall in 2D canvas: frequency to the right, level up and time running diagonally back. `OrbitControls` on a stand-in camera supply azimuth, tilt and zoom; the eight corners of the box are fitted to the canvas, with a separate home pose for charts narrower than 520 px. When the canvas has spare height (all controls hidden, or a phone held upright), the vertical scale grows up to twice the fitted scale, so the chart fills the space; charts limited by height keep their proportions. Rows are read from the history from the front (now) backwards, combining `step` slices per row by their loudest value. *Loudest part* stores the index of the loudest part per cell; the cell is grey where the mix is below -100 dBFS or that part's visual is hidden. *Each part* draws one see-through layer per part. *Lines* draws back to front with fading age, *Mountain landscape* fills shaded strips, and *Sonogram* paints every slice from above. Pointer inspection uses the projected front edge or floor.
- **Detail and cost.** Each style has four detail levels (frequency points × rows). `adapt()` lowers the level after more than 20 slow frames (drawing over 12 ms or a frame over 50 ms) and raises it after 360 fast frames. While paused or stopped the chart is redrawn only when its size, history, options, parts or camera change.
- **Rendering.** Both 3D and Flat share `SpectrumView`'s signals and history and a single `requestAnimationFrame` loop that also calls `driveAnalysis()`. The Universe/Soundstage WebGL canvas stays mounted but hidden with `frameloop="never"`. This avoids a second WebGL context and leaves the audio graph untouched. Switching displays disposes the chart controls, observer and old frame loop; the history keeps running in both. Spectrum measures its own frame rate.

### Analysis

`AnalysisEngine` runs one independent pipeline per part, once per animation frame, before anything is drawn. Each pipeline reads its own `AnalyserNode` (FFT size 2048) and produces an `AudioFeatures` object:

| Feature | How it is measured |
|---|---|
| `rms`, `peak` | From the time-domain samples |
| `level` | RMS in dBFS mapped from -58..-10 dB onto 0..1, with *Visual sensitivity* applied |
| `low`, `mid`, `high` | Energy in 20-250 Hz, 250-2000 Hz and 2-16 kHz |
| `flux` | Spectral flux (positive change in the spectrum), normalised against its recent maximum |
| `onset`, `pulse` | Onset detector with an adaptive threshold (`mean + k * std` of recent flux), a refractory period and a loudness gate; `pulse` jumps on a hit and decays |
| `pitchHz`, `pitchConfidence` | YIN estimator in a Web Worker for vocals, bass, piano, guitar and strings; shown only above 0.8 confidence |
| `activity` | Slow "is this part playing" measure that drives prominence |
| `spectrum` | 32 log-spaced bands |

All values are smoothed with separate attack and release times (fast up, slower down), so shapes react quickly to a hit and settle without jitter. The smoothing runs on elapsed time, not on frame count, and one frame may advance it by up to one second, so on a slow machine drawing only a few frames per second a part that goes quiet still looks quiet on time. Global features (overall intensity, long-term intensity, crescendo, quiet passages and climax events) are derived from all parts together and drive the central anchor, background and shockwaves.

Feature objects are created once and updated in place. Instrument components read them inside `useFrame` and never during React rendering, so there is no React work and no garbage per frame.

**Why no AudioWorklet for analysis?** The analysers already run on the audio thread, and the per-frame work on the main thread is a few small array operations (measured median 2.5 to 3.2 ms for the whole app per frame). Pitch detection, the heaviest step, runs in a Web Worker. An AudioWorklet would add complexity without a measurable gain. The trade-off: analysis samples once per drawn frame, so at very low frame rates (below about 20 fps) a very short hit can fall between two samples. Live AI uses a small AudioWorklet to capture timestamped blocks independently of rendering and count any skipped blocks.

### Soundstage analysis

`audio/analysis/soundstage.ts` holds `StereoFieldExtractor`, a pure class with no Web Audio dependency, so the unit tests run it on generated signals exactly as the browser does. `AnalysisEngine` feeds it from the stereo tap only while the Soundstage view is open and the music plays, at most 30 times a second per part. Pausing freezes the picture so it can be studied.

Each part's update reads three 8192-point spectra and waveforms, which is the most expensive step. To keep frames short, the parts take turns (round robin): one frame spends about 3 ms on them, or up to 15% of the frame time when frames are far apart, and always updates at least one part. Every part keeps its own elapsed time since its last update and passes it to the extractor, so the smoothing and the evidence timers stay correct when a part waits a frame. `analysisEngine.stageCost` records the measured read time, calculation time and parts updated per frame; the `soundstage` diagnostics probe exposes it.

| Reading | How it is measured | Status |
|---|---|---|
| Frequency bands | 28 log-spaced bands from 20 Hz up to 22 kHz (or the Nyquist frequency of the file). Bins that straddle a band edge are shared by their overlap, so low notes land in the right band even with few FFT bins. | Measured |
| Energy | Mean of left and right power per band, in dB, mapped onto 0..1 | Measured |
| Position (pan) | `(4/π)·atan2(√R, √L) - 1` from smoothed band powers: the exact inverse of the constant-power pan law | Measured |
| Width | `1 - correlation`, with `correlation = C / √(L·R)` and `C = (L + R)/2 - 2·S` from the side power `S`. A sound in one channel only counts as a point source, not as wide. | Measured |
| Range | Bands within 20 dB of the loudest band | Measured |
| Evidence | *mono file*, *identical* (side signal below 10⁻⁵ of the total for 95% of the audible time), *waiting* (less than 0.5 s heard) or *stereo* | Measured |
| Depth | Weighted mean of up to three clues (below), smoothed over 1.5 s | **Estimate** |

Every stereo comparison uses powers only: left, right and side spectra, and the time-domain powers of left, right and side. Cross-products of left and right samples are never used, because separate `AnalyserNode`s can be read one audio block (128 samples) apart. A unit test reads the right channel 128 samples late and checks that identical channels still count as identical.

The depth clues:

| Clue | Weight | Measured as |
|---|---|---|
| Diffuse | 0.45 | Loudness-weighted mean of `1 - correlation` per band, over a slow (5 s) window |
| Reverb build-up | 0.35 | How much more alike left and right are during the first 70 ms of a note than overall. Needs at least 3 notes. A wide but dry recording is equally wide at the attack, so it does not count as reverb. |
| Fade speed | 0.2 | Median fade rate (dB per second) of recent notes. A note only counts when its level drops at least 10 dB and keeps falling, so held and repeated notes are ignored. |

Confidence is *medium* with at least two clues on a separated stereo part, *low* with one clue or for mixtures (*other*, *mix*) and mono files, and *none* without clues. The texts in `components/soundstageText.ts` turn these values into plain language for the table, the notes and the legend.

The demo song (`audio/demo/stereoMix.ts`) is rendered to stereo with a known placement: constant-power panning plus a deterministic Freeverb-style reverb. Its mid signal is scaled to the original mono peak, so the Universe view and its tests behave as before.

### Instrument shapes as plug-ins

Every shape receives the same props:

```ts
interface InstrumentVisualProps {
  features: AudioFeatures     // this part only
  global: GlobalFeatures      // whole song
  palette: InstrumentPalette  // colours from the active theme
  dynamics: RefObject<InstrumentDynamics> // selection highlight, brightness, motion strength
  density: number             // particle budget
  detail: QualityLevel        // low, medium or high
}
```

Shapes are registered in `instruments/index.ts`:

```ts
registerInstrument({ kind: 'piano', visual: 'Floating crystals lit by notes', radius: 2.4, Component: PianoCrystals })
```

The scene (`scenes/InstrumentLayer.tsx` and `InstrumentSlot.tsx`) asks the registry for the shape of each loaded part. It places the shape on the orbit, adds the selection halo, label, click target and prominence, and passes the props. **To add an instrument,** add its kind to `StemKind` in `audio/types.ts`, write a component that uses `InstrumentVisualProps`, add a palette and register it. The rendering engine does not change. Unknown part names fall back to the "other" shape.

### Scene composition

- Parts sit evenly on a slowly turning ring around the central anchor (`orbitLayout.ts`). The ring size depends on the number of parts.
- A part that is playing moves slightly inward and upward and grows a little. The movement is limited so parts never cross into each other's space.
- The central anchor and background react to the whole song. A detected climax sends a shockwave ring through the scene. Quiet passages calm the background.
- Presets (`scenes/presets.ts`) set the environment (galaxy, neon grid, crystal field), colour theme, glow and animation strength. Switching presets only changes materials and settings. Playback is not touched.
- Camera: Drei `OrbitControls` (rotate, zoom, pan, optional automatic orbit), with an animated *Reset camera* and *Focus* on the selected part.
- Narrow or portrait windows: the vertical viewing angle widens (`fovForAspect`, up to 80 degrees) so the horizontal view matches a 16:10 window and the whole ring stays visible. The settings panel starts closed below 1100 px and both side panels below 760 px. Instrument labels live inside the 3D area's own stacking layer, so open panels always cover them.
- Hiding controls: `uiStore.controlsHidden` (button in the top bar, or `C`) sets `hidden` on the top bar, both side columns, the Soundstage legend, the Spectrum header and the part below its chart, and the bottom bar. Everything stays mounted and the individual panel flags (`leftPanelOpen`, `rightPanelOpen`, `spectrumSettingsOpen`, `spectrumDetailsOpen`) are not touched, so playback, live capture, the waterfall history and every choice carry on unchanged. The freed space goes to the view: the 3D canvas already fills the window, the Soundstage framing follows the larger free area, and the Spectrum section drops its padding and fills the window. `components/ControlsRestore.tsx` shows *Show controls* in the top-right corner and, during live input, the live status with Stop. Dialogs, notices and the processing overlay sit outside this layer and are unaffected. The state is not saved, so the app always opens with its controls.

### Soundstage scene

`uiStore.viewMode` chooses between the Universe and the Soundstage. Both views read the same analysis and the same audio engine; switching only swaps the scene content and moves the camera. The view is not saved between visits, so the app always opens in the Universe.

- `scenes/soundstage/stageLayout.ts` maps readings onto a 16 × 11 × 10 stage: x = position, y = log frequency, z = depth (front is towards the listener).
- `SoundstageScene.tsx` draws one `InstancedMesh` per part with one glowing shape per frequency band. Shape width follows the band's stereo width, size and brightness follow its energy, and the length along the depth axis grows as the depth confidence drops. A floor ring marks each part's overall position. Muted parts dim, and other parts dim when one is selected. Labels that would cover each other are stacked on screen.
- `fitStagePose` frames the camera for each perspective (front, top, side). The app measures the free area between the side panels and above the legend (`hooks/useStageViewport.ts`). The camera then moves back until the stage and its axis labels fit there, and shifts so the stage is centred in it. It keeps following the layout while it moves, so opening the view settles correctly even while panels are still changing size. When the controls are hidden or shown or a side panel opens or closes, a camera that is still at its home pose moves to the new fit, following the measured free area for one second; a camera the user has moved or focused stays where it is.
- `components/SoundstagePanel.tsx` provides the data table, the *Limits of the evidence* notes and the compact legend. The table refreshes twice a second and is not a live region, because its values change all the time.

### Adaptive quality

`PerformanceGovernor` measures the frame rate every half second. Four low samples in a row (below 40 fps) lower the detail by one step (high → medium → low). Twelve high samples in a row (above 57 fps) raise it again, up to the user's *Scene complexity*. The detail level controls particle counts, geometry detail and the screen resolution scale (up to 2, 1.25 and 0.75 times). The governor also records draw calls, triangles, particles and the app's own CPU time per frame for the *Show frame rate* overlay and the tests.

### Accessibility

- All controls are native buttons, sliders, checkboxes and selects with visible focus.
- Sliders give readable values (for example "1 minute 7 seconds of 3 minutes 56 seconds" for the timeline and "80%" for volume).
- Each Solo and Mute button names its part ("Solo Vocals") and reports its state with `aria-pressed`.
- Meters that change all the time are not announced. A polite live region announces only meaningful events: separation finished, errors and song changes.
- The Universe/Soundstage/Spectrum switch and the perspective buttons are toggle buttons with `aria-pressed`. The 3D area's name and description change with the view.
- The Soundstage has a semantic data table with the same information as the 3D picture, in a keyboard-scrollable region (`tabindex="0"`). The response time slider speaks its value in seconds.
- Spectrum uses a canvas (`role="img"`) whose name states the style, history length, newest-at-the-front order, the colour rule, the loudest frequency, the loudest part there and the total level. HTML buttons with a colour swatch name the parts and expose selection with `aria-pressed`. The 3D chart describes its keyboard controls with `aria-describedby`; arrow keys rotate without seeking, `+` and `-` zoom, and `Home` resets the camera. Style and colour are native selects, and a visible note linked with `aria-describedby` explains the current colour rule; *History* is a native range input with `aria-valuetext` in seconds and an `<output>` beside it. An `<output>` gives the inspected level, the loudest part at that frequency, the loudest frequency and total level. A captioned table gives octave-band levels and, for sources with parts, the loudest part per band, with "(hidden)" for parts whose visual is off. The native inspect range input has `aria-valuetext` in hertz; pointing at the front edge or floor of the waterfall moves it too. The signal is a native select, the channel choice is a radio `<fieldset>` and peak hold is a checkbox. The readout updates four times a second and is not a live region (`aria-live="off"`).
- Keyboard shortcuts are ignored while a slider or text field has focus. Space only plays and pauses outside buttons and `<summary>` elements. `V` cycles through the three views, and `C` hides or shows all controls.
- The side panel buttons use `aria-expanded` and `aria-controls`. *Hide controls* and *Show controls* report `aria-expanded` too, and the polite live region says "Controls hidden. Press C or Show controls to bring them back." or "Controls shown.". When focus was inside the controls being hidden, it moves to *Show controls*; showing them from there moves it to *Hide controls*. Pressing `C` elsewhere leaves focus where it is, so Space keeps playing and pausing. The part below the Spectrum chart is a native `<details>` element with a `<summary>`, so it opens with the keyboard, says whether it is expanded, and the browser's find-in-page can still find its text while it is closed.
- The live input dialog is a native modal `<dialog>` named by its level-1 heading. The browser handles focus, `Esc` and the backdrop, and `autofocus` puts focus on the Start button (or on the input list while live). The three modes are native radio buttons in a `<fieldset>` with a `<legend>`; a mode that cannot be used says why next to it. Nothing starts or is applied when a choice changes: Start and *Apply mapping* are explicit buttons. Each mapping row has labelled native inputs and selects ("Instrument 2 input"). It explains what happens before any permission request. Errors appear in an `alert`; starting, stopping, falling back to Live Mix and disconnecting are announced once through the polite live region. The live bar's level and channel meters are hidden from screen readers; a text line gives the levels and updates at most twice a second without being announced. When the dialog closes and the control that opened it is gone, focus moves to *Stop live input*; after stopping, focus moves to *Live input* in the top bar.

## Separation service

### Folders

| Folder | Responsibility |
|---|---|
| `api/routes.py` | HTTP endpoints and input checks |
| `api/live_routes.py` | Live AI and audio bridge WebSockets, bridge device list, bounded send queues |
| `live/protocol.py` | Binary block formats shared with the web app (`MU3A`, `MU3S`, `MU3B`) |
| `live/streaming.py` | `LiveSeparator`: bounded input ring, window and hop timing, skipping when behind |
| `live/bridge.py` | Audio interface list and capture through PortAudio, optional ASIO, a simulated 8-channel device for tests, resampling |
| `live/security.py` | Accepts live connections only from this computer and from the app's own pages |
| `models/schemas.py` | Pydantic response models |
| `processing/audio_io.py` | Probing and decoding (FFmpeg when available, otherwise libsndfile), resampling to 44.1 kHz stereo, writing 16-bit FLAC |
| `processing/jobs.py` | `JobManager`: queue, single worker thread, progress, cancellation, cache |
| `processing/stem_postprocess.py` | Merging unreliable parts, exact length matching, clipping protection |
| `separation/base.py` | `Separator` interface (so tests can use a stand-in) |
| `separation/demucs_separator.py` | Demucs models, device choice, progress callback, GPU-to-CPU fallback |
| `separation/umxhq.py` | Live AI checkpoint loading, stereo masks and waveform reconstruction |
| `config.py` | Settings from environment variables, ASCII-safe log text |
| `main.py` | App factory, CORS, upload size limit, `Permissions-Policy` header, static hosting of the built web app |

### Processing pipeline

1. **Upload.** The file is streamed to disk in 1 MB chunks while its hash is calculated. Requests that are too large are refused before reading the body.
2. **Checks.** Extension, readable audio, length limit, known model. Each failure has its own status code and a plain message.
3. **Cache key.** `sha256(file content hash, model, pipeline version)`. The same song with the same model is never separated twice.
4. **Queue.** One worker thread processes songs one at a time, so the GPU or CPU is not overloaded. The status moves through `queued`, `processing` (stages: reading the audio file, separating instruments, checking which instruments were found, saving stems) and `completed`, `failed` or `cancelled`.
5. **Separation.** Demucs `apply_model` with a progress callback that also checks for cancellation. On a GPU error the song is retried on the CPU.
6. **Post-processing.**
   - Optional parts (guitar, piano, strings) are kept only when they are at least -24 dB relative to the song and audible (within 20 dB of the full song) in at least 8 % of its half-second windows. Otherwise they are added back into "other". This uses loudness only and never guesses instruments from frequency ranges.
   - All parts are trimmed or padded to exactly the length of the input.
   - One shared gain prevents clipping, so the balance between parts stays the same.
7. **Storage.** `cache/<id>/stems/<name>.flac` plus `cache/<id>/meta.json`. Parts are served with long-lived cache headers because their content never changes.

### Logging

Song names can contain any character, while a Windows console often uses code page 1252. All log lines with user text go through `log_text()`, which turns non-ASCII characters into escapes. A test starts the real server without `PYTHONIOENCODING` and `PYTHONUTF8` and uploads a song with a non-English name to prove this.

## Testing strategy

| Level | Tool | Focus |
|---|---|---|
| Unit (web) | Vitest + jsdom | Analysis maths, spectrum calibration (sine levels, opposite phase, bands, axis), the waterfall history (slices on the audio clock, pause, seek, gaps) and its colour plan, onset and pitch detection, each instrument reacting only to its own generated signal, audio engine scheduling with a fake `AudioContext`, live input with fake devices, streams and tracks, binary formats, playout scheduler, Studio mapping rules, layout and settings |
| Unit and API (service) | pytest + FastAPI TestClient | All endpoints, errors, cache, cancel, delete, post-processing, with a stand-in separator; live separation timing, skipping and queues, the bridge with a simulated 8-channel device, and the local-only checks |
| Real AI | pytest (marked `slow`) | Real Demucs on generated drums-and-bass audio, a real server process, and Open-Unmix HQ window timing, stem energy and mix reconstruction |
| Browser | Playwright with Chromium (software WebGL) | Upload errors, playback, seek, synchronisation, solo/mute, independent reactions, camera, clicking shapes in 3D, presets, settings, full screen, help, resource release, measured frame rate; live input with a fake `navigator.mediaDevices` whose devices are panned test tones in real `MediaStream`s; the Spectrum with generated WAV tones at known levels, opposite phase, silence, separated parts that cancel or play alone, and the waterfall's timing, pause, seek and restart; Live Studio with browser channels and a mocked 8-channel bridge; Live AI with a mocked service that returns known parts, checking that every part plays on the same sample and stays in sync |
| End to end | Playwright + running service | A real song from upload through AI separation to playback |

The demo song (`audio/demo/demoSong.ts`) is generated from a fixed seed, so tests can rely on known sections: an intro with strings and piano (0-4 s), a groove that adds bass and drums (4-12 s), the full band (12-20 s), a breakdown with vocals and piano (20-24 s) and a finale (24-32 s).
