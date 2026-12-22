import { describe, expect, it } from 'vitest'
import { AudioEngine, START_LOOKAHEAD, mixGain } from '../audio/AudioEngine'
import type { LoadedStem } from '../audio/types'

/**
 * Minimal fake of the Web Audio graph. It records every start() call so the
 * tests can prove that all stems share one start time and one offset.
 */
class FakeParam {
  value = 1
  setTargetAtTime(v: number) {
    this.value = v
  }
}

class FakeNode {
  connections: FakeNode[] = []
  outputs: number[] = []
  disconnected = false
  connect(node: FakeNode, output = 0) {
    this.connections.push(node)
    this.outputs.push(output)
    return node
  }
  disconnect() {
    this.disconnected = true
    this.connections = []
    this.outputs = []
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam()
  channelCount = 2
  channelCountMode = 'max'
  channelInterpretation = 'speakers'
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048
  smoothingTimeConstant = 0.8
  minDecibels = -100
  maxDecibels = -30
  /** Constant sample value returned as time-domain data. */
  level = 0
  getFloatTimeDomainData(out: Float32Array) {
    out.fill(this.level)
  }
}

class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number } | null = null
  stopped = false
  constructor(private readonly ctx: FakeContext) {
    super()
  }
  start(when: number, offset: number) {
    this.started = { when, offset }
    this.ctx.starts.push({ source: this, when, offset })
  }
  stop() {
    this.stopped = true
  }
}

class FakeContext {
  currentTime = 10
  state: 'running' | 'suspended' | 'closed' = 'suspended'
  sampleRate = 44100
  destination = new FakeNode()
  starts: { source: FakeSource; when: number; offset: number }[] = []
  sources: FakeSource[] = []
  createGain() {
    return new FakeGain()
  }
  createAnalyser() {
    return new FakeAnalyser()
  }
  createChannelSplitter(outputs: number) {
    const splitter = new FakeNode() as FakeNode & { numberOfOutputs: number }
    splitter.numberOfOutputs = outputs
    return splitter
  }
  createBufferSource() {
    const s = new FakeSource(this)
    this.sources.push(s)
    return s
  }
  streamSources: { stream: unknown; node: FakeNode }[] = []
  createMediaStreamSource(stream: unknown) {
    const node = new FakeNode()
    this.streamSources.push({ stream, node })
    return node
  }
  async resume() {
    this.state = 'running'
  }
  async close() {
    this.state = 'closed'
  }
}

function setup(durations: Record<string, number> = { vocals: 30, drums: 30, bass: 30 }) {
  const ctx = new FakeContext()
  const engine = new AudioEngine(() => ctx as unknown as AudioContext)
  const stems: LoadedStem[] = Object.entries(durations).map(([id, duration]) => ({
    id,
    kind: id as LoadedStem['kind'],
    label: id,
    buffer: { duration } as AudioBuffer,
  }))
  engine.load(stems)
  return { ctx, engine }
}

