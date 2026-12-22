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
- **See where each part sits in the mix.** The *Soundstage* view places every part by its stereo position, its frequency range and an estimated depth. See [Soundstage view](#soundstage-view).
- **Watch the spectrum flow.** In *Spectrum*, a 3D waterfall shows the last few seconds of the frequency spectrum, newest at the front, coloured by the instrument or voice that is loudest at each frequency. Choose lines, a mountain landscape or a top view, read any frequency, or choose *Flat* for a detailed chart. This works for files, the demo and every live mode. See [Spectrum view](#spectrum-view).
- **Show a live input in three ways.** *Live Mix* shows a microphone, audio interface, mixing desk or DAW output as one mix. *Live AI* estimates vocals, drums, bass and other on this computer. *Live Studio* maps separate inputs to instruments you name, in the browser or through the local audio bridge. Live input is analysed only: never recorded, sent to another computer or played back. See [Live input](#live-input).
- **Clear the screen.** Fold away either side panel or the readings under the Spectrum chart, or hide all controls at once. See [Hiding the controls](#hiding-the-controls).

| Separation in progress | Instrument selected | Harmonic Crystal preset |
|---|---|---|
| ![Separation progress with time estimate](docs/images/processing.png) | ![Bass selected, with its activity card](docs/images/instrument-selected.png) | ![Harmonic Crystal preset](docs/images/preset-crystal.png) |

## Hiding the controls

Every view can be shown without controls, for example on a big screen or during a performance.

- **Hide controls** (the sliders button at the top right, or `C`) hides the top bar, both side panels, the Soundstage legend, the Spectrum controls and readings, and the player at the bottom. The picture fills the window.
- **Show controls** in the top-right corner, or `C` again, brings everything back exactly as you left it: open and closed panels, settings, the selected instrument and the Spectrum choices.
- Music, live input and the Spectrum history keep going. Space, the arrow keys and `V` still work while the controls are hidden.
- During live input, the live status and **Stop** stay in the corner, so the input can always be stopped.
- The side panel buttons fold each side panel away on its own. Under the Spectrum chart, **Legend, readings and octave table** folds that part away in 3D and Flat, and the chart grows into the space.

| All controls hidden | Spectrum with all controls hidden | Spectrum readings folded away |
|---|---|---|
| ![The Universe filling the window, with only Show controls in the corner](docs/images/controls-hidden-universe.png) | ![The Spectrum waterfall filling the window](docs/images/controls-hidden-spectrum.png) | ![The Spectrum chart taller, with the readings folded into one line](docs/images/spectrum-readings-folded.png) |
| **Soundstage with all controls hidden** | **Live input with all controls hidden** | **On a phone** |
| ![The Soundstage camera moved closer to fill the window](docs/images/controls-hidden-soundstage.png) | ![Live input with only the live status, Stop and Show controls in the corner](docs/images/controls-hidden-live.png) | ![The waterfall filling a 390-pixel-wide screen](docs/images/controls-hidden-narrow.png) |

When the controls are hidden or a side panel opens or closes, the Soundstage camera moves to fit the new free space, unless you have moved the camera yourself. On a tall screen the 3D Spectrum also grows upwards, up to twice its usual height.

## Soundstage view

Switch the top bar from *Universe* to *Soundstage*, or press `V`, to see where each part sits in the stereo picture. Only the picture changes. The music keeps playing exactly as before, and solo, mute and volume stay as they are.

![A real song in the Soundstage view: each separated part placed by stereo position, frequency and estimated depth](docs/images/soundstage-after.png)

| Top view (stage plot) | Narrow window (720 px) |
|---|---|
| ![The same song seen from above: left/right against front/back](docs/images/soundstage-top.png) | ![The Soundstage in a 720-pixel-wide window, with the side panels folded away](docs/images/soundstage-narrow.png) |

| Direction | What it shows | How it is known |
|---|---|---|
| Left to right | Stereo position: how much louder the part is in the left or the right channel | Measured |
| Bottom to top | Frequency, from 20 Hz at the floor to 22 kHz at the top, on a log scale like a piano keyboard | Measured |
| Size and brightness | Loudness in each of 28 frequency bands. Wider shapes have a wider stereo image. | Measured |
| Front to back | Depth: whether a part sounds close and direct, or further away and surrounded by reverb | **Estimate** |

**How the depth estimate works.** It combines three clues found in the sound itself:

- *Diffuse sound*: left and right differ in a way that panning alone cannot explain. Reverb does this.
- *Reverb build-up*: right after a note starts, left and right are more alike than a moment later, because reverb arrives after the direct sound.
- *Fade speed*: how quickly notes die away. Slow fades suggest reverb.

Each part gets a confidence level. *Medium* needs at least two clues on a separated stereo part. *Low* means one clue only, or a part that is a mixture (*Other instruments*, the whole song) or a mono file. *No estimate* means there is no usable clue yet. Parts with identical left and right channels, as many drum and bass parts have, lose the two stereo clues, so they get at most a low-confidence estimate from fade speed.

**What the estimate cannot tell you.** A finished stereo file does not reveal the original reverb settings or the dry/wet balance of the mix. Wide recordings and long natural decays can look further back than they were recorded. Use the depth as a listening hint, not as a measurement of the mixing session.

The *Limits of the evidence* list says, for each part, why a reading is limited: a mono file, identical channels, a mixture of instruments, left and right partly cancelling each other, or not enough sound heard yet.

Controls in the settings panel, all without changing the audio:

- *Perspective*: **Front** (the listener's view), **Top** (a stage plot of left/right against front/back) and **Side** (front/back against frequency). You can still drag, zoom and pan.
- *Depth (estimate)*: show or hide the depth axis.
- *Grid and axis labels*: show or hide the grid and labels.
- *Response time* (0.15 to 3 seconds): how quickly position and width follow the music. Longer is steadier.

Screen reader and keyboard users get the same information as a table in the Soundstage panel. The table scrolls with the keyboard, updates twice a second and is deliberately not announced on every change.

The demo song is now rendered in stereo with known placement, so the Soundstage can be checked against a known answer:

| Demo part | Placed at | Soundstage reading in the browser (Full band section) |
|---|---|---|
| Vocals | centre, close, a little reverb | centre, front, medium confidence |
| Guitar | 60% left, dry | left 60%, front |
| Piano | 60% right, medium reverb | right 37 to 49% (reverb pulls the measured position towards the centre), front to middle |
| Strings | centre, large reverb | centre, wide, back, low confidence |
| Drums, bass | centre, identical left and right | exact centre, no width; *No estimate* or a low-confidence depth from fade speed only |

## Spectrum view

Choose **Spectrum** at the top, or press `V` until it is selected. The view opens in **3D** as a waterfall. Switching views, styles or colours, moving the camera and selecting a part leave playback and live capture running.

![The demo as a waterfall: the newest spectrum at the front, older ones further back, coloured by the loudest part](docs/images/spectrum-waterfall.png)

**How the waterfall moves.** The newest frequency graph is at the front. Every 50 milliseconds of playback or input, a new graph comes in at the front and the earlier ones move one step back. The oldest drops off at the back. So front to back is time, labelled from *now* to *−5 s*. **History** sets how far back it goes, from 2 to 10 seconds. Left to right is frequency and bottom to top is level, as in the Flat chart below.

**Which part is it?** By default each point takes the colour of the part that is loudest at that frequency at that moment, using the same colours as the rest of the app. Brighter means louder. Grey means the sum is too quiet to tell, or the part's visual is hidden. The readout under the chart and the octave table name the loudest part in words.

**Colour** offers three choices:

- *Loudest part* (default), as above.
- *Each part, see-through*: one waterfall per part, on top of each other, each in its own colour.
- *Level (heat map)*: colour by level, from dark (−120 dBFS) to bright (0 dBFS), for the signal chosen under **Signal**.

**Style** offers three ways to draw the same history:

- *Lines*: stacked line graphs.
- *Mountain landscape*: a filled, shaded surface.
- *Sonogram (top view)*: the whole history as an image seen from above, with brightness for level. Good for spotting rhythm and repeating notes.

| Mountain landscape | Sonogram (top view) |
|---|---|
| ![The demo as a shaded mountain landscape](docs/images/spectrum-waterfall-mountain.png) | ![The demo as a sonogram seen from above](docs/images/spectrum-waterfall-sonogram.png) |
| **Each part, see-through** | **Level (heat map)** |
| ![One see-through waterfall per part](docs/images/spectrum-waterfall-parts.png) | ![The waterfall coloured by level](docs/images/spectrum-waterfall-level.png) |

**Only real parts.** Parts only appear when the source really has them: a separated song, the demo, Live AI and Live Studio channels. A song without separation and Live Mix are one whole mix: they get one colour and the label *Full mix* or *Live mix*, and no instruments are invented. For Live AI the time axis follows the separated parts, which run a fixed delay behind the input; *Live input (now)* shows the incoming audio as it arrives.

**Time is real time.** New graphs follow the audio clock, not the screen's frame rate, so one step is always 50 ms of sound. When playback pauses, the waterfall stands still. A seek or a restart starts a new history from that point. If the computer is too busy to draw for more than a quarter of a second, that moment stays empty, because there is no measurement for it.

**Explore.** Select a name under the chart to show that part alone, and select it again for all parts. The eye in the Instruments panel hides a part's colour and leaves the sound unchanged. Drag to rotate, scroll or pinch to zoom, and use **Reset view** or `R` to return. With the chart focused, use the arrow keys to rotate, `+` and `-` to zoom and `Home` to reset. Pause a song to look at the last few seconds at leisure. Choose **Flat** for a larger, straight-on chart of the current spectrum. Select **Legend, readings and octave table** under the chart to fold that part away and give the chart more room.

| Flat: one separated part, left and right | Flat: Live AI | Waterfall on a narrow screen |
|---|---|---|
| ![The spectrum of one separated part with separate left and right lines](docs/images/spectrum-stereo.png) | ![The spectrum of a part separated live by the AI](docs/images/spectrum-live-ai.png) | ![The waterfall and its controls at 390 pixels wide](docs/images/spectrum-waterfall-narrow.png) |

### Reading the waterfall and the Flat chart

- **Left to right** is frequency on a logarithmic scale, from 20 Hz to 22 kHz, or to half the sample rate when that is lower.
- **Bottom to top** is level in dBFS, from -120 to 0. A full-scale sine wave reads 0 dBFS, so a tone at half the full amplitude reads -6 dBFS.
- **Front to back** (waterfall only) is time, from now to the History length.
- **Signal** chooses what is measured: all parts together, or one part. For a song that is each separated part; for the demo each test part; for Live AI the input as it arrives, the whole input lined up with the parts, and each separated part; for Live Studio each instrument you assigned.
- **Channels**: *Combined* shows the average power of left and right, so sounds in opposite phase on the two sides keep their energy instead of cancelling out. *Left and right* draws both sides as separate lines on the front graph.
- **Peak hold** keeps the highest level of each frequency for 1.5 seconds, drawn in white on the front graph.
- **Inspect frequency**: a slider, or the pointer over the front of the waterfall, its floor or the Flat chart, reads the level at one frequency. The readout also names the loudest part there, the loudest frequency and the total level. It updates four times a second and is not announced on every change.
- An **octave-band table** gives the same information as text: the summed power from 31.5 Hz to 16 kHz and, for sources with parts, the loudest part in each band.

How it is measured: the Web Audio analysers that already feed the Soundstage give an 8192-point FFT with a Blackman window, which is about 5.4 Hz per bin at 44.1 kHz. The view adds the calibration (so a sine reads its true level), averages power, never decibels, and smooths over 0.12 seconds. The reading of the loudest frequency sums the whole main lobe of the window, so a tone between two bins still reads its full level. Each waterfall step stores 192 frequency columns per signal, keeping the highest level within each column so short peaks are not lost. The loudest part is chosen per column by comparing each part's own measured level; where the sum is below -100 dBFS, for example where parts cancel, no part is named. The measurement is taken before mute, solo and the volume slider, so it shows the signal itself and never changes what you hear.

Checked in the browser tests with exactly known test files:

- A 1 kHz tone at -6 dBFS reads 1 kHz at -6.0 dBFS (within 0.5 dB), also with the volume at zero, and the newest waterfall graph reads the same level.
- A 500 Hz tone at -6 dBFS left and -18 dBFS right reads those levels per side and -8.75 dBFS combined. A 2 kHz tone with the right side inverted reads -6 dBFS instead of silence. Digital silence reads *no signal*.
- Two separated parts that cancel at 440 Hz leave the sum silent there, and no part is named. A 2 kHz tone that only the piano part plays is named *piano*, and a 6 kHz tone that only the voice part plays is named *voice*, in the readout, the octave table and the chart's text description.
- New graphs arrive at one per 50 ms of playback, the waterfall stops (and is not redrawn) while paused, and a seek or restart starts a new history.

## Live input

*Live input* shows sound while it plays: from a microphone, a USB audio interface, the stereo output of a mixing desk, or the outputs of a DAW routed to an interface. Choose **Live input** in the top bar or **Use live input** on the welcome screen, then choose how to show it.

![The Live input window with the three modes](docs/images/live-modes-dialog.png)

| Mode | What it shows | Needs |
|---|---|---|
| **Live Mix** | The whole input as one mix | A browser with audio input |
| **Live AI** | Vocals, drums, bass and other, separated on this computer, a few seconds after the sound | A stereo music input and the local service with Open-Unmix HQ |
| **Live Studio** | Each input channel as the instrument you name, for example from the direct outputs of a desk or a DAW | Separate inputs through the browser or local bridge, up to 32 channels |

| Live AI in the Universe | Live Studio through the audio bridge (simulated 8-channel interface) |
|---|---|
| ![Live AI: a stereo input separated into four parts while it plays](docs/images/live-ai.png) | ![Live Studio: eight channels mapped to seven instruments, with channel meters](docs/images/live-studio-bridge.png) |

The screenshots use simulated inputs: a real song sent into the browser as a live audio stream, four independent test tones, and the simulated interface of the audio bridge. No physical audio interface was tested.

**How it works**

1. The Live input window explains what will happen. Nothing is requested yet.
2. Choose the mode, then the input. Device names appear only after access is allowed, because browsers hide them until then.
3. For Live Studio, say which channel carries which instrument: a name, how it is shown (vocals, drums, bass, guitar, piano, strings or other), and one channel or a stereo pair. Channel names that the interface reports are used as a starting point.
4. Press **Start**. Only now does the browser ask for permission, or the audio bridge open the interface.
5. The bottom bar shows **LIVE**, the mode, the input, the time since the start and level meters. Live Studio adds one meter per channel. Live AI shows how far the parts are behind the sound and how much input was skipped, if any.
6. **Input settings** switches mode or input. In Live Studio, **Apply mapping** changes the channel mapping without restarting the input. **Stop live input** releases the input at once. Loading a song or the demo also stops it.

**Privacy**

- Nothing is recorded or saved, and nothing is sent to another computer.
- Live Mix and browser Live Studio analyse the sound inside the browser.
- Live AI sends the stereo input to the AI service on this computer (`127.0.0.1`), which keeps only the last few seconds in memory while it separates them and sends the parts back. The service only accepts these connections from this computer.
- The audio bridge reads the interface inside the service on this computer and sends the channels to this page only. It opens the interface only when you press Start and closes it when you press Stop or close the page.
- Live input is not played through the speakers, so there is no echo or feedback, and the volume slider does not apply.
- The page lists inputs only after you open the Live input window, and asks for access only when you press Start. The app sends a `Permissions-Policy` header that allows the microphone for this page only and switches off camera, location and screen capture.

### Live AI

Live AI runs **Open-Unmix HQ** (`umxhq`) on overlapping four-second windows. The model needs both earlier and later sound to estimate each part. On Start the service measures the processing time and chooses how often to separate. The four parts and the delayed whole input start on the same audio sample. This is a delayed visual analysis, not an audio monitor.

- **Delay on the test computer** (8 PyTorch threads, no GPU): the real-model test took 0.94 s per 4 s window. In Chromium's original flat Spectrum view, with a real song as a simulated stereo feed, the service measured 1.09 s per window and processed every 1.75 s. The first part appeared 11.7 s after Start including setup. The app scheduled the parts **4.73 s behind the sound**. In 74.2 s there were no skipped input blocks, dropped results or late results. This measures the software, not interface latency or separation quality.
- **Rendering can compete with separation.** With Chromium drawing the Universe scene on the CPU, a window took 3.2 s in one run. That left too little room for overlap, so the app explained why and continued as Live Mix. For the Universe screenshot above, we started in the original flat Spectrum, limited the browser to four logical processors and switched to Universe. All four parts were active, but the delay grew to 12.9 s, with 8 input blocks skipped, 3 results dropped and 8 late. GPU speed was not measured.
- **When the computer falls behind** the worklet skips new input after eight unacknowledged blocks, the browser skips sends above about 1 MiB queued, and the service skips old windows and keeps at most three waiting results. Late results are trimmed or dropped, with a small increase in delay. The bar reports skips, drops and late results.
- **If Live AI stops** (the service stops, the model fails, or the connection drops), the same input continues as Live Mix without asking for permission again.
- **One Live AI session at a time.** Live AI does not start while a song is being separated, because both need the same processor.

**Installation and licences.** Run `.\start.ps1` on Windows. Live AI uses PyTorch directly; no `torchaudio` or separate model server is needed. First use downloads about 143 MB from [the Open-Unmix HQ release on Zenodo](https://zenodo.org/records/3370489) into `%USERPROFILE%\.cache\torch\hub\checkpoints` by default. To prepare for offline use, run this from the project root after setup:

```powershell
cd backend
.\.venv\Scripts\python -c "from separation.umxhq import load_window; load_window('cpu')"
```

The [Open-Unmix code](https://github.com/sigsep/open-unmix-pytorch/blob/master/LICENSE) and the **HQ v1.0.1 weights** by Fabian-Robert Stöter and Antoine Liutkus are MIT licensed. The [publisher's DOI metadata](https://api.datacite.org/dois/10.5281/zenodo.3370489) explicitly identifies the weights and lists MIT in `rightsList`. The files are `vocals-b62c91ce.pth`, `drums-9619578f.pth`, `bass-8d85a5bd.pth` and `other-b52fbbf7.pth`. They are not bundled. These terms do not cover other releases or grant rights to input music. If downloads or inference fail, use Live Mix or Live Studio.

### Live Studio and the local audio bridge

Use separate channels from a desk, DAW or interface. A stereo mix alone does not contain the original individual tracks. Live Studio never copies it into extra channels.

- **Browser input**: the first two choices before Start are provisional. Studio asks for the widest input available, up to 32 channels. After Start, open **Input settings** and check the individual meters. Newly discovered channels appear as additional rows. Valid names, pairs and removals survive restarting the same device. Some drivers give only mono or stereo. If the browser cannot read individual audio frames, it may mix several channels together or report more channels than carry sound. Check with a signal on one channel at a time and use the bridge if they do not match. With no channel count and no readable audio frames, Studio uses input 1 only.
- **Local audio bridge**: the local service opens the interface itself through PortAudio ([python-sounddevice](https://python-sounddevice.readthedocs.io/), MIT licence) and streams every channel, up to 32, to the page. The service resamples to the page's sample rate. Its queue holds at most 0.5 seconds; when the page cannot keep up, the oldest audio is dropped and counted. When the interface stops delivering sound for 3 seconds, the app reports that it may have been unplugged.

![Live Studio mapping four independent test tones from a simulated browser input](docs/images/live-studio-browser.png)

Windows setup for the audio bridge:

1. `backend\start.ps1` installs `sounddevice` with the other requirements. By hand: `backend\.venv\Scripts\python -m pip install sounddevice`.
2. Connect the interface, start the service, open Live input, choose **Live Studio** and **Local audio bridge**, and press **Refresh**. The list shows every input with its channel count and Windows audio system (MME, DirectSound, WASAPI or WDM-KS).
3. Prefer the WASAPI entry of the interface. Close other programs that use the interface exclusively.
4. ASIO drivers: set `MU3D_BRIDGE_ASIO=1` before starting the service. This uses the ASIO-enabled PortAudio library that ships with python-sounddevice. ASIO is a trademark of Steinberg; the ASIO SDK has its own licence terms.
5. To try Live Studio without an interface, set `MU3D_BRIDGE_SIMULATED=1`. This adds a simulated 8-channel interface with fixed test tones, always named *Simulated 8-channel interface (test signals)*.

DAW routing: send the tracks to separate outputs of your interface and connect them back to its inputs, or use the loopback or virtual inputs that some interfaces and drivers offer. The bridge sees whatever the interface offers as inputs.

**What you see**

- Live Mix shows one *Live input* part. Live AI shows the parts the model separated. Live Studio shows one part per instrument you assigned. The app never guesses instruments from the sound.
- There is no Solo or Mute for live input, because nothing is played back. The eye still shows or hides a visual.
- The Soundstage shows the measured left/right position, width and frequency range, plus the depth estimate. With live input the depth clues come from the room and the microphone placement, so they say nothing about reverb or dry/wet settings on the desk. A Live Studio part on one channel is mono and sits in the centre.
- Left and right need a stereo input. Built-in laptop microphones and most USB microphones are mono.

**Compatibility**

- Tested in Chromium (the engine of Chrome and Edge) with simulated inputs. Firefox and Safari support live input too, but were **not tested**. Live AI needs `AudioWorklet`, which all current browsers support.
- The page must be opened from `localhost`, `127.0.0.1` or over `https`. Browsers block audio inputs on other plain `http` addresses.
- The app asks the browser to turn off echo cancellation, noise suppression and automatic gain. If a browser keeps one of them on, the app says so, because they change levels and stereo.
- **Hardware not tested.** No physical microphone, audio interface, mixing desk or ASIO driver was available. The audio bridge was tested with the simulated interface, with mocked devices in the browser tests, and by listing the stereo Windows input of the development machine. Multichannel interfaces, ASIO and real driver latency are **not verified**.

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

Set `MU3D_BACKEND_URL` before `npm run dev` if the service runs on another local port. Live AI, the bridge and the development proxy require a loopback host (`127.0.0.1`, `localhost` or `[::1]`).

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

For **uploaded files**, the service uses [Demucs](https://github.com/adefossez/demucs) 4 (Hybrid Transformer Demucs) on PyTorch. You choose the model on the welcome screen. These are separate from the [Live AI model](#live-ai). The MIT licence for Demucs code does not cover its pretrained weights. The [author specifies research use](https://github.com/facebookresearch/demucs/issues/508#issuecomment-1663033356) and [discusses limits by model](https://github.com/adefossez/demucs#license). Do not assume commercial or redistribution rights for those weights.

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
| `MU3D_LIVE_MODEL` | `umxhq` | Only Open-Unmix HQ is supported for live input. Remove an old `htdemucs` override. |
| `MU3D_LIVE_HOP_SECONDS` | `0` (automatic) | How often Live AI separates. `0` measures the computer when Live AI starts and chooses a rate it can keep up with |
| `MU3D_LIVE_MARGIN_SECONDS` | `0.5` | Extra delay for Live AI on top of the measured processing time |
| `MU3D_BRIDGE` | `1` | `0` switches the local audio bridge off |
| `MU3D_BRIDGE_ASIO` | `0` | `1` lets the audio bridge use ASIO drivers |
| `MU3D_BRIDGE_SIMULATED` | `0` | `1` adds a simulated 8-channel interface for trying Live Studio |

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
| `GET /api/bridge/devices` | Inputs the local audio bridge can open, with channel counts and names. Opens nothing |
| `WebSocket /api/live/separate` | Live AI: the page sends the stereo input, the service sends back the separated parts |
| `WebSocket /api/bridge/stream` | Local audio bridge: streams every channel of one input to the page |

The two WebSocket endpoints accept connections only from this computer and from the app's own address. Their binary formats are described in `backend\live\protocol.py`.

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
.venv\Scripts\python -m pytest                 # also runs Demucs, Open-Unmix HQ and a real server process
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
| Soundstage: stereo position, width, frequency bands and depth clues on generated stereo test signals; analysers read slightly apart; camera framing; parts taking turns without losing time | `frontend\src\tests\soundstage.test.ts`, `frontend\src\tests\dsp.test.ts` |
| Soundstage in the browser: switching views never touches playback, demo parts land where they were placed, mono and identical-channel files are reported honestly, perspectives and settings, narrow windows, no GPU leaks | `frontend\e2e\soundstage.spec.ts` |
| Live input: nothing is requested before Start, raw stereo is requested, the input never reaches the speakers, mono and unknown channel counts, blocked permission, unsupported browsers, unplugged devices, switching inputs, repeated start and stop, cancel while waiting, loading the demo stops live input, measured delay. Uses fake devices and streams, never a real microphone. | `frontend\src\tests\liveCapture.test.ts`, `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\live.spec.ts` |
| Live AI service: message formats, choice of separation rate, contiguous output, bounded queues and skipping when too slow, one session at a time, no start during a song separation, local-only connections, and real Open-Unmix HQ inference | `backend\tests\test_live.py` |
| Live AI in the browser: parts play a fixed delay behind the input and in the same frame as each other, the AI failing falls back to Live Mix without a new permission request, a missing model never asks for the microphone, stopping closes the connection and releases the input | `frontend\src\tests\liveModes.test.ts`, `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\livemodes.spec.ts` |
| Live Studio: 32-channel mapping rules, four distinct browser tones, remapping and restart, an 8-channel bridge interface with channel names and a stereo pair, a silent channel, a device that disappears, switching between modes, files and the demo | `frontend\src\tests\liveModes.test.ts`, `frontend\e2e\livemodes.spec.ts`, `backend\tests\test_live.py` |
| Spectrum: calibration, stereo, octave bands, the waterfall history (fixed 50 ms steps, pause, seek, gaps, 10 s cap), honest part colouring and Live AI timing; in the browser known tones, silence, cancelling parts, loudest-part naming, styles and colours, camera, keyboard, 3D/Flat switching, demo, live inputs and narrow windows | `frontend\src\tests\spectrum.test.ts`, `frontend\src\tests\audioEngine.test.ts`, `frontend\e2e\spectrum.spec.ts`, `frontend\e2e\livemodes.spec.ts` |
| Hiding controls: folding the Spectrum readings in 3D and Flat (the chart is redrawn larger, history and playback continue), hiding and showing all controls with the button and `C` (panel choices kept, focus, Space and `V` still work), the Soundstage camera moving into the freed space, the Spectrum filling desktop and phone windows, Stop reachable during live input | `frontend\src\tests\logic.test.ts`, `frontend\e2e\controls.spec.ts` |
| Permissions-Policy header on pages and API responses | `backend\tests\test_api.py` |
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
    HQ[Open-Unmix HQ on PyTorch]
    Cache[(Song cache<br/>FLAC parts)]
  end
  UI --> Store
  UI -- upload --> API
  API --> Jobs --> Demucs --> Cache
  Engine -- live stereo --> HQ
  HQ -- synchronized parts --> Engine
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
  audio/                  audio engine, file checks, demo song, analysis (FFT, spectrum, onsets, YIN pitch worker)
    live/                 live input: browser capture, Live Mix/AI/Studio graphs, service clients, playout scheduler
  instruments/            one component per instrument shape + registry
  scenes/                 canvas, camera, orbit layout, environment, effects, quality governor, presets
    soundstage/           Soundstage view: stage layout, camera framing, per-part band clouds
  shaders/                shared GLSL and materials
  state/                  Zustand stores (player, stems, settings, UI, live input)
  components/             interface panels and dialogs
  hooks/ utils/ tests/
frontend/e2e/             Playwright browser tests
backend/
  api/                    HTTP and WebSocket routes
  live/                   Live AI streaming separation, local audio bridge, binary message formats
  separation/             Demucs for songs and Open-Unmix HQ for Live AI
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

### Soundstage view

Measured with a real song split into five parts, on the same machine, with the Windows built-in software renderer (Microsoft Basic Render Driver) at 1280 × 800:

| Measurement | Universe view | Soundstage view |
|---|---|---|
| Frame rate | 48 fps | 17 to 24 fps |
| App work per frame (median) | 2.9 ms | 9 to 10 ms |
| Reading the stereo analysers, per frame | – | about 7 ms |
| Soundstage calculations, per frame | – | about 2 ms |

- The Soundstage reads three detailed spectra (left, right and the difference) for every part. To keep frames short, the parts take turns: each frame spends about 3 ms on these reads, or up to 15% of the frame time on slow devices. Each part's position is updated up to 30 times per second, and the smoothing uses the real time since that part's last update, so taking turns does not change the result. Before this change the reads took about 18 ms per frame.
- Most of the remaining gap comes from drawing the glowing shapes in software. Hiding them takes the Soundstage to 55 to 58 fps on this machine. Tests showed that the cost does not depend on the number of shapes, their size, the per-frame data upload or shader rebuilding, so it appears to be specific to the software renderer. Frame rates on a real graphics card were **not measured**.
- Chrome's default test renderer (SwiftShader) is slower: about 4 fps in the Universe view and 5 fps in the Soundstage, with a median of 10 to 12 ms of app work per frame in both views.

### Spectrum view

Measured with the demo (six parts) playing, on the same machine without a GPU, for 8 seconds per style, with a 5-second history. Each cell gives the frame rate and, in brackets, the time spent drawing the chart in each frame.

| Style | Loudest part, 1440 × 960 | Loudest part, 390 × 844 | Each part see-through, 1440 × 960 | Level (heat map), 1440 × 960 | Windows software renderer, 1440 × 960 |
|---|---|---|---|---|---|
| Lines | 41 fps (5.9 ms) | 28 fps (7.0 ms) | 34 fps (10.9 ms) | 37 fps (4.6 ms) | 20 fps (4.9 ms) |
| Mountain landscape | 35 fps (8.3 ms) | 21 fps (9.5 ms, detail lowered 2 steps) | 28 fps (8.1 ms) | 32 fps (7.9 ms) | 21 fps (7.3 ms) |
| Sonogram | 33 fps (8.2 ms) | 25 fps (11.4 ms) | 28 fps (11.8 ms, detail lowered 2 steps) | 35 fps (3.2 ms) | 21 fps (5.6 ms) |
| Flat | 41 fps (1.3 ms) | 35 fps (0.3 ms) | 32 fps (1.3 ms) | 37 fps (2.0 ms) | 19 fps (0.9 ms) |

- The first four columns use Chrome's SwiftShader renderer, the last one the Windows built-in software renderer (Microsoft Basic Render Driver). Frame rates on a real graphics card were **not measured**.
- Most of the app's work per frame is reading the analysers of all parts and the mix, which the Flat chart needs as well. With SwiftShader at 1440 × 960 the total work per frame was 19 to 33 ms, including the drawing time shown in brackets.
- The waterfall adapts its detail. When drawing takes more than 12 ms, or frames take more than 50 ms, for more than 20 frames, it draws fewer frequency points and fewer graphs, in up to three steps. After about 6 seconds of fast frames it goes back up one step. The history itself always keeps one graph per 50 ms.
- With the Windows software renderer, every view, the Flat chart and the Universe included, had pauses of 0.2 to 4.6 seconds in which the browser drew nothing. These pauses come from the renderer on this machine. Because time follows the audio clock, such a pause shows as an empty band in the waterfall, and the time axis stays correct.

### Live input

Measured in Chromium on the same machine with a **simulated** stereo desk feed (a real song sent into the page as a live audio stream). No physical microphone, audio interface or mixing desk was available, so the delay of real hardware and drivers is **not included** and was **not measured**.

| Measurement | Live input | Same song from a file, as one whole mix |
|---|---|---|
| Frame rate, Universe view (software renderer, 1280 × 800) | 19 to 22 fps | 15 to 18 fps |
| Frame rate, Soundstage view | 27 to 34 fps | 19 to 21 fps |
| App work per frame (median) | 1.0 to 2.0 ms | 1.3 to 2.1 ms |
| Soundstage reads and calculations, per frame | about 1.4 to 1.7 ms and 0.5 ms | – |

- Live input adds no measurable cost. Frame rates were the same or higher than for the same song played from a file with the same single visual.
- From a sound starting at the input to the level meter: 22 to 27 ms (median of three tries, in three test runs).
- From a sound starting at the input to the moving visuals: about 240 to 310 ms in the automated tests. These run Chrome's slowest software renderer at 4 to 5 frames per second, so most of this delay is the wait for the next frame. With a normal graphics card the visuals update about every 17 ms, but this was **not measured**.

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
| The model download fails | Check the internet connection and proxy. Download [file models](#ai-models) from Hugging Face or [Live AI weights](#live-ai) from Zenodo in advance. |
| CUDA out of memory | The song is retried on the CPU automatically. Close other GPU programs or set `MU3D_DEVICE=cpu`. |
| Graphics are choppy | Lower *Scene complexity* or *Particle density*, or keep *Adapt quality to frame rate* on. Check that hardware acceleration is on in the browser settings. |
| No sound | Click anywhere in the page first (browsers block sound until you interact), check the volume slider, and press *Restore full mix*. |
| Live input: "Access to audio inputs was blocked" | Allow microphone access for the page: click the icon at the left of the address bar, or open the browser's site settings. Then press *Start live input* again. On Windows, also check *Settings > Privacy & security > Microphone* and allow desktop apps and your browser. |
| Live input: "needs a secure page" | Open the app at `http://localhost:...` or `http://127.0.0.1:...`, or over `https`. Other plain `http` addresses cannot use audio inputs. |
| Live input: everything sits in the centre | The input is mono. Use a stereo audio interface, or the stereo output of a mixing desk, and choose it under *Input settings*. |
| Live input: *No sound detected* | Check the cable, the input gain on the interface or desk, and that the right input is selected. Another program may also hold the device. |
| Live input: "could not be opened" | Another program may be using the input exclusively. Close it, or turn off exclusive mode for the device in the Windows sound settings. |
| Live AI is "not available" | Start the service with `.\start.ps1`. Check the [Open-Unmix HQ download](#live-ai) (about 143 MB from Zenodo) and remove any old `MU3D_LIVE_MODEL` override. Live AI also waits while a song is being separated. |
| Live AI: "seconds skipped" | The computer separates more slowly than the music plays. Close other heavy programs, use a GPU (`.\start.ps1 -Gpu`), or set a larger `MU3D_LIVE_HOP_SECONDS`, which adds delay but skips less. |
| Live AI: "too slow for Live AI" | When Live AI starts, the service measures one separation. On a computer without a graphics card the browser draws the 3D scene on the processor too, which can make that measurement too slow. Use a computer with a graphics card, run the service with a GPU (`.\start.ps1 -Gpu`), close other heavy programs, or use Live Mix. |
| Live Studio inputs are missing or silent | Start first, then check Input settings. Check driver routing. If the browser only delivers mono or stereo, try **Local audio bridge**. |
| The audio bridge lists no inputs or is "not available" | Make sure `sounddevice` is installed (`backend\.venv\Scripts\python -m pip install sounddevice`), the interface is connected and its driver installed, then press **Refresh**. Check that `MU3D_BRIDGE` is not `0`. For an ASIO-only driver, set `MU3D_BRIDGE_ASIO=1` and restart the service. |
| Port 8000 is in use | `.\start.ps1 -Port 8001`. In development, also set `$env:MU3D_BACKEND_URL="http://127.0.0.1:8001"` before `npm run dev`. |
| Disk space | Each separated song uses about 5 to 15 MB per part in `backend\cache`. Delete the folder or a song's subfolder to free space. |

## Known limitations

- **No strings part from the AI.** The models here keep strings inside *Other instruments*. The strings shape appears in the demo and can be assigned to a separate input in Live Studio.
- **Guitar and piano are not always found.** The six-part model is less reliable for these two. They are kept only when they are loud and present long enough; the app never guesses an instrument from its frequency range.
- **Separation of songs is not real time.** Songs are processed once before playback. On the test machine's CPU this took 0.75 times the song length (four parts) to 1.5 times (six parts). Live AI uses a different model with four parts and a [measured delay](#live-ai).
- **Pitch is an estimate.** Pitch is measured with the YIN method and is shown only when the estimate is confident. It is not a note transcription.
- **Memory use grows with song length.** The browser keeps each part as uncompressed audio: about 84 MB per part for a 4-minute song, so about 420 MB for five parts.
- **Not verified here:** 60 frames per second on a real graphics card, the NVIDIA and Apple GPU paths, and browsers other than Chromium (Chrome/Edge). The development machine had no GPU.
- **Hit detection at very low frame rates.** Analysis runs once per drawn frame. Below about 20 frames per second some very short drum hits can be missed by the visuals. The sound is not affected.
- **Streaming services are not supported.** Spotify and similar services do not allow access to their audio. Use files you own.
- **Soundstage depth is an estimate.** It is based on clues in the finished stereo sound and cannot recover the original reverb or dry/wet settings. Parts with identical left and right channels, mono files and mixtures (*Other instruments*, the whole song) get a low confidence or no estimate. AI separation can also leave a little reverb or bleed from other instruments in a part, which can make it look wider or further back.
- **Live input never plays back.** There are no Solo or Mute buttons for live input. Sound from other programs, the system or the network is not captured. Available inputs depend on device routing, browser and driver support.
- **Live AI quality and delay.** Separating short windows is less clean than separating a whole song, and the parts follow the sound with a delay that depends on the computer. The quality of live separation was not measured against reference stems.
- **Live input was tested with simulated inputs only.** The tests feed generated tones and a real song into the browser as live streams, and use a simulated interface for the audio bridge. No physical microphone, audio interface, mixing desk or ASIO driver was tested, and only Chromium was tested. Hardware latency was not measured.

## Test music

The real-song tests and screenshots used two public-domain recordings by the U.S. Air Force Band, from Wikimedia Commons: *Here in My Heart* (Systems Go) and *Dance the Night Away* (Silver Wings). They are not included in the repository.

## License

MIT. See [LICENSE](LICENSE).
