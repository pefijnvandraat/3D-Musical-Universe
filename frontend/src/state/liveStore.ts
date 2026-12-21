import { create } from 'zustand'
import type { LiveDevice, LiveErrorKind } from '../audio/live/LiveCapture'

/**
 * idle: never started. requesting: waiting for the browser's permission or
 * the device. live: analysing. stopped: the user stopped it or chose a file.
 * disconnected: the device went away. error: it could not start.
 */
export type LiveStatus = 'idle' | 'requesting' | 'live' | 'stopped' | 'disconnected' | 'error'

export interface ActiveInput {
  deviceId: string
  label: string
  channels: number | null
  sampleRate: number | null
  processing: string[]
}

interface LiveState {
  status: LiveStatus
  /** Plain-language reason for 'error' and 'disconnected'. */
  message: string | null
  errorKind: LiveErrorKind | null
  devices: LiveDevice[]
  /** False until the browser shows device names, which it does only after access is allowed. */
  labelled: boolean
  /** '' means the browser's default input. */
  selectedDeviceId: string
  active: ActiveInput | null
  /** The system paused the input without ending it. */
  muted: boolean
  dialogOpen: boolean
  setDialogOpen: (open: boolean) => void
  selectDevice: (id: string) => void
  setDevices: (devices: LiveDevice[], labelled: boolean) => void
  setRequesting: () => void
  setLive: (active: ActiveInput) => void
  setStopped: () => void
  setDisconnected: (message: string) => void
  setError: (kind: LiveErrorKind, message: string) => void
  setMuted: (muted: boolean) => void
}

export const useLiveStore = create<LiveState>()((set) => ({
  status: 'idle',
  message: null,
  errorKind: null,
  devices: [],
  labelled: false,
  selectedDeviceId: '',
  active: null,
  muted: false,
  dialogOpen: false,
  setDialogOpen: (dialogOpen) => set({ dialogOpen }),
  selectDevice: (selectedDeviceId) => set({ selectedDeviceId }),
  setDevices: (devices, labelled) =>
    set((s) => ({
      devices,
      labelled,
      // Keep the choice only while that device still exists.
      selectedDeviceId: devices.some((d) => d.id === s.selectedDeviceId) ? s.selectedDeviceId : '',
    })),
  setRequesting: () => set({ status: 'requesting', message: null, errorKind: null }),
  setLive: (active) =>
    set({ status: 'live', active, selectedDeviceId: active.deviceId, message: null, errorKind: null, muted: false }),
  setStopped: () => set({ status: 'stopped', active: null, muted: false }),
  setDisconnected: (message) => set({ status: 'disconnected', active: null, muted: false, message, errorKind: null }),
  setError: (errorKind, message) => set({ status: 'error', active: null, muted: false, message, errorKind }),
  setMuted: (muted) => set({ muted }),
}))
