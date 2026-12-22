import { describe, expect, it } from 'vitest'
import {
  decodeBridgeBlock,
  decodeOutputChunk,
  encodeBridgeBlock,
  encodeInputBlock,
  encodeOutputChunk,
} from '../audio/live/protocol'
import { PlayoutScheduler } from '../audio/live/scheduler'
import { localServiceProblem } from '../audio/live/services'
import { defaultAssignments, kindFromName, mappingProblem, nextAssignmentId, resizeMapping } from '../audio/live/studio'

describe('live binary formats', () => {
  it('allows the live service only on loopback, not another computer or a lookalike name', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) expect(localServiceProblem(host)).toBeNull()
    for (const host of ['localhost.example', '192.168.1.1', 'example.com']) expect(localServiceProblem(host)).toContain('127.0.0.1')
  })

  it('writes the input block header the service expects', () => {
    const left = Float32Array.from([0.5, -0.25])
    const right = Float32Array.from([0.125, 1])
    const buf = encodeInputBlock(44100, left, right)
    const view = new DataView(buf)
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe('MU3A')
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getFloat64(8, true)).toBe(44100)
    expect(Array.from(new Float32Array(buf, 16))).toEqual([0.5, 0.125, -0.25, 1])
  })

  it('reads separated chunks and bridge blocks, and rejects damaged data', () => {
    const groups = [0, 1, 2].map((g) => [Float32Array.from([g, g + 0.5]), Float32Array.from([-g, -g - 0.5])] as [Float32Array, Float32Array])
    const chunk = decodeOutputChunk(encodeOutputChunk(9, 12.5, 4, groups))
    expect(chunk).toMatchObject({ seq: 9, startSeconds: 12.5, skippedSeconds: 4, frames: 2 })
    expect(chunk.groups.map(([l, r]) => [Array.from(l), Array.from(r)])).toEqual(groups.map(([l, r]) => [Array.from(l), Array.from(r)]))
    expect(() => decodeOutputChunk(encodeOutputChunk(1, 0, 0, groups).slice(0, 40))).toThrow()

    const channels = [0, 1, 2].map((c) => Float32Array.from([c, c + 10, c + 20]))
    const block = decodeBridgeBlock(encodeBridgeBlock(5, channels))
    expect(block.seq).toBe(5)
    expect(block.channels.map((c) => Array.from(c))).toEqual(channels.map((c) => Array.from(c)))
    const bad = encodeBridgeBlock(1, channels)
    new Uint8Array(bad)[0] = 0
    expect(() => decodeBridgeBlock(bad)).toThrow()
  })
})

describe('playout scheduler', () => {
  it('places blocks back to back, cuts late ones and raises the delay', () => {
    const s = new PlayoutScheduler(0.5, 2, 0.1, 0.02)
    expect(s.place(100, 0, 1, 100)).toEqual({ when: 100.5, offset: 0, duration: 1 })
    expect(s.place(100, 1, 1, 100.4)).toEqual({ when: 101.5, offset: 0, duration: 1 })
    // Arrives when it should already be playing for 0.3 s (plus the 0.02 s lead).
    const late = s.place(100, 2, 1, 102.8)
    expect(late?.offset).toBeCloseTo(0.32, 9)
    expect(late?.when).toBeCloseTo(102.82, 9)
    expect(s.delay).toBeCloseTo(0.5 + 0.32 + 0.1, 9)
    expect(s.place(100, 3, 1, 103.1)?.offset).toBe(0)
    // Entirely in the past: dropped; the delay never exceeds its maximum.
    expect(s.place(100, 4, 1, 110)).toBeNull()
    expect(s.delay).toBe(2)
    expect([s.lateBlocks, s.droppedBlocks, s.placed]).toEqual([2, 1, 4])
  })
})

describe('studio channel mapping', () => {
  it('maps all 32 channels, keeping labels, pairs and manual removals when the width changes', () => {
    const pair = { ...defaultAssignments(2)[0], label: 'Keys', right: 1 }
    const wide = resizeMapping([pair], 2, 32)
    expect(wide).toHaveLength(31)
    expect(wide.at(-1)?.left).toBe(31)
    expect(mappingProblem(wide, 32)).toBeNull()
    expect(defaultAssignments(32)).toHaveLength(32)
    expect(resizeMapping([pair, wide[2]], 32, 4)).toEqual([pair, wide[2]])
    expect(resizeMapping([pair], 32, 1)).toEqual(defaultAssignments(1))
  })

  it('starts with one part per channel and does not guess instruments from the sound', () => {
    expect(defaultAssignments(2)).toEqual([
      { id: 'p1', label: 'Input 1', kind: 'other', left: 0, right: null },
      { id: 'p2', label: 'Input 2', kind: 'other', left: 1, right: null },
    ])
  })

  it('uses channel names the device gives and pairs left/right channels', () => {
    const names = ['Vocal mic', 'Drums', 'Bass DI', 'Guitar', 'Keys left', 'Keys right', 'Strings', 'Room mic']
    const list = defaultAssignments(8, names)
    expect(list.map((a) => [a.label, a.kind, a.left, a.right])).toEqual([
      ['Vocal mic', 'vocals', 0, null],
      ['Drums', 'drums', 1, null],
      ['Bass DI', 'bass', 2, null],
      ['Guitar', 'guitar', 3, null],
      ['Keys', 'piano', 4, 5],
      ['Strings', 'strings', 6, null],
      ['Room mic', 'other', 7, null],
    ])
    expect(kindFromName('Overheads')).toBe('drums')
    expect(nextAssignmentId(list)).toBe('p8')
  })

  it('explains mappings that cannot work', () => {
    const ok = defaultAssignments(2)
    expect(mappingProblem(ok, 2)).toBeNull()
    expect(mappingProblem([], 2)).toMatch(/at least one/)
    expect(mappingProblem([{ ...ok[0], left: 4 }], 2)).toMatch(/does not have/)
    expect(mappingProblem([{ ...ok[0], right: 0 }], 2)).toMatch(/same input twice/)
    expect(mappingProblem([{ ...ok[0], label: '  ' }], 2)).toMatch(/needs a name/)
  })
})
