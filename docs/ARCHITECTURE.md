# Music Universe 3D: architecture

This document explains how the parts of the system work together. The [README](../README.md) covers installation and daily use.

## Overview

The system has two parts:

1. **The web app** (`frontend/`). React, TypeScript and Vite for the interface, Three.js through React Three Fiber and Drei for the 3D scene, Zustand for state, Tailwind CSS for styling and the Web Audio API for playback and analysis.
2. **The separation service** (`backend/`). A FastAPI service that runs Demucs on PyTorch to split a song into parts ("stems"), and stores the result.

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
| `audio/` | `AudioEngine.ts` (playback and live analysis), `fileValidation.ts`, `demo/` (generated demo song), `live/` (opening and releasing live inputs) and `analysis/` (per-part feature extraction). |
| `instruments/` | One React component per instrument shape, colour palettes and the instrument registry. |
| `scenes/` | Canvas, camera, orbit layout, central anchor, background environments, post-processing, quality governor and presets. |
| `shaders/` | Shared GLSL snippets and material factories. |
| `state/` | Zustand stores: `playerStore` (track and transport), `stemsStore` (parts, selection, solo/mute/visibility), `settingsStore` (visual settings, saved in the browser), `uiStore` (panels, dialogs, notices, live quality level) and `liveStore` (live input status, devices, errors). |
| `components/` | Interface: top bar, instrument panel and card, settings panel, transport bar, live input dialog and live bar, welcome screen, processing overlay, help dialog, notifications. |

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

`audio/live/LiveCapture.ts` opens and closes one live input (microphone, USB audio interface or mixing desk) with `getUserMedia`. It has no Web Audio code and takes `navigator.mediaDevices` through a small interface, so unit tests pass a fake.

```text
MediaStream ──► MediaStreamAudioSourceNode ──► analyser                 (Universe analysis)
                                   └─[up-mix]─► stereo tap              (Soundstage)
                                                (no path to the master gain or the speakers)
```

- **Permission only on Start.** Nothing calls `getUserMedia` until the user presses *Start live input*, after the dialog has explained what happens. The device list (`enumerateDevices`) is read only after the user opens the dialog. Names stay neutral ("Audio input 1") until the browser shows them after access is allowed.
- **Raw sound.** The request asks for `channelCount: { ideal: 2 }` and turns off `echoCancellation`, `noiseSuppression` and `autoGainControl`, because they change levels and stereo. `track.getSettings()` reports what the browser actually delivered: the channel count, the device and any processing it kept on, which the app shows to the user.
- **Channels.** A known mono input gets a mono tap, so the Soundstage reports *Mono input*. A known stereo or larger input goes straight into the stereo tap, whose splitter uses channels 1 and 2. When the browser does not report the channel count, a gain node with `channelCount 2`, `explicit` and `speakers` up-mixes the input first, so a mono signal shows centred instead of hard left.
- **Not monitored.** The live source connects to the analysers only. It never reaches the master gain or the speakers, so there is no feedback, and nothing is recorded or uploaded. Volume, solo and mute do not apply.
- **Clock.** In the engine state `live`, `getCurrentTime()` returns the time since the input started, from the same `AudioContext` clock. Play, pause, seek and restart do nothing. The Soundstage analysis treats `live` like `playing`.
- **Races and clean-up.** Every `open()` gets a token. A stream that arrives after a newer start, a stop or a file load is stopped at once, so repeated Start and Stop clicks never leave an input open. Switching inputs stops the old tracks before the new stream is used. Stopping disconnects every live node and stops every track. Loading a song, a cached song or the demo stops live input first. A track `ended` event (device unplugged or switched off) stops live input and tells the user; `mute`/`unmute` events show that the system paused the input. A `devicechange` listener, added only after the dialog was opened, keeps the device list current.
- **Errors.** `NotAllowedError` and `SecurityError` (blocked), `NotFoundError` (no input), `OverconstrainedError` (the selected input is gone), `NotReadableError` and `AbortError` (in use or blocked by the system), an insecure page and a missing API each get a plain message that says what to do.
- **Permissions-Policy.** The service and the Vite servers send `microphone=(self), camera=(), geolocation=(), display-capture=()`.
- **Levels.** `audioEngine.liveLevels()` reads the left and right analysers' waveforms (the latest 2048 samples) and returns RMS and peak in dBFS for the meters in the live bar.

The live input is one part of kind `mix` with the id `live`. It reuses the Universe's whole-song shape and the Soundstage's analysis unchanged. Live AI separation, system or tab audio, network audio and multichannel routing are not part of this first phase.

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

**Why no AudioWorklet?** The analysers already run on the audio thread, and the per-frame work on the main thread is a few small array operations (measured median 2.5 to 3.2 ms for the whole app per frame). Pitch detection, the heaviest step, runs in a Web Worker. An AudioWorklet would add complexity without a measurable gain. The trade-off: analysis samples once per drawn frame, so at very low frame rates (below about 20 fps) a very short hit can fall between two samples.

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

