import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDiceStore, type DieSettledState } from '../store/useDiceStore'
import { useMultiplayerStore, type MultiplayerDie } from '../store/useMultiplayerStore'
import { useSavedRollsStore } from '../store/useSavedRollsStore'
import { addGroup, attachGroupMember, createSavedRollPlan } from '../lib/savedRollPlan'
import type { DiceShape } from '../types/diceShape'
import type { DiceEntry, SavedRoll } from '../types/savedRolls'
import { ResultDisplay } from './layout/ResultDisplay'

function settled(diceId: string, value: number, type = 'd20'): DieSettledState {
  return { diceId, value, type, settledAt: 1 }
}

/** Put a saved roll on the table with these faces, as its execution leaves it. */
function load(recipe: SavedRoll, faces: Record<string, number[]>) {
  const plan = createSavedRollPlan(recipe)
  const dice: DieSettledState[] = []
  for (const { id, type } of recipe.dice) {
    faces[id].forEach((face, i) => {
      addGroup(plan, id, `${id}${i}`)
      dice.push(settled(`${id}${i}`, face, type))
    })
  }
  useDiceStore.setState({
    settledDice: new Map(dice.map(die => [die.diceId, die])),
    activeSavedRoll: { name: recipe.name, recipe, plan, flatBonus: recipe.flatBonus, perDieBonuses: new Map() },
  })
  return dice.map(die => ({ id: die.diceId, type: die.type as DiceShape }))
}
const entry = (id: string, type: DiceShape, quantity: number, rules: Partial<DiceEntry> = {}): DiceEntry =>
  ({ id, type, quantity, perDieBonus: 0, ...rules })
const fireball: SavedRoll = { id: 'fire', name: 'Fireball', createdAt: 1, flatBonus: 3, dice: [entry('f', 'd6', 2)] }

beforeEach(() => {
  useDiceStore.setState({ settledDice: new Map(), rollingDice: new Set(), activeSavedRoll: null, rollNotice: null, savedRollExecution: null })
  useSavedRollsStore.setState({ savedRolls: [] })
  useMultiplayerStore.setState({ localPlayerId: null, selectedPlayerId: null, dice: new Map() })
})
afterEach(cleanup)

