import { useEffect } from 'react'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore, type Toast } from '../state/uiStore'
import { CloseIcon } from './icons'

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useUiStore((s) => s.dismissToast)
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), toast.kind === 'error' ? 12000 : 8000)
    return () => clearTimeout(timer)
  }, [toast, dismiss])
  const tone =
    toast.kind === 'error'
      ? 'border-rose-400/40 text-rose-100'
      : toast.kind === 'success'
        ? 'border-emerald-400/40 text-emerald-100'
        : 'border-sky-400/30 text-sky-50'
  return (
    <div className={`glass pointer-events-auto flex items-start gap-2 rounded-xl border px-3 py-2 text-sm ${tone}`} data-testid="toast">
      <p className="flex-1">{toast.message}</p>
      <button type="button" className="icon-btn h-6 w-6" onClick={() => dismiss(toast.id)} aria-label="Dismiss message">
        <CloseIcon width={12} height={12} />
      </button>
    </div>
  )
}

/** Toast messages (visual) plus a single polite live region for meaningful events. */
export function Notifications() {
  const toasts = useUiStore((s) => s.toasts)
  const announcement = useUiStore((s) => s.announcement)
  return (
    <>
      <div className="pointer-events-none absolute left-1/2 top-20 z-40 flex w-full max-w-md -translate-x-1/2 flex-col gap-2 px-4">
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} />
        ))}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="live-region">
        {announcement}
      </div>
    </>
  )
}

export function PerfStats() {
  const show = useSettingsStore((s) => s.showStats)
  const fps = useUiStore((s) => s.fps)
  const quality = useUiStore((s) => s.quality)
  const spectrum = useUiStore((s) => s.viewMode === 'spectrum')
  if (!show) return null
  return (
    <div className="glass pointer-events-none absolute right-4 top-20 z-20 rounded-lg px-2.5 py-1 text-xs tabular-nums text-white/80" aria-hidden="true">
      {fps.toFixed(0)} FPS{spectrum ? ' - Spectrum' : ` - ${quality} detail`}
    </div>
  )
}
