# Music Universe 3D

Music Universe 3D turns a song into a living 3D galaxy. You upload a music file. An AI model then splits the song into its parts: vocals, drums, bass, guitar, piano and other instruments. Each part becomes its own glowing 3D shape that moves only with its own sound. You can fly around the scene, click a shape to see what it is doing, and solo or mute any part of the music.

![A real song separated into five parts, each shown as its own 3D shape](docs/images/hero.png)

## What you can do

- **Upload your own music.** MP3, WAV, FLAC, OGG, AIFF, M4A, AAC, OPUS, WebM and WMA are supported, up to 200 MB and 20 minutes. M4A, AAC, OPUS, WebM and WMA need FFmpeg.
- **Let the AI split the song.** You see the progress and an estimate of the time left. Each song is split once. The result is stored on your computer, so opening the same song again takes a few seconds.
- **Watch each instrument separately.**

  | Part | What you see |
  |---|---|
  | Vocals | Flowing ribbons in cyan, violet and magenta. They follow the loudness of the voice and, when it can be measured reliably, its pitch. |
  | Drums | Orange and red particle bursts and shockwaves on every hit. |
  | Bass | A large blue and purple energy sphere that swells with the low notes. |
  | Piano | Floating white, gold and light-blue crystals that light up on notes and fade slowly. |
  | Guitar | Green and turquoise spirals that widen as the guitar gets louder. |
  | Strings | Golden flowing light filaments. Only in the demo; see [Known limitations](#known-limitations). |
  | Other instruments | A swirling nebula for everything the AI could not name. |
  | Whole song | The star in the middle. It flares at big climaxes and calms down in quiet passages. |

- **Play the music.** Play, pause, jump to any moment, restart, change the volume and see the time and length of the song.
- **Explore.** Drag to rotate, scroll to zoom, right-drag to pan, use automatic orbit, or reset the camera.
- **Focus on one instrument.** Click a shape or a name to select it. A card shows what you hear (loudness, low/mid/high sound, hits, approximate pitch) and what you see. *Solo* and *Mute* change what you hear. *Show/Hide* only changes what you see. *Restore full mix* brings everything back.
- **Change the look while the music plays.** Three presets (Cosmic Symphony, Neon Energy and Harmonic Crystal) and sliders for particle density, animation strength, glow, camera speed, sensitivity, colour theme and scene detail.
- **Try it without the AI.** The *Demo signals* button plays a generated 32-second test piece with six separate parts. It is meant for checking how each shape responds. It does not replace AI separation of real music.

| Separation in progress | Instrument selected | Harmonic Crystal preset |
|---|---|---|
| ![Separation progress with time estimate](docs/images/processing.png) | ![Bass selected, with its activity card](docs/images/instrument-selected.png) | ![Harmonic Crystal preset](docs/images/preset-crystal.png) |

## Quick start on Windows

You need:

| Tool | Version | Used for |
|---|---|---|
| Windows 10 or 11 | | |
| [Node.js](https://nodejs.org) | 20 or newer (tested with 24.19) | Building the web app |
| [Python](https://www.python.org/downloads/windows/) | 3.10 to 3.12 (tested with 3.12.10) | The AI separation service |
| Chrome or Edge | recent | Running the app (WebGL 2 and Web Audio) |
| [FFmpeg](https://www.gyan.dev/ffmpeg/builds/) | optional | M4A, AAC, OPUS, WebM and WMA files |

Then, in PowerShell from the project folder:

```powershell
.\start.ps1
```

The first run creates a Python environment, installs the packages (about 750 MB, mostly PyTorch), builds the web app and starts everything on one address. Open **http://127.0.0.1:8000** in Chrome or Edge. Press `Ctrl+C` to stop.

Useful options:

```powershell
.\start.ps1 -Rebuild    # rebuild the web app after changing its code
.\start.ps1 -Gpu        # install the NVIDIA (CUDA) version of PyTorch first
.\start.ps1 -Port 8001  # use another port
```

If PowerShell refuses to run the script, allow local scripts once for your account:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## Development

Run the separation service and the web app in two terminals. The web app reloads automatically when you change its code, and it forwards `/api` calls to the service.

```powershell
# Terminal 1: AI separation service on http://127.0.0.1:8000
cd backend
.\start.ps1

# Terminal 2: web app on http://127.0.0.1:5173
cd frontend
npm install
npm run dev
```

| Command (in `frontend`) | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm run build` | Type check and production build into `frontend\dist` |
| `npm run typecheck` | Type check only |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | Browser tests (Playwright) |

Set `MU3D_BACKEND_URL` before `npm run dev` if the service runs on another address.

## AI separation service

### Setup

`backend\start.ps1` does all of this for you. To do it by hand:

```powershell
cd backend
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

### AI models

The service uses [Demucs](https://github.com/adefossez/demucs) 4 (Hybrid Transformer Demucs) on PyTorch. You choose the model on the welcome screen.

| Model | Parts | Download | Notes |
|---|---|---|---|
| Six instruments (`htdemucs_6s`, default) | vocals, drums, bass, guitar, piano, other | about 52 MB | Guitar and piano are kept only when the song really contains them. |
| Four stems, faster (`htdemucs`) | vocals, drums, bass, other | about 80 MB | The most dependable split. |
| Four stems, best quality (`htdemucs_ft`) | vocals, drums, bass, other | about 320 MB | Four times slower. |

Models download automatically the first time they are used and are stored in `%USERPROFILE%\.cache\huggingface\hub`. To download them in advance, for example before working offline:

```powershell
cd backend
.venv\Scripts\python -c "from demucs.pretrained import get_model; get_model('htdemucs_6s'); get_model('htdemucs')"
```

A warning about a missing `HF_TOKEN` during the download is harmless.

### GPU acceleration

The service picks the fastest device it finds: an NVIDIA GPU (CUDA), then Apple Silicon (MPS), then the CPU. If the GPU fails during a song (for example because it runs out of memory), that song is retried on the CPU. The welcome screen shows which device is in use.

For an NVIDIA GPU on Windows, install the CUDA build of PyTorch:

```powershell
cd backend
.\start.ps1 -Gpu
# or by hand:
.venv\Scripts\python -m pip install torch --index-url https://download.pytorch.org/whl/cu128
```

Check that it is detected:

```powershell
.venv\Scripts\python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
```

Set `MU3D_DEVICE=cpu` to force the CPU.

### Settings

All settings are optional environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `MU3D_CACHE_DIR` | `backend\cache` | Where separated songs are stored |
| `MU3D_DEFAULT_MODEL` | `htdemucs_6s` | Model used when the app does not choose one |
| `MU3D_DEVICE` | `auto` | `auto`, `cuda`, `mps` or `cpu` |
| `MU3D_TORCH_THREADS` | all cores | CPU threads for PyTorch |
| `MU3D_SHIFTS` | `1` | Demucs random shifts. Higher is slightly better and proportionally slower |
| `MU3D_OVERLAP` | `0.25` | Overlap between Demucs segments |
| `MU3D_MAX_UPLOAD_MB` | `200` | Largest accepted upload |
| `MU3D_MAX_DURATION_SECONDS` | `1200` | Longest accepted song (20 minutes) |
| `MU3D_MIN_OPTIONAL_STEM_DB` | `-24` | Guitar/piano quieter than this (relative to the song) are merged into "Other instruments" |
| `MU3D_MIN_OPTIONAL_STEM_ACTIVITY` | `0.08` | ...or audible in less than this share of the song |
| `MU3D_CORS_ORIGINS` | local dev addresses | Comma-separated list of allowed web origins |
| `MU3D_FRONTEND_DIST` | `frontend\dist` | Built web app served at `/` when present |
| `MU3D_FFMPEG`, `MU3D_FFPROBE` | from `PATH` | Paths to FFmpeg tools |

### Service API

| Method and path | Purpose |
|---|---|
| `GET /api/health` | Service status, device, models and limits |
| `POST /api/tracks` | Upload a song (`multipart/form-data`: `file`, optional `model`). Returns at once; separation runs in the background |
| `GET /api/tracks` | All known songs |
| `GET /api/tracks/{id}` | Status, progress (0 to 1), stage and available parts |
| `POST /api/tracks/{id}/cancel` | Cancel a queued or running separation |
| `DELETE /api/tracks/{id}` | Remove a song and its parts from the cache |
| `GET /api/tracks/{id}/stems/{name}.flac` | Download one separated part |

Errors use clear messages and these status codes: `400` empty file or unknown model, `413` file too large or song too long, `415` unsupported file type, `422` file cannot be read as audio, `503` the AI engine is not installed.

## Testing

```powershell
# Web app unit tests (audio engine, analysis, instrument responses, settings)
cd frontend
npm test

# Browser tests. They start the web app automatically if it is not running.
npx playwright install chromium   # once
npm run test:e2e                  # main suite (uses the demo, no AI needed)

# Full upload-to-playback test with real AI separation of a real song (takes minutes on a CPU).
# Needs the separation service running on port 8000.
$env:MU3D_E2E_SONG = "C:\path\to\song.mp3"
npx playwright test e2e/separation.spec.ts

# Separation service tests
cd ..\backend
.venv\Scripts\python -m pytest -m "not slow"   # fast tests with a stand-in separator
.venv\Scripts\python -m pytest                 # also runs real Demucs and a real server process
```

What the tests check:

| Area | Where |
|---|---|
| Upload, file validation and useful error messages | `backend\tests\test_api.py`, `frontend\e2e\app.spec.ts`, `frontend\src\tests\logic.test.ts` |
| Real Demucs output: valid, aligned stems, drums land in drums and bass in bass | `backend\tests\test_demucs.py` |
| Server start-up and logging with non-English file names and no UTF-8 console settings | `backend\tests\test_server_process.py` |
| All parts start on the same audio-clock time and offset, after play, seek, pause and restart | `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\app.spec.ts` |
| Solo and mute | `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\app.spec.ts` |
| Each shape reacts only to its own part | `frontend\src\tests\instrumentResponse.test.ts`, `frontend\e2e\app.spec.ts` |
| Camera, selection by clicking in 3D, presets, settings, full screen, help | `frontend\e2e\app.spec.ts` |
| Memory and GPU resources are released when changing songs | `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\app.spec.ts` |
| Real song from upload to playback | `frontend\e2e\separation.spec.ts` |

The browser tests run Chrome with a software graphics renderer, so they also work on machines without a GPU. A diagnostics hook (`window.__MU3D__.read(...)`) exposes the audio engine, analysis values, camera and frame-rate measurements to the tests.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React interface<br/>panels, transport, settings]
    Store[(Zustand stores)]
    Engine[Audio engine<br/>Web Audio, one clock]
    Analysis[Analysis per part<br/>level, bands, flux, onsets, pitch]
    Scene[3D scene<br/>React Three Fiber]
    Registry[Instrument registry]
  end
  subgraph Service[Separation service]
    API[FastAPI]
    Jobs[Job queue]
    Demucs[Demucs on PyTorch]
    Cache[(Song cache<br/>FLAC parts)]
  end
  UI --> Store
  UI -- upload --> API
  API --> Jobs --> Demucs --> Cache
  Cache -- parts --> Engine
  Engine --> Analysis --> Scene
  Registry --> Scene
  Store --> Scene
```

The full design, including the synchronisation model, the analysis pipeline and how to add a new instrument shape, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```text
start.ps1                 one-command start (build + serve)
frontend/src/
  app/                    controller (loading, playback commands), diagnostics hook
  api/                    separation service client
  audio/                  audio engine, file checks, demo song, analysis (FFT, onsets, YIN pitch worker)
  instruments/            one component per instrument shape + registry
  scenes/                 canvas, camera, orbit layout, environment, effects, quality governor, presets
  shaders/                shared GLSL and materials
  state/                  Zustand stores (player, stems, settings, UI)
  components/             interface panels and dialogs
  hooks/ utils/ tests/
frontend/e2e/             Playwright browser tests
backend/
  api/                    HTTP routes
  separation/             separator interface and Demucs implementation
  processing/             decoding, jobs and cache, stem post-processing
  models/                 API data models
  tests/
docs/                     architecture and screenshots
```

## Performance

Measured on the development machine: a virtual machine with 8 CPU threads and **no GPU**, so Chrome draws the 3D scene in software.

| Measurement | Result |
|---|---|
| AI separation, six-part model, 3 min 57 s song, CPU | 349 s (about 1.5 times the song length) |
| AI separation, four-part model, 2 min 56 s song, CPU | 131 s from upload to ready (about 0.75 times the song length) |
| Opening an already separated song | 2.7 to 4.8 s |
| Frame rate with software graphics | 5 to 8 frames per second |
| App work per frame (analysis, animation, layout) | median 2.5 to 3.2 ms, 95th percentile 4 to 7 ms |
| Scene size, high detail | 55 draw calls, 35,600 triangles, 11,200 particles |
| Scene size, low detail | 47 draw calls, 14,500 triangles, 3,600 particles |
| Audio clock against wall clock | 6.10 s against 6.12 s over a 6 s run; all parts always share one start time |

The app's own work per frame is about 3 ms. On a computer with a normal graphics card it should therefore reach 60 frames per second, but this was **not measured**, because no GPU was available. Turn on *Show frame rate* in the settings to see your own numbers.

How the app stays fast:

- Particles use one draw call per instrument (points and instanced meshes), and particle counts follow the density and detail settings.
- When the frame rate stays below 40 fps, the app lowers the detail and the screen resolution step by step, and raises them again when there is room. *Adapt quality to frame rate* turns this off.
- Analysis values are written into reused objects once per frame, so the render loop does not create garbage. React does not re-render on every frame.
- Pitch detection runs in a Web Worker. Audio decoding and mixing happen in the browser's audio thread.
- Geometries, materials, textures, audio nodes and audio buffers are released when a song is replaced. The tests check this by loading eight songs in a row.

## Troubleshooting

| Problem | What to do |
|---|---|
| "AI separation is not running" on the welcome screen | Start `backend\start.ps1` (or `.\start.ps1`) and press *Check again*. Without the service, a song plays as one combined shape. |
| `py` or `python` is not found | Install Python 3.12 from python.org and tick *Add python.exe to PATH*. |
| "running scripts is disabled on this system" | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| Separation is very slow | Use *Four stems (faster)*, or install the GPU build with `.\start.ps1 -Gpu`. On a CPU, expect about 0.75 times the song length with the four-part model and 1.5 times with the six-part model. |
| A guitar or piano is missing | It was too quiet or too rare for a reliable split, so it stays inside *Other instruments*. The four-stem models never split them. |
| M4A, AAC, OPUS, WebM or WMA files are refused | Install FFmpeg and make sure `ffmpeg` and `ffprobe` are on `PATH`, or set `MU3D_FFMPEG` and `MU3D_FFPROBE`. |
| The model download fails | Check the internet connection and proxy. Models come from Hugging Face. See [AI models](#ai-models) to download them in advance. |
| CUDA out of memory | The song is retried on the CPU automatically. Close other GPU programs or set `MU3D_DEVICE=cpu`. |
| Graphics are choppy | Lower *Scene complexity* or *Particle density*, or keep *Adapt quality to frame rate* on. Check that hardware acceleration is on in the browser settings. |
| No sound | Click anywhere in the page first (browsers block sound until you interact), check the volume slider, and press *Restore full mix*. |
| Port 8000 is in use | `.\start.ps1 -Port 8001`. In development, also set `$env:MU3D_BACKEND_URL="http://127.0.0.1:8001"` before `npm run dev`. |
| Disk space | Each separated song uses about 5 to 15 MB per part in `backend\cache`. Delete the folder or a song's subfolder to free space. |

## Known limitations

- **No strings part from the AI.** No Demucs model separates strings. The strings shape is built and tested, but with real music strings stay inside *Other instruments*. It only appears in the demo.
- **Guitar and piano are not always found.** The six-part model is less reliable for these two. They are kept only when they are loud and present long enough; the app never guesses an instrument from its frequency range.
- **Separation is not real time.** Songs are processed once before playback. On the test machine's CPU this took 0.75 times the song length (four parts) to 1.5 times (six parts).
- **Pitch is an estimate.** Pitch is measured with the YIN method and is shown only when the estimate is confident. It is not a note transcription.
- **Memory use grows with song length.** The browser keeps each part as uncompressed audio: about 84 MB per part for a 4-minute song, so about 420 MB for five parts.
- **Not verified here:** 60 frames per second on a real graphics card, the NVIDIA and Apple GPU paths, and browsers other than Chromium (Chrome/Edge). The development machine had no GPU.
- **Hit detection at very low frame rates.** Analysis runs once per drawn frame. Below about 20 frames per second some very short drum hits can be missed by the visuals. The sound is not affected.
- **Streaming services are not supported.** Spotify and similar services do not allow access to their audio. Use files you own.

## Test music

The real-song tests and screenshots used two public-domain recordings by the U.S. Air Force Band, from Wikimedia Commons: *Here in My Heart* (Systems Go) and *Dance the Night Away* (Silver Wings). They are not included in the repository.

## License

MIT. See [LICENSE](LICENSE).
