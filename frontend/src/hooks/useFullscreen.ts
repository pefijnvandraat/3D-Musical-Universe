import { useCallback, useEffect, useState } from 'react'

export function useFullscreen(): { isFullscreen: boolean; toggle: () => void; supported: boolean } {
  const supported = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen
  const [isFullscreen, setIsFullscreen] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement)

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen?.()
  }, [])

  return { isFullscreen, toggle, supported }
}