describe('AudioEngine synchronisation', () => {
  it('starts every stem at the same audio-clock time and offset', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    expect(ctx.starts).toHaveLength(3)
    const whens = new Set(ctx.starts.map((s) => s.when))
    const offsets = new Set(ctx.starts.map((s) => s.offset))
    expect(whens.size).toBe(1)
    expect(offsets).toEqual(new Set([0]))
    expect(ctx.starts[0].when).toBeCloseTo(10 + START_LOOKAHEAD, 9)
  })

  it('derives the playback position from the audio clock', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    ctx.currentTime = 10 + START_LOOKAHEAD + 4.25
    expect(engine.getCurrentTime()).toBeCloseTo(4.25, 9)
  })

  it('restarts all stems together at the new position after a seek', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    ctx.currentTime = 15
    const before = [...ctx.sources]
    engine.seek(12.5)
    expect(before.every((s) => s.stopped && s.disconnected)).toBe(true)
    const afterSeek = ctx.starts.slice(3)
    expect(afterSeek).toHaveLength(3)
    expect(new Set(afterSeek.map((s) => s.when)).size).toBe(1)
    expect(afterSeek.every((s) => s.offset === 12.5)).toBe(true)
    ctx.currentTime = afterSeek[0].when + 1
    expect(engine.getCurrentTime()).toBeCloseTo(13.5, 9)
    expect(engine.debugInfo().lastStart.every((s) => s.offset === 12.5 && s.when === afterSeek[0].when)).toBe(true)
  })

  it('resumes from the paused position with all stems aligned', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    ctx.currentTime = 10 + START_LOOKAHEAD + 7
    engine.pause()
    expect(engine.getState()).toBe('paused')
    expect(engine.getCurrentTime()).toBeCloseTo(7, 9)
    ctx.currentTime = 40
    expect(engine.getCurrentTime()).toBeCloseTo(7, 9)
    await engine.play()
    const resumed = ctx.starts.slice(3)
    expect(resumed.every((s) => Math.abs(s.offset - 7) < 1e-9 && s.when === resumed[0].when)).toBe(true)
  })

  it('seeking while paused only moves the position', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    engine.pause()
    engine.seek(20)
    expect(ctx.starts).toHaveLength(3)
    expect(engine.getCurrentTime()).toBe(20)
    engine.seek(999)
    expect(engine.getCurrentTime()).toBe(30)
    engine.seek(-3)
    expect(engine.getCurrentTime()).toBe(0)
  })

  it('restart plays from zero', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    ctx.currentTime = 20
    await engine.restart()
    const last = ctx.starts.slice(-3)
    expect(last.every((s) => s.offset === 0)).toBe(true)
    expect(engine.getState()).toBe('playing')
  })

  it('reports the end of the track once and rewinds on the next play', async () => {
    const { ctx, engine } = setup({ vocals: 30, drums: 28 })
    await engine.play()
    const longest = ctx.sources.find((s) => s.buffer?.duration === 30)!
    longest.onended?.()
    expect(engine.getState()).toBe('ended')
    expect(engine.getCurrentTime()).toBe(30)
    await engine.play()
    expect(ctx.starts.slice(-2).every((s) => s.offset === 0)).toBe(true)
  })

  it('ignores the end event of a source that was replaced by a seek', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    const stale = ctx.sources[0]
    const handler = stale.onended
    engine.seek(5)
    handler?.()
    expect(engine.getState()).toBe('playing')
  })
})