### Soundstage scene

`uiStore.viewMode` chooses between the Universe and the Soundstage. Both views read the same analysis and the same audio engine; switching only swaps the scene content and moves the camera. The view is not saved between visits, so the app always opens in the Universe.

- `scenes/soundstage/stageLayout.ts` maps readings onto a 16 × 11 × 10 stage: x = position, y = log frequency, z = depth (front is towards the listener).
- `SoundstageScene.tsx` draws one `InstancedMesh` per part with one glowing shape per frequency band. Shape width follows the band's stereo width, size and brightness follow its energy, and the length along the depth axis grows as the depth confidence drops. A floor ring marks each part's overall position. Muted parts dim, and other parts dim when one is selected. Labels that would cover each other are stacked on screen.
- `fitStagePose` frames the camera for each perspective (front, top, side). The app measures the free area between the side panels and above the legend (`hooks/useStageViewport.ts`). The camera then moves back until the stage and its axis labels fit there, and shifts so the stage is centred in it. It keeps following the layout while it moves, so opening the view settles correctly even while panels are still changing size.
- `components/SoundstagePanel.tsx` provides the data table, the *Limits of the evidence* notes and the compact legend. The table refreshes twice a second and is not a live region, because its values change all the time.

### Adaptive quality

`PerformanceGovernor` measures the frame rate every half second. Four low samples in a row (below 40 fps) lower the detail by one step (high → medium → low). Twelve high samples in a row (above 57 fps) raise it again, up to the user's *Scene complexity*. The detail level controls particle counts, geometry detail and the screen resolution scale (up to 2, 1.25 and 0.75 times). The governor also records draw calls, triangles, particles and the app's own CPU time per frame for the *Show frame rate* overlay and the tests.

### Accessibility

- All controls are native buttons, sliders, checkboxes and selects with visible focus.
- Sliders give readable values (for example "1 minute 7 seconds of 3 minutes 56 seconds" for the timeline and "80%" for volume).
- Each Solo and Mute button names its part ("Solo Vocals") and reports its state with `aria-pressed`.
- Meters that change all the time are not announced. A polite live region announces only meaningful events: separation finished, errors and song changes.
- The Universe/Soundstage switch and the perspective buttons are toggle buttons with `aria-pressed`. The 3D area's name and description change with the view.
- The Soundstage has a semantic data table with the same information as the 3D picture, in a keyboard-scrollable region (`tabindex="0"`). The response time slider speaks its value in seconds.
- Keyboard shortcuts are ignored while a slider or text field has focus. `V` switches between the two views.
- The live input dialog is a native modal `<dialog>` named by its level-1 heading. The browser handles focus, `Esc` and the backdrop, and `autofocus` puts focus on *Start live input* (or on the input list while live). It explains what happens before any permission request. Errors appear in an `alert`; starting, stopping and disconnecting are announced once through the polite live region. The live bar's level meters are hidden from screen readers; a text line gives the levels and updates at most twice a second without being announced. When the dialog closes and the control that opened it is gone, focus moves to *Stop live input*; after stopping, focus moves to *Live input* in the top bar.

## Separation service

### Folders

| Folder | Responsibility |
|---|---|
| `api/routes.py` | HTTP endpoints and input checks |
| `models/schemas.py` | Pydantic response models |
| `processing/audio_io.py` | Probing and decoding (FFmpeg when available, otherwise libsndfile), resampling to 44.1 kHz stereo, writing 16-bit FLAC |
| `processing/jobs.py` | `JobManager`: queue, single worker thread, progress, cancellation, cache |
| `processing/stem_postprocess.py` | Merging unreliable parts, exact length matching, clipping protection |
| `separation/base.py` | `Separator` interface (so tests can use a stand-in) |
| `separation/demucs_separator.py` | Demucs models, device choice, progress callback, GPU-to-CPU fallback |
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
| Unit (web) | Vitest + jsdom | Analysis maths, onset and pitch detection, each instrument reacting only to its own generated signal, audio engine scheduling with a fake `AudioContext`, live input with fake devices, streams and tracks, layout and settings |
| Unit and API (service) | pytest + FastAPI TestClient | All endpoints, errors, cache, cancel, delete, post-processing, with a stand-in separator |
| Real AI | pytest (marked `slow`) | Real Demucs on generated drums-and-bass audio, and a real server process |
| Browser | Playwright with Chromium (software WebGL) | Upload errors, playback, seek, synchronisation, solo/mute, independent reactions, camera, clicking shapes in 3D, presets, settings, full screen, help, resource release, measured frame rate; live input with a fake `navigator.mediaDevices` whose devices are panned test tones in real `MediaStream`s |
| End to end | Playwright + running service | A real song from upload through AI separation to playback |

The demo song (`audio/demo/demoSong.ts`) is generated from a fixed seed, so tests can rely on known sections: an intro with strings and piano (0-4 s), a groove that adds bass and drums (4-12 s), the full band (12-20 s), a breakdown with vocals and piano (20-24 s) and a finale (24-32 s).
