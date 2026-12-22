import { Canvas, useFrame } from '@react-three/fiber'
import { Suspense } from 'react'
import { analysisEngine, audioEngine } from '../app/controller'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { CameraRig, DEFAULT_CAMERA_POSITION } from './CameraRig'
import { CentralCore } from './CentralCore'
import { Effects } from './Effects'
import { Environment } from './Environment'
import { InstrumentLayer } from './InstrumentLayer'
import { PerformanceGovernor, dprFor } from './PerformanceGovernor'
import { SoundstageScene } from './soundstage/SoundstageScene'

/** Runs every stem's analysis once per frame, before any visual reads it. */
function AnalysisDriver() {
  useFrame((_, dt) => {
    const settings = useSettingsStore.getState()
    analysisEngine.stageActive = useUiStore.getState().viewMode === 'soundstage'
    const engineState = audioEngine.getState()
    analysisEngine.stagePlaying = engineState === 'playing' || engineState === 'live'
    analysisEngine.stageResponse = settings.stageResponse
    analysisEngine.update(dt, settings.sensitivity)
  }, -2)
  return null
}

function NoWebGL() {
  return (
    <div className="flex h-full items-center justify-center p-8 text-center text-white/80">
      <p>
        Your browser could not start 3D graphics (WebGL). Please use a recent version of Chrome, Edge or Firefox with
        hardware acceleration enabled.
      </p>
    </div>
  )
}

export function UniverseCanvas() {
  // The pixel ratio follows the adaptive quality level; it is the main lever for slow GPUs.
  const quality = useUiStore((s) => s.quality)
  const viewMode = useUiStore((s) => s.viewMode)
  return (
    <Canvas
      flat
      dpr={dprFor(quality)}
      camera={{ position: DEFAULT_CAMERA_POSITION, fov: 50, near: 0.1, far: 1200 }}
      gl={{ antialias: false, powerPreference: 'high-performance', alpha: false, stencil: false }}
      onPointerMissed={() => useStemsStore.getState().select(null)}
      fallback={<NoWebGL />}
      data-testid="universe-canvas"
    >
      <color attach="background" args={['#05030f']} />
      <AnalysisDriver />
      <Suspense fallback={null}>
        {viewMode === 'universe' ? (
          <>
            <Environment />
            <CentralCore />
            <InstrumentLayer />
          </>
        ) : (
          <SoundstageScene />
        )}
      </Suspense>
      <CameraRig />
      <Effects />
      <PerformanceGovernor />
    </Canvas>
  )
}