describe('AudioEngine mute and solo', () => {
  it('mute silences only that stem', () => {
    const { engine } = setup()
    engine.setMix({ drums: { muted: true, solo: false } })
    expect(engine.debugInfo().gainTargets).toEqual({ vocals: 1, drums: 0, bass: 1 })
  })

  it('solo keeps only the soloed stems audible', () => {
    const { engine } = setup()
    engine.setMix({ vocals: { muted: false, solo: true }, bass: { muted: false, solo: true } })
    expect(engine.debugInfo().gainTargets).toEqual({ vocals: 1, drums: 0, bass: 1 })
  })

  it('mute wins over solo, and clearing both restores the full mix', () => {
    const { engine } = setup()
    engine.setMix({ vocals: { muted: true, solo: true } })
    expect(engine.debugInfo().gainTargets).toEqual({ vocals: 0, drums: 0, bass: 0 })
    engine.setMix({ vocals: { muted: false, solo: false } })
    expect(engine.debugInfo().gainTargets).toEqual({ vocals: 1, drums: 1, bass: 1 })
  })

  it('mixGain covers every combination', () => {
    expect(mixGain(undefined, true)).toBe(1)
    expect(mixGain({ muted: false, solo: false }, false)).toBe(1)
    expect(mixGain({ muted: false, solo: false }, true)).toBe(0)
    expect(mixGain({ muted: false, solo: true }, true)).toBe(1)
    expect(mixGain({ muted: true, solo: true }, true)).toBe(0)
  })

  it('analysers are tapped before the mute gain so muted stems can still be visualised', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    const source = ctx.sources[0]
    const analyser = engine.analysers[0].analyser as unknown as FakeAnalyser
    expect(source.connections).toContain(analyser)
    expect(analyser.connections).toHaveLength(0)
  })

  it('stereo stems feed left, right and side (L - R) / 2 analysers for the Soundstage, before the mute gain', async () => {
    const ctx = new FakeContext()
    const engine = new AudioEngine(() => ctx as unknown as AudioContext)
    engine.load([
      { id: 'piano', kind: 'piano', label: 'Piano', buffer: { duration: 8, numberOfChannels: 2 } as AudioBuffer },
      { id: 'bass', kind: 'bass', label: 'Bass', buffer: { duration: 8, numberOfChannels: 1 } as AudioBuffer },
    ])
    engine.setMix({ piano: { muted: true, solo: false } })
    await engine.play()
    const [piano, bass] = engine.analysers.map((a) => a.stage!)
    expect(piano.channels).toBe(2)
    const splitter = piano.input as unknown as FakeNode
    expect(ctx.sources[0].connections).toContain(splitter)
    const route = (node: unknown) => splitter.outputs[splitter.connections.indexOf(node as FakeNode)]
    expect(route(piano.left)).toBe(0)
    expect(route(piano.right)).toBe(1)
    const gains = splitter.connections.filter((n): n is FakeGain => n instanceof FakeGain)
    expect(gains.map((g) => [route(g), g.gain.value])).toEqual([
      [0, 0.5],
      [1, -0.5],
    ])
    expect(gains.every((g) => g.connections[0] === (piano.side as unknown as FakeNode))).toBe(true)
    // Mono files get one analyser and no side signal.
    expect(bass.channels).toBe(1)
    expect(bass.right).toBeNull()
    expect(bass.side).toBeNull()
    expect(ctx.sources[1].connections).toContain(bass.left as unknown as FakeNode)
    // Releasing the song disconnects the whole tap.
    engine.unload()
    expect(piano.nodes.every((n) => (n as unknown as FakeNode).disconnected)).toBe(true)
  })
})

describe('AudioEngine resource handling', () => {
  it('releases every node of the previous song when a new one is loaded', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    const oldSources = [...ctx.sources]
    const oldAnalysers = engine.analysers.map((a) => a.analyser as unknown as FakeAnalyser)
    engine.load([{ id: 'mix', kind: 'mix', label: 'Mix', buffer: { duration: 12 } as AudioBuffer }])
    expect(oldSources.every((s) => s.stopped && s.disconnected && s.onended === null)).toBe(true)
    expect(oldAnalysers.every((a) => a.disconnected)).toBe(true)
    expect(engine.analysers).toHaveLength(1)
    expect(engine.duration).toBe(12)
    expect(engine.getState()).toBe('ready')
    expect(engine.getCurrentTime()).toBe(0)
  })

  it('repeated loads do not accumulate stems or sources', async () => {
    const { ctx, engine } = setup()
    for (let i = 0; i < 20; i++) {
      engine.load([
        { id: 'a', kind: 'vocals', label: 'A', buffer: { duration: 5 } as AudioBuffer },
        { id: 'b', kind: 'drums', label: 'B', buffer: { duration: 5 } as AudioBuffer },
      ])
      await engine.play()
    }
    const info = engine.debugInfo()
    expect(info.stemCount).toBe(2)
    expect(info.activeSources).toBe(2)
    const live = ctx.sources.filter((s) => !s.stopped)
    expect(live).toHaveLength(2)
  })

  it('dispose closes the audio context', async () => {
    const { ctx, engine } = setup()
    await engine.play()
    await engine.dispose()
    expect(ctx.state).toBe('closed')
    expect(engine.getState()).toBe('empty')
  })
})

/** Every node reachable from `start` through its connections. */
function reachable(start: FakeNode): Set<FakeNode> {
  const seen = new Set<FakeNode>()
  const queue = [start]
  while (queue.length > 0) {
    const node = queue.pop() as FakeNode
    if (seen.has(node)) continue
    seen.add(node)
    queue.push(...node.connections)
  }
  return seen
}