describe('result animation content ownership', () => {
  it('opens the original recipe on a tap of the result, not a roll of the same raw faces', () => {
    const onEdit = vi.fn()
    const recipe = { id: 'r', name: 'Sweep', createdAt: 1, flatBonus: 3,
      dice: [{ id: 'one', type: 'd20' as const, quantity: 1, perDieBonus: 0, standardThemeId: 'monster-dungeon' }] }
    useDiceStore.setState({ settledDice: new Map([['one', settled('one', 4)]]),
      activeSavedRoll: { name: 'Sweep', recipe, flatBonus: 3, perDieBonuses: new Map() } })
    render(<ResultDisplay onEdit={onEdit} />)
    fireEvent.click(screen.getByTestId('roll-grand-total'))
    expect(onEdit).toHaveBeenCalledWith(recipe)
    expect(screen.getByRole('button', { name: 'Edit roll: Sweep, total 7' })).not.toHaveTextContent('1d20')
  })

  it('shows only the total for a throw that was never saved', () => {
    useDiceStore.setState({ settledDice: new Map([['a', settled('a', 7)], ['b', settled('b', 4, 'd6')]]) })
    render(<ResultDisplay tableDice={[{ id: 'a', type: 'd20' }, { id: 'b', type: 'd6' }]} />)
    expect(screen.getByRole('button', { name: 'Edit roll: total 11' })).toHaveTextContent(/^11$/)
  })

  it('marks a saved roll as edited while the table holds more than it asked for', () => {
    const onEdit = vi.fn()
    useSavedRollsStore.setState({ savedRolls: [fireball] })
    const dice = load(fireball, { f: [5, 6] })
    const view = render(<ResultDisplay tableDice={dice} onEdit={onEdit} />)
    const ticket = () => screen.getByTestId('edit-table-roll')
    expect(ticket()).toHaveAccessibleName('Edit roll: Fireball, total 14')
    expect(ticket()).toHaveTextContent('14Fireball')

    act(() => useDiceStore.setState(state => ({ settledDice: new Map(state.settledDice).set('x', settled('x', 2, 'd4')) })))
    view.rerender(<ResultDisplay tableDice={[...dice, { id: 'x', type: 'd4' }]} onEdit={onEdit} />)
    expect(ticket()).toHaveAccessibleName('Edit roll: Fireball (edited), total 16')
    expect(ticket()).toHaveTextContent('16Fireball*')
    fireEvent.click(ticket())
    expect(onEdit.mock.calls[0][0]).toMatchObject({ id: 'fire', name: 'Fireball', flatBonus: 3, dice: [{ type: 'd6' }, { type: 'd4' }] })

    // Saving what is on the table settles it.
    act(() => useSavedRollsStore.setState({ savedRolls: [{ ...onEdit.mock.calls[0][0], updatedAt: 2 }] }))
    expect(ticket()).toHaveAccessibleName('Edit roll: Fireball, total 16')

    view.rerender(<ResultDisplay tableDice={dice} onEdit={onEdit} />)
    act(() => useSavedRollsStore.setState({ savedRolls: [fireball] }))
    expect(ticket()).toHaveAccessibleName(/Fireball, total/)
  })

  it('keeps the mark while an edited roll is in the air', () => {
    useSavedRollsStore.setState({ savedRolls: [fireball] })
    const dice = load({ ...fireball, dice: [...fireball.dice, entry('x', 'd4', 1)] }, { f: [5, 6], x: [2] })
    useDiceStore.setState({ savedRollExecution: new AbortController(), rollingDice: new Set(dice.map(die => die.id)), settledDice: new Map() })
    render(<ResultDisplay tableDice={dice} />)
    expect(screen.getByTestId('edit-table-roll')).toHaveAccessibleName('Edit roll: Fireball (edited), rolling')
    expect(screen.getByTestId('edit-table-roll')).toHaveTextContent('?Fireball*')
  })

  it('does not call a reroll the player’s edit while it is still swapping dice', () => {
    useSavedRollsStore.setState({ savedRolls: [fireball] })
    const dice = load(fireball, { f: [5, 6] })
    useDiceStore.setState({ savedRollExecution: { cancel: vi.fn() } as never })
    render(<ResultDisplay tableDice={dice.slice(1)} />)
    expect(screen.getByTestId('edit-table-roll')).toHaveTextContent(/^14Fireball$/)
  })

  it('never applies my flat bonus or inventory to a filtered peer', () => {
    const onEdit = vi.fn()
    useDiceStore.setState({ settledDice: new Map([['one', settled('one', 4)]]),
      activeSavedRoll: { name: 'Mine', flatBonus: 6, perDieBonuses: new Map() } })
    useMultiplayerStore.setState({ localPlayerId: 'me', selectedPlayerId: 'them',
      dice: new Map([['one', { id: 'one', ownerId: 'them', diceType: 'd20', presentation: { inventoryDieId: 'private' } } as MultiplayerDie]]) })
    render(<ResultDisplay onEdit={onEdit} />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('4')
    fireEvent.click(screen.getByRole('button', { name: /Use these dice/ }))
    expect(onEdit.mock.calls[0][0].dice[0].sources).toEqual([{ kind: 'anonymous', quantity: 1 }])
    expect(screen.queryByText('Mine')).toBeNull()
  })

  it('shows everyone at the table the same total, and mine with its bonus when I look at my dice', () => {
    const mine = load(fireball, { f: [5, 6] })
    act(() => {
      useDiceStore.setState(state => ({ settledDice: new Map(state.settledDice).set('t', settled('t', 4)) }))
      useMultiplayerStore.setState({ localPlayerId: 'me', players: new Map([['me', {}], ['them', {}]] as never),
        dice: new Map([...mine.map(die => [die.id, { id: die.id, ownerId: 'me', diceType: die.type }]), ['t', { id: 't', ownerId: 'them', diceType: 'd20' }]] as never) })
    })
    render(<ResultDisplay tableDice={mine} />)
    expect(screen.getByTestId('edit-table-roll')).toHaveAccessibleName('Edit yours: Table total, total 15')
    expect(screen.queryByText('+3')).toBeNull()
    act(() => useMultiplayerStore.setState({ selectedPlayerId: 'me' }))
    expect(screen.getByTestId('edit-table-roll')).toHaveAccessibleName('Edit roll: Fireball, total 14')
    expect(screen.getByText('+3')).toBeInTheDocument()
  })

  it('names a friend whose throw I missed without claiming a score for it', () => {
    useMultiplayerStore.setState({ localPlayerId: 'me', selectedPlayerId: 'them',
      players: new Map([['them', { id: 'them', displayName: 'Rowan', color: '#fff' } as never]]),
      dice: new Map([['one', { id: 'one', ownerId: 'them', diceType: 'd20' } as MultiplayerDie]]) })
    render(<ResultDisplay />)
    expect(screen.queryByTestId('edit-table-roll')).toBeNull()
    expect(screen.getByText('Rowan')).toBeVisible()
    expect(screen.queryByText(/rolled/)).toBeNull()
    act(() => useDiceStore.setState({ settledDice: new Map([['one', settled('one', 8)]]) }))
    expect(screen.getByTestId('edit-table-roll')).toHaveAccessibleName('Use these dice: Rowan rolled, total 8')
  })

  it('keeps the total, compact die label and status notice in the original result owner', () => {
    useDiceStore.setState({ settledDice: new Map([['one', settled('one', 1)]]), rollNotice: 'Roll complete' })
    render(<ResultDisplay />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('1')
    const chip = screen.getByTestId('result-die-chip')
    expect(chip).toHaveTextContent('D201')
    expect(chip.querySelector('span[title="D20"]')).not.toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Roll complete')
    expect(screen.getByTestId('roll-grand-total').closest('.table-result')).toContainElement(chip)
  })

  it('continues to hide stale totals while dice are rolling', () => {
    useDiceStore.setState({ settledDice: new Map([['one', settled('one', 1)]]) })
    render(<ResultDisplay />)
    act(() => useDiceStore.setState({ rollingDice: new Set(['two']) }))
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('?')
    act(() => useDiceStore.setState({ rollingDice: new Set(), settledDice: new Map([['one', settled('one', 1)], ['two', settled('two', 20)]]) }))
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('21')
    expect(screen.getAllByTestId('result-die-chip')).toHaveLength(2)
  })

  it('preserves saved-roll name, per-die bonuses and flat bonus semantics', () => {
    useDiceStore.setState({
      settledDice: new Map([['one', settled('one', 3)]]),
      activeSavedRoll: { name: 'Initiative', perDieBonuses: new Map([['one', 2]]), flatBonus: 4 },
    })
    render(<ResultDisplay />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('9')
    expect(screen.getByText('Initiative')).toBeInTheDocument()
    expect(screen.getByTestId('result-die-chip')).toHaveTextContent('D203+2')
    expect(screen.getByText('+4')).toBeInTheDocument()
  })

  it('keeps selected-player filtering at the authoritative result boundary', () => {
    useDiceStore.setState({ settledDice: new Map([['one', settled('one', 1)], ['two', settled('two', 20)]]) })
    useMultiplayerStore.setState({
      localPlayerId: 'local', selectedPlayerId: 'other',
      dice: new Map([
        ['one', { id: 'one', ownerId: 'other' } as MultiplayerDie],
        ['two', { id: 'two', ownerId: 'local' } as MultiplayerDie],
      ]),
    })
    render(<ResultDisplay />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('1')
    expect(screen.getAllByTestId('result-die-chip')).toHaveLength(1)
    act(() => useMultiplayerStore.setState({ selectedPlayerId: null }))
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('21')
    expect(screen.getAllByTestId('result-die-chip')).toHaveLength(2)
  })
})

it('gives each die its own place in the row, however the dice land', () => {
  const faces: Record<string, [string, number]> = { a: ['d20', 11], b: ['d6', 2], c: ['d6', 5] }
  const row = (landed: string) => act(() => useDiceStore.setState({
    settledDice: new Map([...landed].map(id => [id, settled(id, faces[id][1], faces[id][0])])),
    rollingDice: new Set(Object.keys(faces).filter(id => !landed.includes(id))),
  }))
  useMultiplayerStore.setState({ dice: new Map(Object.entries(faces).map(([id, [diceType]]) => [id, { id, diceType } as MultiplayerDie])) })
  const { container } = render(<ResultDisplay />)
  const shown = () => [...container.querySelectorAll('.result-breakdown > span')].map(chip => chip.textContent)
  row('')
  expect(shown()).toEqual(['D6?', 'D6?', 'D20?'])
  row('ac')
  expect(shown()).toEqual(['D6?', 'D65', 'D2011'])
  row('cab')
  expect(shown()).toEqual(['D62', 'D65', 'D2011'])
})

it('offers to reset an exploded roll once it has finished, and only then', () => {
  const recipe = { ...fireball, dice: [entry('f', 'd6', 2, { exploding: { on: 'max' as const } })] }
  const dice = load(recipe, { f: [6, 3] })
  const removeDice = vi.fn()
  useMultiplayerStore.setState({ removeDice, dice: new Map([...dice, { id: 'boom', type: 'd6' as const }]
    .map(({ id, type }) => [id, { id, ownerId: 'me', diceType: type } as MultiplayerDie])) })
  const view = render(<ResultDisplay tableDice={dice} />)
  expect(screen.queryByRole('button', { name: /Reset/ })).toBeNull()

  act(() => useDiceStore.setState(state => {
    const plan = structuredClone(state.activeSavedRoll!.plan!)
    attachGroupMember(plan, 'f', 0, 'boom')
    return { activeSavedRoll: { ...state.activeSavedRoll!, plan }, settledDice: new Map(state.settledDice).set('boom', settled('boom', 4, 'd6')),
      savedRollExecution: new AbortController() }
  }))
  view.rerender(<ResultDisplay tableDice={[...dice, { id: 'boom', type: 'd6' }]} />)
  expect(screen.queryByRole('button', { name: /Reset/ })).toBeNull()
  act(() => useDiceStore.setState({ savedRollExecution: null }))
  fireEvent.click(screen.getByRole('button', { name: 'Reset to 2 dice' }))
  expect(removeDice).toHaveBeenCalledExactlyOnceWith(['boom'])
  // Nothing reads as edited while the room is still taking the die away.
  expect(screen.getByTestId('edit-table-roll')).not.toHaveAccessibleName(/edited/)
})

describe('a table with many dice', () => {
  const chips = () => screen.getAllByTestId('result-type-chip').map(chip => chip.textContent)

  it('folds past six results into one chip per type, so a lone d20 still stands out', () => {
    const roll: SavedRoll = { id: 'r', name: 'Sneak attack', createdAt: 1, flatBonus: 5, dice: [entry('p', 'd6', 6), entry('a', 'd20', 1)] }
    const dice = load(roll, { p: [1, 2, 3, 4, 5, 6], a: [17] })
    render(<ResultDisplay tableDice={dice} />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('43')
    expect(chips()).toEqual(['6 D621', 'D2017'])
    expect(screen.queryByTestId('result-die-chip')).toBeNull()
    expect(screen.getByText('+5')).toBeVisible()
  })

  it('keeps the smallest die first, whatever order they land in', () => {
    const faces: Array<[string, number]> = [['d20', 11], ['d6', 2], ['d8', 3], ['d6', 4], ['d4', 1], ['d12', 9], ['d6', 6]]
    useDiceStore.setState({ settledDice: new Map(faces.map(([type, value], i) => [String(i), settled(String(i), value, type)])) })
    render(<ResultDisplay />)
    expect(chips()).toEqual(['D41', '3 D612', 'D83', 'D129', 'D2011'])
  })

  it('adds up what was scored, not the raw faces', () => {
    const roll: SavedRoll = { id: 'r', name: 'Pool', createdAt: 1, flatBonus: 0,
      dice: [entry('k', 'd6', 5, { rollCount: 7, keepMode: 'highest', minimum: 2, perDieBonus: 1 })] }
    const dice = load(roll, { k: [1, 1, 1, 1, 1, 5, 6] })
    render(<ResultDisplay tableDice={dice} />)
    // Five kept: 6, 5 and three ones raised to 2, each with +1.
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('22')
    expect(chips()).toEqual(['5 D622'])
    expect(screen.getByTestId('roll-dropped-hint')).toHaveTextContent('2 dropped')
  })

  it('counts successes per type', () => {
    const roll: SavedRoll = { id: 'r', name: 'Hunt', createdAt: 1, flatBonus: 0,
      dice: [entry('s', 'd10', 8, { countSuccesses: { targetNumber: 7, botchOn: 1 } })] }
    const dice = load(roll, { s: [7, 8, 9, 1, 2, 3, 4, 5] })
    render(<ResultDisplay tableDice={dice} />)
    expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('2')
    expect(chips()).toEqual(['8 D102'])
    expect(screen.getByText('successes')).toBeVisible()
  })

  it('waits for the last die of a type before showing its sum, and pairs d100s from the start', () => {
    const die = (id: string, diceType: string, presentation = {}) => [id, { id, ownerId: 'me', diceType, presentation } as MultiplayerDie] as const
    const pairs = Array.from({ length: 7 }, (_, i) => [
      die(`t${i}`, 'd10tens', { percentilePairId: `p${i}`, percentileRole: 'tens' }), die(`o${i}`, 'd10', { percentilePairId: `p${i}`, percentileRole: 'ones' }),
    ]).flat()
    useMultiplayerStore.setState({ dice: new Map([die('x', 'd6'), die('y', 'd6'), ...pairs]) })
    useDiceStore.setState({ settledDice: new Map([['x', settled('x', 4, 'd6')]]), rollingDice: new Set(['y', ...pairs.map(([id]) => id)]) })
    render(<ResultDisplay />)
    expect(chips()).toEqual(['2 D6?', '7 D100?'])
  })
})
