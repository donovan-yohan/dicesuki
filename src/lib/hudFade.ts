import type { MultiplayerDie } from '../store/useMultiplayerStore'

/** Reach of the largest die from its center, in world units, with a little warning before it arrives. */
const DIE_REACH = 1.1

/** Distance between two 20 Hz snapshots that reads as moving. A die that is propped up and trembling stays below it. */
const MOVED = 0.05

/** A die the player just threw, dragged or shook. Everyone else's dice pass beneath the controls unnoticed. */
export function isOwnDieMoving(die: MultiplayerDie, localPlayerId: string | null, draggedId: string | null) {
  if (die.ownerId !== localPlayerId) return false
  const [a, b] = [die.prevPosition, die.targetPosition]
  if (die.id === draggedId) return true
  // Once a die settles its snapshots stop, so the last two can differ forever.
  return die.isRolling && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > MOVED
}

type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

/** Whether a die centered on this screen point covers any part of the control. */
export function isUnder(rect: Rect, x: number, y: number, pixelsPerUnit: number) {
  const dx = x - Math.min(Math.max(x, rect.left), rect.right)
  const dy = y - Math.min(Math.max(y, rect.top), rect.bottom)
  return Math.hypot(dx, dy) < DIE_REACH * pixelsPerUnit
}
