import { useEffect, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Vector3, type PerspectiveCamera } from 'three'
import { isOwnDieMoving, isUnder } from '../lib/hudFade'
import { useDragStore } from '../store/useDragStore'
import { useMultiplayerStore } from '../store/useMultiplayerStore'

/** Long enough that a bouncing die does not make a control flicker. */
const HOLD_MS = 350

const point = new Vector3()

/**
 * Marks each `.hud-piece` the player's own moving dice are under, so `table.css` can
 * let the dice show through it. Runs in the frame loop and writes straight to the DOM,
 * because a throw changes this many times a second and nothing in React depends on it.
 */
export function HudFade() {
  const timers = useRef(new Map<Element, number>())

  useEffect(() => {
    const running = timers.current
    return () => {
      for (const [piece, timer] of running) {
        clearTimeout(timer)
        piece.removeAttribute('data-under')
      }
      running.clear()
    }
  }, [])

  useFrame(({ camera, gl, size }) => {
    const { dice, localPlayerId } = useMultiplayerStore.getState()
    const { draggedDiceId } = useDragStore.getState()
    const moving = [...dice.values()].filter(die => isOwnDieMoving(die, localPlayerId, draggedDiceId))
    if (!moving.length) return

    const canvas = gl.domElement.getBoundingClientRect()
    const focal = size.height / (2 * Math.tan((camera as PerspectiveCamera).fov * Math.PI / 360))
    const spots = moving.map(({ targetPosition: [x, y, z] }) => {
      point.set(x, y, z).project(camera)
      return {
        x: canvas.left + (1 + point.x) * size.width / 2,
        y: canvas.top + (1 - point.y) * size.height / 2,
        scale: focal / Math.max(camera.position.y - y, 1),
      }
    })

    for (const piece of document.querySelectorAll('.hud-piece')) {
      const rect = piece.getBoundingClientRect()
      if (!spots.some(spot => isUnder(rect, spot.x, spot.y, spot.scale))) continue
      piece.setAttribute('data-under', '')
      clearTimeout(timers.current.get(piece))
      timers.current.set(piece, window.setTimeout(() => {
        piece.removeAttribute('data-under')
        timers.current.delete(piece)
      }, HOLD_MS))
    }
  })

  return null
}
