import { useEffect, useRef } from 'react'

/** Calls `callback(dt)` on every animation frame while mounted (no re-renders). */
export function useAnimationFrame(callback: (dt: number) => void, enabled = true): void {
  const ref = useRef(callback)
  ref.current = callback
  useEffect(() => {
    if (!enabled) return
    let id = 0
    let last = performance.now()
    const loop = (now: number) => {
      ref.current((now - last) / 1000)
      last = now
      id = requestAnimationFrame(loop)
    }
    id = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(id)
  }, [enabled])
}
