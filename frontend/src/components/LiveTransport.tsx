import { useRef, useState } from 'react'
import { LIVE_MODE_NAMES, audioEngine, liveLevels, openLiveDialog, stopLive } from '../app/controller'
import { describeChannels } from '../audio/live/LiveCapture'
import { useAnimationFrame } from '../hooks/useAnimationFrame'
import { useLiveStore, type AiSession } from '../state/liveStore'
import { formatTime, formatTimeSpoken } from '../utils/format'
import { ChannelMeters } from './ChannelMeters'
import { MicIcon, StopIcon } from './icons'

/** Meter range: -60 dBFS (empty) to 0 dBFS (full). */
const METER_FLOOR_DB = -60
/** Below this peak level for a while, the input counts as silent. */
const SILENCE_DB = -65
const SILENCE_MS = 2500

const meterScale = (db: number) => Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / -METER_FLOOR_DB))
const dbText = (db: number) => (db <= -100 ? 'silent' : `${Math.round(db)} dB`)

function MeterRow({ label, barRef }: { label: string; barRef: React.RefObject<HTMLSpanElement | null> }) {
  return (
    <div className="flex items-center gap-1.5 text-[0.65rem] text-white/60">
      <span className="w-2">{label}</span>
      <div className="meter w-24 sm:w-32">
        <span ref={barRef} style={{ background: 'linear-gradient(90deg, #34d399, #fde047 75%, #f87171)' }} />
      </div>
    </div>
  )
}

/** Short status of Live AI. Not a live region: the controller announces the meaningful changes (ready, failed). */
function aiStatusText(ai: AiSession): string {
  if (ai.phase !== 'running') return `${ai.message}...`
  const parts = [`Parts ${(ai.delaySeconds ?? 0).toFixed(1)} s behind the sound`]
  if (ai.skippedSeconds > 0.05) parts.push(`${ai.skippedSeconds.toFixed(1)} s skipped (computer too slow)`)
  if (ai.unsentBlocks > 0) parts.push(`${ai.unsentBlocks} input blocks skipped`)
  if (ai.droppedChunks > 0) parts.push(`${ai.droppedChunks} results dropped`)
  if (ai.lateChunks > 0) parts.push(`${ai.lateChunks} late`)
  return parts.join(', ')
}

/** Bottom bar while a live input is analysed: elapsed time, levels, and Stop. No timeline or volume, since nothing is played. */
export function LiveTransport() {
  const active = useLiveStore((s) => s.active)
  const muted = useLiveStore((s) => s.muted)
  const ai = useLiveStore((s) => s.ai)
  const applied = useLiveStore((s) => s.appliedAssignments)
  const bridgeDevices = useLiveStore((s) => s.bridgeDevices)
  const elapsedRef = useRef<HTMLSpanElement>(null)
  const leftRef = useRef<HTMLSpanElement>(null)
  const rightRef = useRef<HTMLSpanElement>(null)
  const lastText = useRef(0)
  const lastSound = useRef(performance.now())
  const [summary, setSummary] = useState({ elapsed: 0, left: -160, right: null as number | null, silent: false })

  useAnimationFrame(() => {
    const t = audioEngine.getCurrentTime()
    if (elapsedRef.current) elapsedRef.current.textContent = formatTime(t)
    const levels = liveLevels()
    if (!levels) return
    if (leftRef.current) leftRef.current.style.transform = `scaleX(${meterScale(levels.leftDb).toFixed(3)})`
    if (rightRef.current) rightRef.current.style.transform = `scaleX(${meterScale(levels.rightDb ?? levels.leftDb).toFixed(3)})`
    const now = performance.now()
    if (levels.peakDb > SILENCE_DB) lastSound.current = now
    // Text changes twice a second at most, and is not a live region, so screen readers are not flooded.
    if (now - lastText.current > 500) {
      lastText.current = now
      setSummary({ elapsed: t, left: levels.leftDb, right: levels.rightDb, silent: now - lastSound.current > SILENCE_MS })
    }
  })

  const mono = active?.channels === 1
  const levelText = mono || summary.right === null
    ? `Level ${dbText(summary.left)}`
    : `Left ${dbText(summary.left)}, right ${dbText(summary.right)}`
  const studio = active?.mode === 'studio'
  const bridge = studio && active?.studioSource === 'bridge'
  const channelNames = bridge ? (bridgeDevices.find((d) => d.id === active?.deviceId)?.channelNames ?? null) : null
  const detail = active
    ? bridge
      ? `${active.label} - ${active.channels ?? 0} channels through the audio bridge`
      : `${active.label} - ${describeChannels(active.channels, studio)}`
    : 'Connecting...'

  return (
    <footer className="glass pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2.5" aria-label="Live input" data-testid="live-transport">
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="relative flex h-3 w-3">
          <span className={`absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-60 ${muted ? '' : 'motion-safe:animate-ping'}`} />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-rose-500" />
        </span>
        <span className="text-xs font-bold tracking-[0.2em] text-rose-200">LIVE</span>
      </div>

      <div className="min-w-[10rem] max-w-[18rem] shrink">
        <p className="truncate text-sm font-semibold text-white" data-testid="track-title">
          {active ? LIVE_MODE_NAMES[active.mode] : 'Live input'}
        </p>
        <p className="truncate text-[0.7rem] text-white/60" data-testid="live-detail">
          {detail}
        </p>
      </div>

      <p className="text-xs text-white/75">
        <span className="sr-only">Listening for {formatTimeSpoken(summary.elapsed)}. </span>
        <span aria-hidden="true">
          Listening <span ref={elapsedRef} className="tabular-nums text-white" data-testid="live-elapsed">0:00</span>
        </span>
      </p>

      <div className="flex flex-col gap-0.5" aria-hidden="true">
        {mono ? (
          <MeterRow label="M" barRef={leftRef} />
        ) : (
          <>
            <MeterRow label="L" barRef={leftRef} />
            <MeterRow label="R" barRef={rightRef} />
          </>
        )}
      </div>
      <p className="w-40 text-[0.7rem] tabular-nums text-white/70" data-testid="live-levels">
        {levelText}
      </p>

      {studio && (
        <div className="flex items-center gap-2" data-testid="live-studio-meters">
          <span className="text-[0.65rem] text-white/60">{applied?.length ?? 0} instruments</span>
          <ChannelMeters names={channelNames} compact />
        </div>
      )}

      {ai && (
        <p className="max-w-[16rem] text-[0.7rem] text-cyan-100/90" data-testid="live-ai-status">
          {aiStatusText(ai)}
        </p>
      )}

      {(muted || summary.silent) && (
        <p className="text-[0.7rem] text-amber-200" data-testid="live-silence">
          {muted ? 'Paused by the system' : 'No sound detected. Check the input level and cable.'}
        </p>
      )}

      <p className="hidden text-[0.68rem] text-white/50 lg:block">Not played through your speakers. Nothing is recorded.</p>

      <div className="ml-auto flex items-center gap-2">
        <button type="button" className="btn" onClick={openLiveDialog} data-testid="live-settings">
          <MicIcon /> Input settings
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            stopLive()
            // The bar unmounts; return focus to the control that can start live input again.
            requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="live-open"]')?.focus())
          }}
          data-testid="live-stop"
          data-live-focus
        >
          <StopIcon /> Stop live input
        </button>
      </div>
    </footer>
  )
}
