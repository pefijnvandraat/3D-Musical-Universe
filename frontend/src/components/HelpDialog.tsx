import { useEffect, useRef } from 'react'
import { useUiStore } from '../state/uiStore'
import { CloseIcon } from './icons'

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play or pause'],
  ['Left / Right arrow', 'Jump back or forward 5 seconds'],
  ['1 - 9', 'Select an instrument'],
  ['S / M', 'Solo or mute the selected instrument'],
  ['Esc', 'Clear the selection'],
  ['R', 'Reset the camera'],
  ['V', 'Switch between Universe, Soundstage and Spectrum'],
  ['C', 'Hide or show all controls'],
  ['F', 'Full screen'],
  ['H', 'Open or close this help'],
]

export function HelpDialog() {
  const open = useUiStore((s) => s.helpOpen)
  const setOpen = useUiStore((s) => s.setHelpOpen)
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      onClose={() => setOpen(false)}
      aria-labelledby="help-title"
      className="glass m-auto max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6 text-left text-white/85"
    >
      <div className="flex items-start justify-between">
        <h2 id="help-title" className="text-xl font-semibold text-white">
          How Music Universe 3D works
        </h2>
        <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close help">
          <CloseIcon />
        </button>
      </div>

      <h3 className="mt-4 font-semibold text-white">Getting started</h3>
      <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">
        <li>Choose <strong>Upload music</strong> (or drop a file on the window).</li>
        <li>The AI splits the song into parts such as vocals, drums, bass and other instruments. This happens once per song; the result is remembered.</li>
        <li>Press play. Each part gets its own shape that reacts only to its own sound.</li>
      </ol>

      <h3 className="mt-4 font-semibold text-white">What you see</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li><strong>Vocals</strong> - flowing ribbons in cyan, violet and magenta. They follow the voice and its pitch.</li>
        <li><strong>Drums</strong> - orange and red particle explosions and shockwaves on every hit.</li>
        <li><strong>Bass</strong> - a large blue and purple energy sphere that swells with low notes.</li>
        <li><strong>Piano</strong> - floating crystals that light up on notes and fade gently.</li>
        <li><strong>Guitar</strong> - green and turquoise spirals that widen as the guitar gets louder.</li>
        <li><strong>Strings</strong> - golden flowing light filaments (only shown if a strings part is available).</li>
        <li><strong>Other instruments</strong> - a swirling nebula for everything the AI could not name.</li>
        <li>The star in the middle reflects the whole song. It flares at big climaxes and calms in quiet passages.</li>
      </ul>
      <p className="mt-2 text-xs text-white/60">
        Only parts the AI actually separated are shown. Guitar and piano need the 6-part model; if one of them is too faint
        to separate reliably it stays inside "Other instruments". Pitch readings are estimates.
      </p>

      <h3 className="mt-4 font-semibold text-white">Soundstage view</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li>Choose <strong>Soundstage</strong> at the top (or press V) to see where each part sits in the stereo picture. It only analyses the sound; it never changes the mix.</li>
        <li><strong>Left to right</strong> is the measured stereo position. <strong>Bottom to top</strong> is frequency, from 20 Hz to 22 kHz. Brighter and larger means louder; wider shapes mean a wider stereo sound.</li>
        <li><strong>Front to back</strong> is an <em>estimate</em> from stereo spread, reverb build-up after notes start, and fade speed. A finished stereo file does not reveal the original reverb or dry/wet settings, so the confidence never goes above medium. Long shapes along the depth axis mean an uncertain estimate.</li>
        <li>Mono files, parts with identical left and right, and mixtures such as "Other instruments" are marked in the Soundstage panel. Its table lists the same information as text.</li>
      </ul>

      <h3 className="mt-4 font-semibold text-white">Spectrum view</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li>Choose <strong>Spectrum</strong> at the top (or press V) to see how loud each frequency is, from 20 Hz to 22 kHz (or the highest frequency the input carries).</li>
        <li>In <strong>3D</strong>, the Spectrum is a waterfall. The newest frequency graph is at the front. Every 50 milliseconds of playback or input, a new graph comes in at the front and the earlier ones move one step back. The oldest drops off at the back. Front to back is time, from "now" to the History length (2 to 10 seconds, 5 by default).</li>
        <li><strong>Style</strong>: <em>Lines</em> shows stacked line graphs. <em>Mountain landscape</em> shows a shaded surface. <em>Sonogram (top view)</em> shows the whole history as an image seen from above, with brightness for level.</li>
        <li><strong>Colour</strong>: <em>Loudest part</em> colours each point in the colour of the part that is loudest at that frequency and moment. Grey means too quiet to tell, or a hidden part. <em>Each part, see-through</em> draws one waterfall per part on top of each other. <em>Level (heat map)</em> colours by level, from dark (quiet) to bright (loud), for the signal you choose.</li>
        <li>Parts only appear when the source really has them: separated songs, Live AI and Live Studio channels. A song without separated parts and Live Mix are one whole mix, shown in one colour. No instruments are invented. For Live AI, the time axis follows the separated parts, which run a fixed delay behind the input. Choose "Live input (now)" to see the incoming signal alone.</li>
        <li>When playback pauses, the waterfall stands still. A seek or a restart starts a new history from that point. If the computer is too busy to keep up for more than a quarter of a second, that moment stays empty, because there is no measurement for it.</li>
        <li>Select a name under the chart to show that part alone. Select it again for all parts.</li>
        <li>Drag to rotate and scroll or pinch to zoom. With the chart focused, use arrow keys, plus and minus, and Home to reset. Choose <strong>Flat</strong> for a straight-on reading of the current spectrum.</li>
        <li>Frequency increases from left to right on a logarithmic scale. Bottom to top is level in dBFS: 0 dBFS is a full-scale tone, and every 6 dB is about half or double the signal.</li>
        <li>Choose the <strong>Signal</strong>: all parts together, or one separated part or input channel. Show left and right as separate lines, or combined. Combined uses the energy of both sides, so sounds in opposite phase do not cancel out.</li>
        <li>Move the pointer over the front of the waterfall or the floor, or use the <strong>Inspect frequency</strong> slider, to read one frequency. The readout also names the loudest part there. Peak hold keeps the highest level for 1.5 seconds. The table below lists the level and the loudest part per octave as text.</li>
        <li>Select <strong>Legend, readings and octave table</strong> under the chart to fold that part away. The chart grows into the space. Select it again to bring the readings back. The choice is kept for 3D and Flat.</li>
        <li>The spectrum is measured before the volume and Mute, so it shows the signal itself. Changing the view, style or colour does not pause or change the sound.</li>
      </ul>

      <h3 className="mt-4 font-semibold text-white">Live input</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li>Choose <strong>Live input</strong> to show a microphone, USB audio interface, mixing desk or DAW output as it sounds. The browser asks for permission only when you press Start.</li>
        <li><strong>Live Mix</strong> shows the input as one whole mix.</li>
        <li><strong>Live AI</strong> uses Open-Unmix HQ on this computer to estimate vocals, drums, bass and other from stereo music. The first run downloads about 143 MB of MIT-licensed weights from Zenodo. The bottom bar shows the delay and any skipped audio. If separation stops, the same input continues as Live Mix.</li>
        <li><strong>Live Studio</strong> shows up to 32 channels as the instruments you choose. Press Start, then open Input settings to check the meters and name or pair channels. Some browsers and drivers only deliver mono or stereo. If channels are missing or silent, try the <em>local audio bridge</em>.</li>
        <li>The sound is analysed on this computer only. It is not recorded, saved or uploaded, and it is not played through your speakers.</li>
        <li>Left and right need a stereo input. Built-in microphones are usually mono and show everything in the middle.</li>
        <li>Stop releases the input at once. Loading a file or the demo also stops it. If the device is unplugged, the app says so and stops.</li>
      </ul>

      <h3 className="mt-4 font-semibold text-white">Moving around</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li>Drag with the left mouse button to rotate. Scroll to zoom. Drag with the right mouse button to pan.</li>
        <li>Click a shape (or a name in the left panel) to select it. Use <em>Focus</em> to fly the camera to it.</li>
        <li><strong>Solo / Mute</strong> change what you hear. <strong>Show / Hide</strong> only changes what you see.</li>
        <li>The panel buttons at the sides open and close the side panels. <strong>Hide controls</strong> (the sliders button at the top right, or C) hides all controls in every view, so the picture fills the window. Music and live input keep going. During live input, the live status and Stop stay in the corner. Select <strong>Show controls</strong> or press C to bring everything back as you left it.</li>
      </ul>

      <h3 className="mt-4 font-semibold text-white">Keyboard shortcuts</h3>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {SHORTCUTS.map(([key, action]) => (
          <div key={key} className="contents">
            <dt>
              <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-xs">{key}</kbd>
            </dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>

      <h3 className="mt-4 font-semibold text-white">If something does not work</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        <li>
          "AI separation offline": start the backend with <code className="rounded bg-white/10 px-1">backend\start.ps1</code>{' '}
          and press <em>Check again</em>. Without it, songs play as one combined visual.
        </li>
        <li>Slow or choppy graphics: lower <em>Scene complexity</em> or <em>Particle density</em> on the right.</li>
        <li>
          Live input blocked: allow microphone access for this page in the browser's site settings, then press Start again.
        </li>
        <li>
          Live AI or the audio bridge not available: start the backend (see above). The audio bridge also needs the{' '}
          <code className="rounded bg-white/10 px-1">sounddevice</code> package; see the README.
        </li>
      </ul>
    </dialog>
  )
}
