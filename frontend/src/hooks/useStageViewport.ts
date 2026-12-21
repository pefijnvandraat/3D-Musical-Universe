import { useEffect, useRef } from 'react'
import { useUiStore } from '../state/uiStore'

/**
 * Measures the part of the window that the side panels, the transport bar and
 * the Soundstage legend leave free, so the camera can frame the stage there.
 */
export function useStageViewport(active: boolean, hasLegend: boolean) {
  const areaRef = useRef<HTMLDivElement>(null)
  const legendRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const setViewport = useUiStore.getState().setStageViewport
    const area = areaRef.current
    if (!active || !area) {
      setViewport(null)
      return
    }
    const measure = () => {
      const r = area.getBoundingClientRect()
      const legend = legendRef.current?.getBoundingClientRect()
      const bottom = legend && legend.height > 0 ? Math.min(r.bottom, legend.top) : r.bottom
      setViewport({ left: r.left, top: r.top, right: r.right, bottom })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    if (legendRef.current) observer.observe(legendRef.current)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [active, hasLegend])

  return { areaRef, legendRef }
}
