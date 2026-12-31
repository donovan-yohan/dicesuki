import { createElement } from 'react'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useDiceStore } from '../store/useDiceStore'
import { useMultiplayerStore, type MultiplayerDie } from '../store/useMultiplayerStore'
import { ResultDisplay } from './layout/ResultDisplay'

describe('compact result labels', () => {
  beforeEach(() => {
    useMultiplayerStore.setState({ localPlayerId: null, selectedPlayerId: null, dice: new Map() })
    useDiceStore.setState({ rollingDice: new Set(), settledDice: new Map(), activeSavedRoll: null })
  })

  it.each([
    { diceType: 'd12', presentation: { displayName: 'Monster Dungeon Mimic D12' } },
    { diceType: 'd6', presentation: { inventoryDieId: 'lucky' } },
  ])('uses the shape $diceType while named dice are rolling', die => {
    useMultiplayerStore.setState({ dice: new Map([['a', { ...die, id: 'a' } as MultiplayerDie]]) })
    useDiceStore.setState({ rollingDice: new Set(['a']) })
    render(createElement(ResultDisplay))
    expect(screen.getByText(die.diceType.toUpperCase()).parentElement).toHaveTextContent(`${die.diceType.toUpperCase()}?`)
  })

  it('uses the shape after settlement without changing saved identity', () => {
    const presentation = { displayName: 'CUTLINE D20', customAssetId: 'cyberpunk-cutline-set/d20' }
    useDiceStore.setState({ settledDice: new Map([['a', { type: 'd20', value: 5, diceId: 'a', settledAt: 1, presentation }]]) })
    render(createElement(ResultDisplay))
    expect(screen.getByTestId('result-die-chip')).toHaveTextContent('D205')
    expect(presentation.displayName).toBe('CUTLINE D20')
  })
})
