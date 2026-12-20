import { cancelProcessing, dismissJobError } from '../app/controller'
import { useUiStore, type JobPhase } from '../state/uiStore'

const TITLES: Partial<Record<JobPhase, string>> = {
  checking: 'Preparing',
  uploading: 'Uploading your music',
  queued: 'Waiting for the AI model',
  separating: 'Separating instruments with AI',
  downloading: 'Fetching the separated instruments',
  decoding: 'Preparing audio',
  generating: 'Building the demo',
  error: 'That did not work',
}

/** Progress card for uploads, AI separation and decoding. */
export function ProcessingOverlay() {
  const job = useUiStore((s) => s.job)
  if (job.phase === 'idle' || job.phase === 'ready' || job.phase === 'cancelled') return null
  const percent = job.progress !== null ? Math.round(job.progress * 100) : null
  const isError = job.phase === 'error'

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-4">
      <section
        className="glass pointer-events-auto w-full max-w-md rounded-2xl p-5"
        aria-labelledby="processing-title"
        data-testid="processing-overlay"
      >
        <h2 id="processing-title" className="text-lg font-semibold text-white">
          {TITLES[job.phase] ?? 'Working'}
        </h2>
        {job.fileName && <p className="mt-0.5 truncate text-sm text-white/60">{job.fileName}</p>}
        {isError ? (
          <p className="mt-3 text-sm text-rose-200" data-testid="processing-error">
            {job.error}
          </p>
        ) : (
          <>
            <p className="mt-3 text-sm text-white/80" data-testid="processing-stage">
              {job.stage}
            </p>
            <div
              className="mt-3 h-2 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-label={TITLES[job.phase] ?? 'Progress'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              aria-valuetext={percent !== null ? `${percent}%` : 'In progress'}
            >
              {percent !== null ? (
                <div
                  className="h-full rounded-full bg-gradient-to-r from-violet-400 to-cyan-300 transition-[width] duration-300"
                  style={{ width: `${percent}%` }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-gradient-to-r from-violet-400 to-cyan-300" />
              )}
            </div>
            <p className="mt-1 text-right text-xs tabular-nums text-white/55">{percent !== null ? `${percent}%` : ''}</p>
            {job.phase === 'separating' && (
              <p className="mt-2 text-xs text-white/55">
                The AI listens to the whole song and splits it into vocals, drums, bass and more. On a computer without a
                graphics card this takes roughly as long as the song itself.
              </p>
            )}
          </>
        )}
        <div className="mt-4 flex justify-end gap-2">
          {isError ? (
            <button type="button" className="btn" onClick={dismissJobError}>
              Close
            </button>
          ) : (
            job.canCancel && (
              <button type="button" className="btn" onClick={() => void cancelProcessing()}>
                Cancel
              </button>
            )
          )}
        </div>
      </section>
    </div>
  )
}
