import { describe, expect, it } from 'vitest'
import { isOwnDieMoving, isUnder } from './hudFade'
import type { MultiplayerDie } from '../store/useMultiplayerStore'

function die(moved: number, extra: Partial<MultiplayerDie> = {}): MultiplayerDie {
  return {
    id: 'd', ownerId: 'me', diceType: 'd6', faceValue: null, isRolling: true,
    position: [0, 0, 0], prevPosition: [0, 0, 0], targetPosition: [moved, 0, 0],
    rotation: [0, 0, 0, 1], prevRotation: [0, 0, 0, 1], targetRotation: [0, 0, 0, 1], ...extra,
  }
}

describe('isOwnDieMoving', () => {
  it('follows the player\'s own throw and nobody else\'s', () => {
    expect(isOwnDieMoving(die(0.5), 'me', null)).toBe(true)
    expect(isOwnDieMoving(die(0.5, { ownerId: 'them' }), 'me', null)).toBe(false)
  })

  it('gives the controls back when a propped die never settles', () => {
    expect(isOwnDieMoving(die(0.01), 'me', null)).toBe(false)
  })

  it('gives the controls back once a die settles, even if its last snapshots differ', () => {
    expect(isOwnDieMoving(die(0.5, { isRolling: false }), 'me', null)).toBe(false)
  })

  it('counts a die held still in the player\'s hand', () => {
    expect(isOwnDieMoving(die(0), 'me', 'd')).toBe(true)
  })
})

it('treats a die as under a control once its edge reaches it, not its center', () => {
  const button = { left: 100, top: 100, right: 144, bottom: 144 }
  expect(isUnder(button, 120, 120, 46)).toBe(true)
  expect(isUnder(button, 190, 120, 46)).toBe(true)
  expect(isUnder(button, 200, 120, 46)).toBe(false)
  expect(isUnder(button, 190, 190, 46)).toBe(false)
})
