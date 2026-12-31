import type { PerspectiveCamera } from 'three'
import { arenaFitCameraHeight, resolvePixelsPerUnit } from '../config/renderScale'
import type { EngineConfig } from './multiplayerMessages'
import { swapsAxes, type ViewRotation } from './viewRotation'

type Arena = Pick<EngineConfig, 'arenaHalfX' | 'arenaHalfZ'>
type Size = { width: number; height: number }

/** Height of a d6's upper face. The walls meet the screen edge here, so a die
 * resting against one touches the edge without being cut off by perspective. */
const DIE_TOP = 1

/** The screen is the dice box: fit the walls to its edges, with controls floating on top. */
export function frameTable(camera: PerspectiveCamera, arena: Arena | null, rotation: ViewRotation, { width, height }: Size) {
  if (!width || !height) return
  const swap = swapsAxes(rotation)
  const distance = arena
    ? arenaFitCameraHeight(
        swap ? arena.arenaHalfZ : arena.arenaHalfX,
        swap ? arena.arenaHalfX : arena.arenaHalfZ,
        width, height, camera.fov,
      ) + DIE_TOP
    : height / resolvePixelsPerUnit() / (2 * Math.tan(camera.fov * Math.PI / 360))

  camera.position.set(0, distance, 0)
  camera.rotation.set(-Math.PI / 2, rotation * Math.PI / 180, 0, 'YXZ')
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}

/**
 * A solo box keeps the shape its room opened with. Turn the phone and the box turns
 * with it, so the walls stay on the screen edges and the dice stay where they lay.
 * Shared rooms keep the player's own rotation, because their shape is the host's.
 */
export function boxRotation(view: ViewRotation, arena: Arena | null, { width, height }: Size, solo: boolean): ViewRotation {
  if (!solo || !arena || (arena.arenaHalfX > arena.arenaHalfZ) === (width > height)) return view
  const turned = typeof screen !== 'undefined' && screen.orientation?.angle === 270 ? 90 : 270
  return (view + turned) % 360 as ViewRotation
}