describe('AudioEngine live input', () => {
  const LIVE = { id: 'live', kind: 'mix', label: 'Live input' } as const
  const stream = {} as MediaStream

  function setupLive(channels: number | null) {
    const ctx = new FakeContext()
    ctx.state = 'running'
    const engine = new AudioEngine(() => ctx as unknown as AudioContext)
    engine.loadLive(stream, channels, LIVE)
    const source = ctx.streamSources[0].node
    return { ctx, engine, source }
  }

  it('analyses the input without ever sending it to the speakers', () => {
    const { ctx, engine, source } = setupLive(2)
    expect(ctx.streamSources[0].stream).toBe(stream)
    const nodes = reachable(source)
    expect(nodes.has(ctx.destination)).toBe(false)
    const analysers = engine.analysers
    expect(analysers).toHaveLength(1)
    expect(analysers[0]).toMatchObject({ id: 'live', kind: 'mix' })
    expect(nodes.has(analysers[0].analyser as unknown as FakeNode)).toBe(true)
    expect(nodes.has(analysers[0].stage?.right as unknown as FakeNode)).toBe(true)
    expect(engine.debugInfo().liveInput).toEqual({ channels: 2, tapChannels: 2, monitored: false })
  })

  it('treats a mono input as mono and up-mixes an input of unknown width so it shows centred', () => {
    const mono = setupLive(1)
    expect(mono.engine.analysers[0].stage?.channels).toBe(1)
    const unknown = setupLive(null)
    const tap = unknown.engine.analysers[0].stage
    expect(tap?.channels).toBe(2)
    const upmix = unknown.source.connections.find((n) => n instanceof FakeGain) as FakeGain
    expect(upmix).toBeDefined()
    expect(upmix.channelCount).toBe(2)
    expect(upmix.channelCountMode).toBe('explicit')
    expect(upmix.channelInterpretation).toBe('speakers')
    expect(upmix.connections).toContain(tap?.input as unknown as FakeNode)
  })

  it('counts elapsed time from the start and ignores play, seek and restart', async () => {
    const { ctx, engine } = setupLive(2)
    expect(engine.getState()).toBe('live')
    ctx.currentTime = 10 + 42.5
    expect(engine.getCurrentTime()).toBeCloseTo(42.5, 9)
    await engine.play()
    engine.seek(3)
    await engine.restart()
    await engine.togglePlay()
    expect(engine.getState()).toBe('live')
    expect(ctx.sources).toHaveLength(0)
    expect(engine.getCurrentTime()).toBeCloseTo(42.5, 9)
  })

  it('reports left and right levels in dBFS', () => {
    const { engine } = setupLive(2)
    const tap = engine.analysers[0].stage
    ;(tap?.left as unknown as FakeAnalyser).level = 0.5
    ;(tap?.right as unknown as FakeAnalyser).level = 0.25
    const levels = engine.liveLevels()
    expect(levels?.leftDb).toBeCloseTo(-6.02, 1)
    expect(levels?.rightDb).toBeCloseTo(-12.04, 1)
    expect(levels?.peakDb).toBeCloseTo(-6.02, 1)
    const mono = setupLive(1).engine
    expect(mono.liveLevels()?.rightDb).toBeNull()
  })

  it('releases every live node on unload and when a file replaces it', () => {
    const { ctx, engine, source } = setupLive(null)
    const nodes = [...reachable(source)]
    engine.load([{ id: 'mix', kind: 'mix', label: 'Mix', buffer: { duration: 5 } as AudioBuffer }])
    expect(nodes.every((n) => n.disconnected)).toBe(true)
    expect(engine.isLive).toBe(false)
    expect(engine.liveLevels()).toBeNull()
    expect(engine.debugInfo().liveInput).toBeNull()
    expect(engine.getState()).toBe('ready')

    engine.loadLive(stream, 2, LIVE)
    const second = ctx.streamSources[1].node
    const secondNodes = [...reachable(second)]
    engine.unload()
    expect(secondNodes.every((n) => n.disconnected)).toBe(true)
    expect(engine.getState()).toBe('empty')
    expect(engine.analysers).toHaveLength(0)
  })
})
