import { beforeEach, describe, expect, it } from 'vitest'
import { titleFromFileName, validateAudioFile } from '../audio/fileValidation'
import { fovForAspect, minimumSeparation, orbitPosition, orbitRadiusFor } from '../scenes/orbitLayout'
import { nextQuality } from '../scenes/PerformanceGovernor'
import { isAudible, useStemsStore } from '../state/stemsStore'
import { useSettingsStore } from '../state/settingsStore'
import { initialPanels, useUiStore } from '../state/uiStore'
import { PRESETS } from '../scenes/presets'

describe('file validation', () => {
  const mb = 1024 * 1024
  it('accepts common audio formats', () => {
    for (const name of ['song.mp3', 'song.WAV', 'song.flac', 'song.ogg', 'song.m4a', 'song.opus', 'song.aiff']) {
      expect(validateAudioFile({ name, size: 5 * mb, type: '' })).toEqual({ ok: true })
    }
  })

  it('accepts an unknown extension when the browser says it is audio', () => {
    expect(validateAudioFile({ name: 'voice.amr', size: mb, type: 'audio/amr' })).toEqual({ ok: true })
  })

  it('rejects unsupported files with a helpful message', () => {
    const result = validateAudioFile({ name: 'notes.pdf', size: mb, type: 'application/pdf' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('.pdf files are not supported')
      expect(result.message).toContain('MP3')
    }
  })

  it('rejects empty and oversized files', () => {
    const empty = validateAudioFile({ name: 'a.mp3', size: 0, type: 'audio/mpeg' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.message).toContain('empty')
    const big = validateAudioFile({ name: 'a.wav', size: 300 * mb, type: 'audio/wav' })
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.message).toContain('maximum size is 200 MB')
  })

  it('makes readable titles', () => {
    expect(titleFromFileName('01_My_Song.mp3')).toBe('01 My Song')
    expect(titleFromFileName('.mp3')).toBe('.mp3')
    expect(titleFromFileName('___.wav')).toBe('Untitled track')
  })
})

describe('orbital layout', () => {
  it('keeps a single instrument at the centre', () => {
    expect(orbitRadiusFor(1)).toBe(0)
    expect(orbitPosition(0, 1, 1.2, 1)).toEqual([0, 0, 0])
  })

  it('never lets instruments collide, whatever the rotation or activity', () => {
    for (let count = 2; count <= 8; count++) {
      for (let r = 0; r < Math.PI * 2; r += 0.37) {
        for (const p of [0, 0.5, 1]) {
          const prominences = Array.from({ length: count }, (_, i) => (i % 2 ? p : 1 - p))
          expect(minimumSeparation(count, r, prominences)).toBeGreaterThan(4)
        }
      }
    }
  })

  it('moves an active instrument inward and upward', () => {
    const quiet = orbitPosition(2, 6, 0, 0)
    const loud = orbitPosition(2, 6, 0, 1)
    expect(Math.hypot(loud[0], loud[2])).toBeLessThan(Math.hypot(quiet[0], quiet[2]))
    expect(loud[1]).toBeGreaterThan(quiet[1])
  })

  it('widens the view for narrow windows so the horizontal view stays the same', () => {
    expect(fovForAspect(1.6)).toBe(50)
    expect(fovForAspect(2.2)).toBe(50)
    const horizontal = (fov: number, aspect: number) => Math.atan(Math.tan((fov * Math.PI) / 360) * aspect)
    expect(horizontal(fovForAspect(1.2), 1.2)).toBeCloseTo(horizontal(50, 1.6), 6)
    expect(fovForAspect(0.3)).toBe(80)
  })

  it('starts narrow windows with the side panels closed', () => {
    expect(initialPanels(1440)).toEqual({ left: true, right: true })
    expect(initialPanels(1000)).toEqual({ left: true, right: false })
    expect(initialPanels(720)).toEqual({ left: false, right: false })
  })

  it('hiding and showing all controls keeps every panel choice', () => {
    const ui = useUiStore.getState()
    ui.togglePanel('left')
    ui.setSpectrumDetailsOpen(false)
    const panels = () => {
      const s = useUiStore.getState()
      return [s.leftPanelOpen, s.rightPanelOpen, s.spectrumSettingsOpen, s.spectrumDetailsOpen]
    }
    const chosen = panels()
    ui.toggleControls()
    expect(useUiStore.getState().controlsHidden).toBe(true)
    expect(useUiStore.getState().announcement).toMatch(/^Controls hidden\. Press C/)
    expect(panels()).toEqual(chosen)
    ui.toggleControls()
    expect(useUiStore.getState()).toMatchObject({ controlsHidden: false, announcement: 'Controls shown.' })
    expect(panels()).toEqual(chosen)
  })
})

describe('adaptive quality', () => {
  it('steps down after sustained slow frames and up after sustained headroom', () => {
    expect(nextQuality('high', 'high', 4, 0)).toBe('medium')
    expect(nextQuality('medium', 'high', 4, 0)).toBe('low')
    expect(nextQuality('low', 'high', 9, 0)).toBe('low')
    expect(nextQuality('low', 'high', 0, 12)).toBe('medium')
    expect(nextQuality('medium', 'high', 2, 3)).toBe('medium')
  })

  it('never exceeds the complexity the user chose', () => {
    expect(nextQuality('high', 'medium', 0, 0)).toBe('medium')
    expect(nextQuality('medium', 'medium', 0, 50)).toBe('medium')
  })
})

describe('stem mixer state', () => {
  beforeEach(() => {
    useStemsStore.getState().setStems([
      { id: 'vocals', kind: 'vocals', label: 'Vocals' },
      { id: 'drums', kind: 'drums', label: 'Drums' },
      { id: 'bass', kind: 'bass', label: 'Bass' },
    ])
  })

  const audible = () => {
    const stems = useStemsStore.getState().stems
    return stems.filter((s) => isAudible(s, stems)).map((s) => s.id)
  }

  it('solo and mute change what is heard', () => {
    const st = useStemsStore.getState()
    st.toggleSolo('drums')
    expect(audible()).toEqual(['drums'])
    st.toggleMute('drums')
    expect(audible()).toEqual([])
    st.restoreMix()
    expect(audible()).toEqual(['vocals', 'drums', 'bass'])
  })

  it('visibility and selection never change what is heard', () => {
    const st = useStemsStore.getState()
    st.select('bass')
    st.toggleVisible('vocals')
    expect(audible()).toEqual(['vocals', 'drums', 'bass'])
    expect(useStemsStore.getState().selectedId).toBe('bass')
  })

  it('hiding the selected instrument clears the selection', () => {
    const st = useStemsStore.getState()
    st.select('bass')
    st.toggleVisible('bass')
    expect(useStemsStore.getState().selectedId).toBeNull()
  })
})

describe('visualisation presets', () => {
  it('switching presets updates settings without touching playback state', () => {
    const before = useStemsStore.getState().stems
    for (const id of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
      useSettingsStore.getState().applyPreset(id)
      expect(useSettingsStore.getState().preset).toBe(id)
    }
    expect(useStemsStore.getState().stems).toBe(before)
  })
})
