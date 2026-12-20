import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef, type ComponentRef } from 'react'
import * as THREE from 'three'
import { registerProbe } from '../app/diagnostics'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { fovForAspect } from './orbitLayout'
import { slotPositions } from './slotRegistry'

export const DEFAULT_CAMERA_POSITION: [number, number, number] = [0, 17, 24.5]
const DEFAULT_POS = new THREE.Vector3(...DEFAULT_CAMERA_POSITION)
const ORIGIN = new THREE.Vector3()

/** Mouse orbit (left drag), zoom (wheel), pan (right drag), auto-orbit, reset and focus. */
export function CameraRig() {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const camera = useThree((s) => s.camera)
  const size = useThree((s) => s.size)
  const cameraSpeed = useSettingsStore((s) => s.cameraSpeed)
  const autoOrbit = useSettingsStore((s) => s.autoOrbit)
  const resetToken = useUiStore((s) => s.cameraResetToken)
  const focusToken = useUiStore((s) => s.focusToken)
  const anim = useRef({ active: false, toPos: new THREE.Vector3(), toTarget: new THREE.Vector3() })

  useEffect(() => {
    if (resetToken === 0) return
    anim.current.active = true
    anim.current.toPos.copy(DEFAULT_POS)
    anim.current.toTarget.copy(ORIGIN)
  }, [resetToken])

  useEffect(() => {
    if (focusToken === 0) return
    const id = useStemsStore.getState().selectedId
    const c = controls.current
    const p = id ? slotPositions.get(id) : undefined
    if (!p || !c) return
    const dir = camera.position.clone().sub(c.target).normalize()
    anim.current.active = true
    anim.current.toTarget.copy(p)
    anim.current.toPos.copy(p).addScaledVector(dir, 10).add(new THREE.Vector3(0, 1.5, 0))
  }, [focusToken, camera])

  useEffect(() => {
    const c = controls.current
    if (!c) return
    const stop = () => {
      anim.current.active = false
    }
    c.addEventListener('start', stop)
    return () => c.removeEventListener('start', stop)
  }, [])

  useEffect(
    () =>
      registerProbe('camera', () => {
        const c = controls.current
        return {
          position: camera.position.toArray(),
          target: c ? c.target.toArray() : [0, 0, 0],
          distance: c ? camera.position.distanceTo(c.target) : 0,
          autoRotate: c?.autoRotate ?? false,
          animating: anim.current.active,
        }
      }),
    [camera],
  )

  // Narrow or portrait windows get a wider view, so the whole ring stays visible.
  useEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return
    camera.fov = fovForAspect(size.width / Math.max(1, size.height))
    camera.updateProjectionMatrix()
  }, [camera, size])
  // Where each instrument currently appears on screen (CSS pixels), for tests and diagnostics.
  useEffect(
    () =>
      registerProbe('slots', () => {
        const out: Record<string, { x: number; y: number; visible: boolean }> = {}
        const v = new THREE.Vector3()
        for (const [id, p] of slotPositions) {
          v.copy(p).project(camera)
          out[id] = {
            x: size.left + ((v.x + 1) / 2) * size.width,
            y: size.top + ((1 - v.y) / 2) * size.height,
            visible: v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1,
          }
        }
        return out
      }),
    [camera, size],
  )

  useFrame((_, dt) => {
    const a = anim.current
    const c = controls.current
    if (!a.active || !c) return
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 4)
    camera.position.lerp(a.toPos, k)
    c.target.lerp(a.toTarget, k)
    c.update()
    if (camera.position.distanceTo(a.toPos) < 0.02 && c.target.distanceTo(a.toTarget) < 0.02) a.active = false
  })

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      rotateSpeed={0.55 * Math.max(0.1, cameraSpeed)}
      zoomSpeed={0.8}
      panSpeed={0.7 * Math.max(0.3, cameraSpeed)}
      autoRotate={autoOrbit}
      autoRotateSpeed={0.45 * cameraSpeed}
      minDistance={4}
      maxDistance={90}
      enablePan
      screenSpacePanning
    />
  )
}
