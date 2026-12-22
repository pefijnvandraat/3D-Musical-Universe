import { useRef, useState } from 'react'
import { audioEngine, restart, seek, setVolume, togglePlay } from '../app/controller'
import { useAnimationFrame } from '../hooks/useAnimationFrame'
import { usePlayerStore } from '../state/playerStore'
import { formatTime, formatTimeSpoken } from '../utils/format'
import { PauseIcon, PlayIcon, RestartIcon, VolumeIcon } from './icons'

export function TransportBar() {
  const status = usePlayerStore((s) => s.status)
  const duration = usePlayerStore((s) => s.duration)
  const track = usePlayerStore((s) => s.track)
  const volume = usePlayerStore((s) => s.volume)
  const [position, setPosition] = useState(0)
  const scrubbing = useRef(false)
  const lastUpdate = useRef(0)
  const timeRef = useRef<HTMLSpanElement>(null)
  const sliderRef = useRef<HTMLInputElement>(null)
  const disabled = status === 'empty'
  const playing = status === 'playing'

  useAnimationFrame(() => {
    if (scrubbing.current) return
    const t = audioEngine.getCurrentTime()
    if (timeRef.current) timeRef.current.textContent = formatTime(t)
    if (sliderRef.current) {
      sliderRef.current.value = String(t)
      sliderRef.current.style.setProperty('--fill', `${duration > 0 ? (t / duration) * 100 : 0}%`)
    }
    const now = performance.now()
    if (now - lastUpdate.current > 500) {
      lastUpdate.current = now
      setPosition(t)
    }
  })

  const valueText = `${formatTimeSpoken(position)} of ${formatTimeSpoken(duration)}`

  return (
    <footer className="glass pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2.5" aria-label="Playback">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-900 shadow-[0_0_24px_rgba(167,139,250,0.55)] transition hover:scale-105 disabled:opacity-40 disabled:hover:scale-100"
          onClick={() => void togglePlay()}
          disabled={disabled}
          aria-label={playing ? 'Pause' : 'Play'}
          title={playing ? 'Pause (Space)' : 'Play (Space)'}
          data-testid="play-button"
        >
          {playing ? <PauseIcon width={18} height={18} /> : <PlayIcon width={18} height={18} />}
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void restart()}
          disabled={disabled}
          aria-label="Restart from the beginning"
          title="Restart"
        >
          <RestartIcon />
        </button>
      </div>

      <div className="min-w-[10rem] max-w-[16rem] shrink max-sm:flex-1">
        <p className="truncate text-sm font-semibold text-white" data-testid="track-title">
          {track?.title ?? 'No track loaded'}
        </p>
        <p className="truncate text-[0.7rem] text-white/55">{track?.detail ?? 'Upload music or try the demo'}</p>
      </div>

      <div className="flex min-w-[14rem] flex-1 items-center gap-2">
        <span ref={timeRef} className="w-11 text-right text-xs tabular-nums text-white/75" data-testid="current-time">
          0:00
        </span>
        <input
          ref={sliderRef}
          type="range"
          className="range flex-1"
          min={0}
          max={duration || 1}
          step={0.01}
          defaultValue={0}
          disabled={disabled}
          aria-label="Playback position"
          aria-valuetext={valueText}
          data-testid="timeline"
          onPointerDown={() => {
            scrubbing.current = true
          }}
          onPointerUp={() => {
            scrubbing.current = false
          }}
          onPointerCancel={() => {
            scrubbing.current = false
          }}
          onBlur={() => {
            scrubbing.current = false
          }}
          onChange={(e) => {
            const t = Number(e.target.value)
            seek(t)
            setPosition(t)
            if (timeRef.current) timeRef.current.textContent = formatTime(t)
          }}
        />
        <span className="w-11 text-xs tabular-nums text-white/55" data-testid="duration">
          {formatTime(duration)}
        </span>
      </div>

      <div className="flex w-40 items-center gap-2">
        <VolumeIcon className="shrink-0 text-white/70" />
        <input
          type="range"
          className="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-label="Volume"
          aria-valuetext={`${Math.round(volume * 100)}%`}
          style={{ ['--fill' as string]: `${volume * 100}%` }}
          onChange={(e) => setVolume(Number(e.target.value))}
          data-testid="volume"
        />
      </div>
    </footer>
  )
}
