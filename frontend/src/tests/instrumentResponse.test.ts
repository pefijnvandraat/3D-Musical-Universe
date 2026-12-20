import { beforeAll, describe, expect, it } from 'vitest'
import { DEMO_KINDS, generateDemoSong, type DemoSong } from '../audio/demo/demoSong'
import type { StemKind } from '../audio/types'
import { analyseOffline, type FrameSnapshot } from './offlineAnalysis'

let song: DemoSong
const analysed = new Map<StemKind, FrameSnapshot[]>()

beforeAll(() => {
  song = generateDemoSong()
  for (const stem of song.stems) {
    analysed.set(stem.kind, analyseOffline(stem.samples, song.sampleRate, { fps: 60, pitch: stem.kind !== 'drums' }))
  }
})

function meanLevel(kind: StemKind, start: number, end: number): number {
  const frames = (analysed.get(kind) ?? []).filter((f) => f.time >= start && f.time < end)
  return frames.reduce((s, f) => s + f.level, 0) / Math.max(1, frames.length)
}

describe('deterministic demo song', () => {
  it('is reproducible for the same seed', () => {
    const a = generateDemoSong({ duration: 4 })
    const b = generateDemoSong({ duration: 4 })
    for (let i = 0; i < a.stems.length; i++) {
      expect(a.stems[i].samples).toEqual(b.stems[i].samples)
    }
  })

  it('contains all six instrument stems of equal length', () => {
    expect(song.stems.map((s) => s.kind)).toEqual(DEMO_KINDS)
    const lengths = new Set(song.stems.map((s) => s.samples.length))
    expect(lengths.size).toBe(1)
    expect(song.duration).toBe(32)
  })
})

describe('instrument-specific responses (each stem analysed independently)', () => {
  it('only instruments active in a section show activity there', () => {
    for (const section of song.sections) {
      // Skip the first and last 0.4 s of a section to allow for attack/release smoothing.
      const start = section.start + 0.4
      const end = section.end - 0.4
      for (const kind of DEMO_KINDS) {
        const level = meanLevel(kind, start, end)
        if (section.active.includes(kind)) {
          expect(level, `${kind} should be active in ${section.name}`).toBeGreaterThan(0.25)
        } else {
          expect(level, `${kind} should be silent in ${section.name}`).toBeLessThan(0.02)
        }
      }
    }
  })

  it('detects drum hits on the drum stem close to the actual hit times', () => {
    const frames = analysed.get('drums') ?? []
    const onsetTimes = frames.filter((f) => f.onset).map((f) => f.time)
    const strongHits = song.drumHits.filter((h) => h.type !== 'hat')
    let matched = 0
    for (const hit of strongHits) {
      if (onsetTimes.some((t) => t >= hit.time - 0.01 && t <= hit.time + 0.06)) matched++
    }
    expect(matched / strongHits.length).toBeGreaterThan(0.9)
    // No onsets during the drum-free intro and breakdown.
    const intro = song.sections[0]
    const breakdown = song.sections.find((s) => s.name === 'Breakdown')
    expect(onsetTimes.filter((t) => t > intro.start + 0.1 && t < intro.end - 0.1)).toHaveLength(0)
    expect(onsetTimes.filter((t) => breakdown && t > breakdown.start + 0.3 && t < breakdown.end - 0.1)).toHaveLength(0)
  })

  it('bass energy dominates the low band while vocals dominate the mid band', () => {
    const bass = (analysed.get('bass') ?? []).filter((f) => f.time > 13 && f.time < 19)
    const vocals = (analysed.get('vocals') ?? []).filter((f) => f.time > 13 && f.time < 19 && f.level > 0.3)
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    expect(avg(bass.map((f) => f.low))).toBeGreaterThan(avg(bass.map((f) => f.high)))
    expect(avg(vocals.map((f) => f.mid))).toBeGreaterThan(avg(vocals.map((f) => f.low)))
  })

  it('tracks the vocal melody pitch within a semitone when the estimate is reliable', () => {
    const frames = analysed.get('vocals') ?? []
    const vocalNotes = song.notes.vocals ?? []
    let checked = 0
    let correct = 0
    for (const note of vocalNotes) {
      const mid = (note.start + note.end) / 2
      const frame = frames.find((f) => Math.abs(f.time - mid) < 1 / 60)
      if (!frame || frame.pitchHz === null) continue
      checked++
      if (Math.abs(12 * Math.log2(frame.pitchHz / note.hz)) < 1) correct++
    }
    expect(checked).toBeGreaterThan(vocalNotes.length * 0.8)
    expect(correct / checked).toBeGreaterThan(0.9)
  })

  it('tracks bass notes within a semitone', () => {
    const frames = analysed.get('bass') ?? []
    const bassNotes = (song.notes.bass ?? []).filter((n) => n.end - n.start > 0.2)
    let checked = 0
    let correct = 0
    for (const note of bassNotes) {
      const frame = frames.find((f) => Math.abs(f.time - (note.start + 0.17)) < 1 / 60)
      if (!frame || frame.pitchHz === null) continue
      checked++
      if (Math.abs(12 * Math.log2(frame.pitchHz / note.hz)) < 1) correct++
    }
    expect(checked).toBeGreaterThan(bassNotes.length * 0.5)
    expect(correct / checked).toBeGreaterThan(0.85)
  })
})
