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
| `app/` | `controller.ts` runs the main use cases (load demo, upload and separate, load a cached song, play, pause, seek, restart) and connects the audio engine, analysis and stores. `diagnostics.ts` registers read-only probes on `window.__MU3D__` for tests. |
| `api/` | Typed client for the separation service, including upload progress and cancellation. |
| `audio/` | `AudioEngine.ts` (playback), `fileValidation.ts`, `demo/` (generated demo song) and `analysis/` (per-part feature extraction). |
| `instruments/` | One React component per instrument shape, colour palettes and the instrument registry. |
| `scenes/` | Canvas, camera, orbit layout, central anchor, background environments, post-processing, quality governor and presets. |
| `shaders/` | Shared GLSL snippets and material factories. |
| `state/` | Zustand stores: `playerStore` (track and transport), `stemsStore` (parts, selection, solo/mute/visibility), `settingsStore` (visual settings, saved in the browser) and `uiStore` (panels, dialogs, notices, live quality level). |
| `components/` | Interface: top bar, instrument panel and card, settings panel, transport bar, welcome screen, processing overlay, help dialog, notifications. |

### Playback and synchronisation

`AudioEngine` decodes every part into an `AudioBuffer` and builds this graph per part:

```text
source ──► analyser                          (visual analysis, taken before solo/mute)
   └─────► part gain ──► master gain ──► speakers
```

- **One clock.** The `AudioContext` clock is the only timeline. The playback position is always calculated as `offset + (context.currentTime - startedAt)`. Nothing counts animation frames, so the picture cannot drift away from the sound.
- **One start call for all parts.** Play, seek and restart stop all sources and create new ones that start with the same `start(when, offset)`, with `when` slightly in the future. All parts therefore begin on the same audio sample. The tests read these values back and check that they are identical for every part.
- **Solo and mute** only change the part gains, with a short ramp to avoid clicks. Mute always wins over solo. Because the analysers sit before the gains, a muted part keeps its analysis. Its shape dims to show that it is not heard, but it stays in place.
- **Changing songs** stops and disconnects all nodes, drops all buffer references and ignores late `ended` events from the old song. A counter of live buffers (using `FinalizationRegistry`) lets the browser tests confirm that old songs are really freed.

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

### Adaptive quality

`PerformanceGovernor` measures the frame rate every half second. Four low samples in a row (below 40 fps) lower the detail by one step (high → medium → low). Twelve high samples in a row (above 57 fps) raise it again, up to the user's *Scene complexity*. The detail level controls particle counts, geometry detail and the screen resolution scale (up to 2, 1.25 and 0.75 times). The governor also records draw calls, triangles, particles and the app's own CPU time per frame for the *Show frame rate* overlay and the tests.

### Accessibility

- All controls are native buttons, sliders, checkboxes and selects with visible focus.
- Sliders give readable values (for example "1 minute 7 seconds of 3 minutes 56 seconds" for the timeline and "80%" for volume).
- Each Solo and Mute button names its part ("Solo Vocals") and reports its state with `aria-pressed`.
- Meters that change all the time are not announced. A polite live region announces only meaningful events: separation finished, errors and song changes.
- Keyboard shortcuts are ignored while a slider or text field has focus.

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
| `main.py` | App factory, CORS, upload size limit, static hosting of the built web app |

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
| Unit (web) | Vitest + jsdom | Analysis maths, onset and pitch detection, each instrument reacting only to its own generated signal, audio engine scheduling with a fake `AudioContext`, layout and settings |
| Unit and API (service) | pytest + FastAPI TestClient | All endpoints, errors, cache, cancel, delete, post-processing, with a stand-in separator |
| Real AI | pytest (marked `slow`) | Real Demucs on generated drums-and-bass audio, and a real server process |
| Browser | Playwright with Chromium (software WebGL) | Upload errors, playback, seek, synchronisation, solo/mute, independent reactions, camera, clicking shapes in 3D, presets, settings, full screen, help, resource release, measured frame rate |
| End to end | Playwright + running service | A real song from upload through AI separation to playback |

The demo song (`audio/demo/demoSong.ts`) is generated from a fixed seed, so tests can rely on known sections: an intro with strings and piano (0-4 s), a groove that adds bass and drums (4-12 s), the full band (12-20 s), a breakdown with vocals and piano (20-24 s) and a finale (24-32 s).
