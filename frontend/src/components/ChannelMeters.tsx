import { useRef, useState } from 'react'
import { liveChannelLevels } from '../app/controller'
import { useAnimationFrame } from '../hooks/useAnimationFrame'

const FLOOR_DB = -60
const scale = (db: number) => Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB))

/**
 * One small level bar per input channel of a Live Studio input, so you can
 * see which channel carries sound while you map them. The bars move every
 * frame; the text values change at most twice a second and are not a live region.
 */
export function ChannelMeters({ names, compact = false }: { names?: readonly string[] | null; compact?: boolean }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  const last = useRef(0)
  const [levels, setLevels] = useState<number[]>([])

  useAnimationFrame(() => {
    const values = liveChannelLevels()
    if (!values) return
    values.forEach((db, i) => {
      const bar = bars.current[i]
      if (bar) bar.style.transform = `scaleY(${scale(db).toFixed(3)})`
    })
    const now = performance.now()
    if (values.length !== levels.length || now - last.current > 500) {
      last.current = now
      setLevels(values.map((v) => Math.round(v)))
    }
  })

  if (levels.length === 0) return null
  return (
    <ul className="flex flex-wrap items-end gap-1.5" aria-label="Input channel levels" data-testid="channel-meters">
      {levels.map((db, i) => {
        const name = names?.[i]
        const text = db <= -100 ? 'silent' : `${db} dB`
        return (
          <li key={i} className="flex flex-col items-center gap-0.5 text-[0.6rem] text-white/60" title={name ?? undefined}>
            <span className={`relative w-2.5 overflow-hidden rounded-sm bg-white/10 ${compact ? 'h-6' : 'h-10'}`} aria-hidden="true">
              <span
                ref={(el) => {
                  bars.current[i] = el
                }}
                className="absolute inset-0 origin-bottom"
                style={{ background: 'linear-gradient(0deg, #34d399, #fde047 75%, #f87171)', transform: 'scaleY(0)' }}
              />
            </span>
            <span aria-hidden="true">{i + 1}</span>
            <span className="sr-only">
              Input {i + 1}
              {name ? ` (${name})` : ''}: {text}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
