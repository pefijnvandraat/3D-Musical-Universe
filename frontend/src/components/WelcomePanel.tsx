import { useEffect, useId, useState } from 'react'
import { listTracks, type TrackDto } from '../api/separationApi'
import { loadCachedTrack, loadDemo, openLiveDialog, refreshBackendHealth } from '../app/controller'
import { MAX_FILE_MB } from '../audio/fileValidation'
import { useUiStore } from '../state/uiStore'
import { formatTime } from '../utils/format'
import { MicIcon, SparkIcon, UploadIcon } from './icons'
import { useFilePicker } from './TopBar'

/** First screen: explains the experience and offers upload, demo and recent tracks. */
export function WelcomePanel() {
  const picker = useFilePicker()
  const modelId = useId()
  const backend = useUiStore((s) => s.backend)
  const health = useUiStore((s) => s.health)
  const selectedModel = useUiStore((s) => s.selectedModel)
  const setSelectedModel = useUiStore((s) => s.setSelectedModel)
  const [recent, setRecent] = useState<TrackDto[]>([])

  useEffect(() => {
    if (backend !== 'online') return
    const controller = new AbortController()
    listTracks(controller.signal)
      .then((tracks) => setRecent(tracks.filter((t) => t.status === 'completed').slice(0, 5)))
      .catch(() => setRecent([]))
    return () => controller.abort()
  }, [backend])

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-4">
      <section
        className="glass glass-strong pointer-events-auto w-full max-w-xl rounded-3xl p-6 text-center"
        aria-labelledby="welcome-title"
        data-testid="welcome"
      >
        <h2 id="welcome-title" className="text-2xl font-semibold text-white">
          Turn a song into a living galaxy
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-white/70">
          Upload a song and AI splits it into its instruments. Each one becomes its own glowing world that moves only to its
          own sound. Fly around, pick an instrument, and solo or mute it.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button type="button" className="btn btn-primary px-5 py-2.5 text-sm" onClick={picker.open}>
            <UploadIcon /> Upload music
          </button>
          <button type="button" className="btn px-5 py-2.5 text-sm" onClick={() => void loadDemo()}>
            <SparkIcon /> Try the demo signals
          </button>
          <button
            type="button"
            className="btn px-5 py-2.5 text-sm"
            onClick={openLiveDialog}
            aria-haspopup="dialog"
            data-testid="welcome-live"
          >
            <MicIcon /> Use live input
          </button>
          {picker.input}
        </div>
        <p className="mt-2 text-xs text-white/50">
          MP3, WAV, FLAC, OGG, OPUS, M4A, AAC or AIFF, up to {MAX_FILE_MB} MB. You can also drop a file anywhere. The demo
          uses generated test tones, not AI separation. Live input shows a microphone, audio interface, mixing desk or DAW
          as one mix, as parts separated by the AI on this computer, or as the channels you name. It is analysed only,
          never recorded.
        </p>

        <div className="mt-5 rounded-2xl bg-white/5 p-3 text-left text-sm">
          {backend === 'online' && health ? (
            <>
              <p className="text-white/80">
                <span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 rounded-full bg-emerald-400" />
                AI separation is ready on <strong>{health.device_name}</strong>.
              </p>
              <label htmlFor={modelId} className="field-label mt-2">
                Separation model
              </label>
              <select
                id={modelId}
                className="select"
                value={selectedModel ?? health.default_model}
                onChange={(e) => setSelectedModel(e.target.value)}
              >
                {health.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-white/55">
                {health.models.find((m) => m.id === (selectedModel ?? health.default_model))?.description}
              </p>
            </>
          ) : backend === 'offline' ? (
            <div className="text-white/75">
              <p>
                <span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 rounded-full bg-rose-400" />
                The AI separation service is not running. You can still play a song as one combined visual, or start the
                backend (see Help) to see each instrument.
              </p>
              <button type="button" className="btn mt-2" onClick={() => void refreshBackendHealth()}>
                Check again
              </button>
            </div>
          ) : (
            <p className="text-white/60">Checking the AI separation service...</p>
          )}
        </div>

        {recent.length > 0 && (
          <div className="mt-4 text-left">
            <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-white/55">Already separated</h3>
            <ul className="mt-1.5 flex flex-col gap-1">
              {recent.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm text-white/85 hover:bg-white/10"
                    onClick={() => void loadCachedTrack(t.id)}
                  >
                    <span className="truncate">{t.title}</span>
                    <span className="ml-3 shrink-0 text-xs text-white/50">
                      {t.stems.length} parts{t.duration ? ` - ${formatTime(t.duration)}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  )
}
