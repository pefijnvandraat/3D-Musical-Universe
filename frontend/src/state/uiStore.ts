import { create } from 'zustand'
import type { HealthDto } from '../api/separationApi'

export type JobPhase =
  | 'idle'
  | 'checking'
  | 'uploading'
  | 'queued'
  | 'separating'
  | 'downloading'
  | 'decoding'
  | 'generating'
  | 'ready'
  | 'error'
  | 'cancelled'

export interface JobState {
  phase: JobPhase
  /** 0..1 progress of the current phase (null when indeterminate). */
  progress: number | null
  stage: string
  fileName: string | null
  error: string | null
  trackId: string | null
  canCancel: boolean
}

export type BackendStatus = 'unknown' | 'online' | 'offline'

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  message: string
}

export type QualityLevel = 'low' | 'medium' | 'high'

interface UiState {
  job: JobState
  backend: BackendStatus
  health: HealthDto | null
  selectedModel: string | null
  helpOpen: boolean
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  cameraResetToken: number
  focusToken: number
  quality: QualityLevel
  fps: number
  toasts: Toast[]
  /** Text for the polite live region (meaningful events only). */
  announcement: string
  setJob: (patch: Partial<JobState>) => void
  resetJob: () => void
  setBackend: (status: BackendStatus, health: HealthDto | null) => void
  setSelectedModel: (model: string) => void
  setHelpOpen: (open: boolean) => void
  togglePanel: (side: 'left' | 'right') => void
  requestCameraReset: () => void
  requestFocus: () => void
  setQuality: (quality: QualityLevel) => void
  setFps: (fps: number) => void
  pushToast: (kind: Toast['kind'], message: string) => void
  dismissToast: (id: number) => void
  announce: (message: string) => void
}

const IDLE_JOB: JobState = {
  phase: 'idle',
  progress: null,
  stage: '',
  fileName: null,
  error: null,
  trackId: null,
  canCancel: false,
}

let toastId = 0

/** Narrow windows start with side panels closed so the scene stays visible; users can still open them. */
export function initialPanels(width: number): { left: boolean; right: boolean } {
  return { left: width >= 760, right: width >= 1100 }
}

const startPanels = initialPanels(typeof window === 'undefined' ? 1440 : window.innerWidth)

export const useUiStore = create<UiState>()((set) => ({
  job: IDLE_JOB,
  backend: 'unknown',
  health: null,
  selectedModel: null,
  helpOpen: false,
  leftPanelOpen: startPanels.left,
  rightPanelOpen: startPanels.right,
  cameraResetToken: 0,
  focusToken: 0,
  quality: 'high',
  fps: 0,
  toasts: [],
  announcement: '',
  setJob: (patch) => set((s) => ({ job: { ...s.job, ...patch } })),
  resetJob: () => set({ job: IDLE_JOB }),
  setBackend: (backend, health) =>
    set((s) => ({
      backend,
      health,
      selectedModel: s.selectedModel ?? health?.default_model ?? null,
    })),
  setSelectedModel: (selectedModel) => set({ selectedModel }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  togglePanel: (side) =>
    set((s) => (side === 'left' ? { leftPanelOpen: !s.leftPanelOpen } : { rightPanelOpen: !s.rightPanelOpen })),
  requestCameraReset: () => set((s) => ({ cameraResetToken: s.cameraResetToken + 1 })),
  requestFocus: () => set((s) => ({ focusToken: s.focusToken + 1 })),
  setQuality: (quality) => set({ quality }),
  setFps: (fps) => set({ fps }),
  pushToast: (kind, message) =>
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id: ++toastId, kind, message }] })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  announce: (message) => set({ announcement: message }),
}))
