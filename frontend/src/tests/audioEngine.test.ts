import { describe, expect, it, vi } from 'vitest'
import { AudioEngine, START_LOOKAHEAD, mixGain } from '../audio/AudioEngine'
import { SpectrumSignal, spectrumGroup } from '../audio/analysis/spectrumSignal'
import { encodeOutputChunk, decodeOutputChunk } from '../audio/live/protocol'
import { AiRig, BRIDGE_DELAY_SECONDS, StudioRig } from '../audio/live/rigs'
import type { StudioAssignment } from '../audio/live/studio'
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
  inputs: number[] = []
  disconnected = false
  connect(node: FakeNode, output = 0, input = 0) {
    this.connections.push(node)
    this.outputs.push(output)
    this.inputs.push(input)
    return node
  }
  disconnect() {
    this.disconnected = true
    this.connections = []
    this.outputs = []
    this.inputs = []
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
  getFloatFrequencyData(out: Float32Array) {
    out.fill(-Infinity)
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
  mergers: FakeNode[] = []
  createChannelMerger(inputs: number) {
    const merger = new FakeNode() as FakeNode & { numberOfInputs: number }
    merger.numberOfInputs = inputs
    this.mergers.push(merger)
    return merger
  }
  createBuffer(channels: number, frames: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(frames))
    return {
      numberOfChannels: channels,
      length: frames,
      sampleRate,
      duration: frames / sampleRate,
      data,
      copyToChannel(src: Float32Array, ch: number) {
        data[ch].set(src)
      },
    }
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
    expect(engine.debugInfo().liveInput).toEqual({ mode: 'mix', channels: 2, tapChannels: 2, monitored: false })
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

describe('Spectrum sources for files', () => {
  it('keeps both sides of the latest waveform and excludes older peaks from its display scale', () => {
    const { engine } = setup()
    const source = engine.spectrumSources()[0]
    source.tap.left.getFloatTimeDomainData = (out) => {
      out.fill(0)
      out[0] = 1
      out[out.length - 1] = 0.25
    }
    source.tap.right!.getFloatTimeDomainData = (out) => {
      out.fill(0)
      out[out.length - 1] = -0.25
    }
    const signal = new SpectrumSignal(source, 48000)
    signal.update(0.02)
    expect(signal.samples).toBe(1536)
    expect(signal.amplitude).toBe(0.25)
    expect(signal.left.at(-1)).toBe(0.25)
    expect(signal.right?.at(-1)).toBe(-0.25)
  })

  it('offers all parts together first and feeds it from every stem before mute', async () => {
    const { ctx, engine } = setup()
    const sources = engine.spectrumSources()
    expect(sources.map((s) => s.id)).toEqual(['all', 'vocals', 'drums', 'bass'])
    await engine.play()
    const allInput = sources[0].tap.input as unknown as FakeNode
    for (const s of ctx.sources) expect(reachable(s).has(allInput)).toBe(true)
    // The sum is taken before the mute gains: muting a stem does not change what feeds it.
    engine.setMix({ vocals: { muted: true, solo: false } })
    expect(reachable(ctx.sources[0]).has(allInput)).toBe(true)
    expect(reachable(allInput).has(ctx.destination)).toBe(false)
  })

  it('has no separate sum for a single stem and releases the sum on unload', () => {
    const one = setup({ mix: 20 })
    expect(one.engine.spectrumSources().map((s) => s.id)).toEqual(['mix'])
    const { engine } = setup()
    const tapNodes = engine.spectrumSources()[0].tap.nodes as unknown as FakeNode[]
    engine.unload()
    expect(tapNodes.every((n) => n.disconnected)).toBe(true)
    expect(engine.spectrumSources()).toEqual([])
  })
})

describe('Live Studio rig', () => {
  const stream = {} as MediaStream
  const two: StudioAssignment[] = [
    { id: 'p1', label: 'Lead vocal', kind: 'vocals', left: 0, right: null },
    { id: 'p2', label: 'Acoustic guitar', kind: 'guitar', left: 1, right: null },
  ]

  function browserStudio(assignments = two) {
    const ctx = new FakeContext()
    ctx.state = 'running'
    const engine = new AudioEngine(() => ctx as unknown as AudioContext)
    const rig = new StudioRig(engine.context, { kind: 'browser', stream, channels: 2 }, assignments)
    engine.loadLiveRig(rig)
    return { ctx, engine, rig, source: ctx.streamSources[0].node }
  }

  it('shows each assigned channel as its own instrument and never reaches the speakers', () => {
    const { ctx, engine, source } = browserStudio()
    expect(engine.analysers.map((a) => [a.id, a.kind])).toEqual([
      ['p1', 'vocals'],
      ['p2', 'guitar'],
    ])
    expect(engine.stemDescriptors.map((d) => d.label)).toEqual(['Lead vocal', 'Acoustic guitar'])
    expect(reachable(source).has(ctx.destination)).toBe(false)
    // Mono channels give mono taps: the Soundstage must not invent a stereo position.
    expect(engine.analysers.map((a) => a.stage.channels)).toEqual([1, 1])
    expect(engine.spectrumSources().map((s) => s.id)).toEqual(['all', 'p1', 'p2'])
    expect(engine.debugInfo().liveInput).toMatchObject({ mode: 'studio', source: 'browser', channels: 2, parts: 2 })
    expect(engine.channelLevels()).toHaveLength(2)
  })

  it('remaps channels without reopening the input', () => {
    const { ctx, engine, rig, source } = browserStudio()
    const oldParts = engine.analysers.map((a) => a.analyser as unknown as FakeNode)
    rig.remap([{ id: 'p1', label: 'Keys', kind: 'piano', left: 1, right: 0 }])
    expect(ctx.streamSources).toHaveLength(1)
    expect(oldParts.every((n) => n.disconnected)).toBe(true)
    expect(engine.analysers.map((a) => [a.id, a.kind, a.stage.channels])).toEqual([['p1', 'piano', 2]])
    const splitters = source.connections.filter((n) => (n as FakeNode & { numberOfOutputs?: number }).numberOfOutputs === 2)
    // The first splitter belongs to the input's level tap; the last one is the studio channel splitter.
    const splitter = splitters[splitters.length - 1]
    const merger = ctx.mergers[0]
    const toMerger = splitter.connections.flatMap((n, i) => (n === merger ? [[splitter.outputs[i], splitter.inputs[i]]] : []))
    // Input 2 is the left side of the pair, input 1 the right side.
    expect(toMerger).toEqual([
      [1, 0],
      [0, 1],
    ])
    // The channel meters stay connected after a remap.
    expect(engine.channelLevels()).toHaveLength(2)
    expect(splitter.connections.filter((n) => n instanceof FakeAnalyser)).toHaveLength(2)
  })

  it('plays bridge blocks back to back on the audio clock and catches up after a stall', () => {
    const ctx = new FakeContext()
    ctx.state = 'running'
    const engine = new AudioEngine(() => ctx as unknown as AudioContext)
    const names = ['Vocal', 'Kick', 'Bass', 'Gtr', 'Keys L', 'Keys R', 'Str', 'Room']
    const assignments = names.map((label, i) => ({ id: `p${i + 1}`, label, kind: 'other' as const, left: i, right: null }))
    const rig = new StudioRig(engine.context, { kind: 'bridge', channels: 8, sampleRate: 48000 }, assignments)
    engine.loadLiveRig(rig)
    const block = Array.from({ length: 8 }, (_, c) => new Float32Array(960).fill(c / 10))
    for (let i = 0; i < 3; i++) rig.pushBlock(block, 48000)
    expect(ctx.starts.map((s) => s.when)).toEqual([0, 1, 2].map((i) => 10 + BRIDGE_DELAY_SECONDS + i * 0.02))
    expect(ctx.starts.every((s) => s.offset === 0)).toBe(true)
    const bus = ctx.sources[0].connections[0]
    expect(ctx.sources.every((s) => s.connections[0] === bus)).toBe(true)
    expect(reachable(bus).has(ctx.destination)).toBe(false)
    // A 0.5 s stall: the next block would start in the past, so it is cut and the buffer grows.
    ctx.currentTime += 0.5
    rig.pushBlock(block, 48000)
    expect(rig.scheduler?.lateBlocks).toBe(1)
    expect(rig.scheduler?.delay).toBeGreaterThan(BRIDGE_DELAY_SECONDS)
    rig.pushBlock(block, 48000)
    const last = ctx.starts[ctx.starts.length - 1]
    expect(last.offset).toBe(0)
    expect(last.when).toBeGreaterThan(ctx.currentTime)
    engine.unload()
    expect(ctx.sources.every((s) => s.stopped && s.disconnected)).toBe(true)
  })
})

describe('Live AI rig', () => {
  class FakeWorklet extends FakeNode {
    static last: FakeWorklet | null = null
    port = { onmessage: null as ((e: { data: unknown }) => void) | null, posted: [] as unknown[], postMessage(m: unknown) { this.posted.push(m) } }
    constructor(
      readonly ctx: unknown,
      readonly name: string,
      readonly options: Record<string, unknown>,
    ) {
      super()
      FakeWorklet.last = this
    }
  }

  function setupAi() {
    vi.stubGlobal('AudioWorkletNode', FakeWorklet)
    const ctx = new FakeContext()
    ctx.state = 'running'
    const engine = new AudioEngine(() => ctx as unknown as AudioContext)
    const sources = ['drums', 'bass', 'other', 'vocals'].map((id) => ({ id, desc: { id, kind: id as 'drums', label: id } }))
    const rig = new AiRig(engine.context, {} as MediaStream, 2, sources, 8)
    engine.loadLiveRig(rig)
    const worklet = FakeWorklet.last as FakeWorklet
    vi.unstubAllGlobals()
    return { ctx, engine, rig, worklet, source: ctx.streamSources[0].node }
  }

  function capture(worklet: FakeWorklet, start: number) {
    worklet.port.onmessage?.({ data: { start, left: new Float32Array(4096), right: new Float32Array(4096), skipped: 0 } })
  }

  it('keeps the incoming signal off the delayed 3D layers, including after a source change', () => {
    const { engine } = setupAi()
    const signals = engine.spectrumSources().map((source) => new SpectrumSignal(source, 44100))
    const group = spectrumGroup(signals, 'previous-device')
    expect(group.mix.source.id).toBe('all')
    expect(group.selected).toBe(group.mix)
    expect(group.parts.map((s) => s.source.id)).toEqual(['drums', 'bass', 'other', 'vocals'])
    expect(spectrumGroup(signals, 'vocals').mix).toBe(group.mix)
    const current = spectrumGroup(signals, 'input-now')
    expect(current.mix.source.id).toBe('input-now')
    expect(current.parts).toEqual([current.mix])
    engine.unload()
  })

  it('sends input blocks on a timeline that starts at zero, and only after streaming starts', () => {
    const { ctx, rig, worklet, source } = setupAi()
    expect(worklet.name).toBe('mu3d-capture')
    expect(worklet.options).toMatchObject({ channelCount: 2, channelCountMode: 'explicit' })
    expect(reachable(source).has(ctx.destination)).toBe(false)
    const sent: number[] = []
    capture(worklet, 441000)
    expect(rig.capturedBlocks).toBe(0)
    rig.stream((start) => sent.push(start))
    capture(worklet, 441000 + 4096)
    capture(worklet, 441000 + 8192)
    expect(sent).toEqual([0, 4096])
    expect(worklet.port.posted).toEqual(['ack', 'ack', 'ack'])
  })

  it('starts every separated part and the delayed input on the same sample', () => {
    const { ctx, engine, rig, worklet } = setupAi()
    rig.stream(() => undefined)
    capture(worklet, 441000) // context time 10 s
    const groups = Array.from({ length: 5 }, (_, g) => [new Float32Array(44100).fill(g), new Float32Array(44100).fill(g)] as [Float32Array, Float32Array])
    rig.pushChunk(decodeOutputChunk(encodeOutputChunk(1, 0, 0, groups)), 44100)
    rig.pushChunk(decodeOutputChunk(encodeOutputChunk(2, 1, 0, groups)), 44100)
    expect(ctx.starts).toHaveLength(10)
    expect(new Set(ctx.starts.slice(0, 5).map((s) => s.when))).toEqual(new Set([10 + 8]))
    expect(new Set(ctx.starts.slice(5).map((s) => s.when))).toEqual(new Set([10 + 8 + 1]))
    // Group 0 (the input itself) feeds the delayed whole-input tap; groups 1-4 feed the parts.
    const parts = engine.analysers
    expect(parts.map((p) => p.id)).toEqual(['drums', 'bass', 'other', 'vocals'])
    parts.forEach((p, i) => expect(reachable(ctx.sources[i + 1]).has(p.analyser as unknown as FakeNode)).toBe(true))
    expect(engine.spectrumSources().map((s) => s.id)).toEqual(['input-now', 'all', 'drums', 'bass', 'other', 'vocals'])
  })

  it('cuts a late chunk, waits longer from then on, and cleans up', () => {
    const { ctx, engine, rig, worklet } = setupAi()
    rig.stream(() => undefined)
    capture(worklet, 441000)
    ctx.currentTime = 10 + 8.5
    const groups = Array.from({ length: 5 }, () => [new Float32Array(44100), new Float32Array(44100)] as [Float32Array, Float32Array])
    rig.pushChunk(decodeOutputChunk(encodeOutputChunk(1, 0, 0, groups)), 44100)
    expect(ctx.starts[0].offset).toBeCloseTo(0.525, 3)
    expect(rig.delaySeconds).toBeGreaterThan(9)
    expect(engine.debugInfo().liveInput).toMatchObject({ mode: 'ai', lateChunks: 1 })
    engine.unload()
    expect(worklet.port.posted).toContain('stop')
    expect(worklet.disconnected).toBe(true)
    expect(ctx.sources.every((s) => s.stopped)).toBe(true)
  })
})
