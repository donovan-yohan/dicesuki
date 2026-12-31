import type { Page } from '@playwright/test'
import type { RootState } from '@react-three/fiber'

// Match the hit target of a real throw.
// This reads the same Vite renderer as woodland-environment.spec; no app test API.
export function projectedDice(page: Page) {
  return page.evaluate(async () => {
    const fiberUrl = '/node_modules/.vite/deps/@react-three_fiber.js'
    const { _roots } = await import(/* @vite-ignore */ fiberUrl) as {
      _roots: Map<HTMLCanvasElement, { store: { getState(): RootState } }>
    }
    const canvas = document.querySelector('canvas')!
    const { scene, camera } = _roots.get(canvas)!.store.getState()
    const { left, top, width, height } = canvas.getBoundingClientRect()
    const dice: { x: number; y: number; visible: boolean }[] = []
    scene.traverseVisible(node => {
      if (!node.userData.renderLod) return
      const point = node.position.clone().setFromMatrixPosition(node.matrixWorld).project(camera)
      const x = left + (1 + point.x) * width / 2
      const y = top + (1 - point.y) * height / 2
      dice.push({ x, y, visible: document.elementFromPoint(x, y) === canvas })
    })
    return dice
  })
}
