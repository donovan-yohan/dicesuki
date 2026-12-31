import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createAnonymousRollSource,
  createSpecificDieRollSource,
  getRollDiceCount,
  getSpecificDieIds,
} from '../../../lib/rollSources'
import { useInventoryStore } from '../../../store/useInventoryStore'
import type { DiceShape } from '../../../types/diceShape'
import type { NewInventoryDie } from '../../../types/inventory'
import type { SavedRoll } from '../../../types/savedRolls'
import type { TableDieSummary } from '../../../types/tableDice'
import { RollBuilder } from './RollBuilder'

const makeDie = (overrides: Partial<NewInventoryDie> = {}): NewInventoryDie => ({
  type: 'd20',
  setId: 'starter-devil',
  rarity: 'rare',
  appearance: {
    baseColor: '#b91c1c',
    accentColor: '#ffffff',
    material: 'plastic',
  },
  vfx: {},
  name: 'Lucky D20',
  isFavorite: false,
  isLocked: false,
  tags: [],
  source: 'starter',
  assignedToRolls: [],
  ...overrides,
})

function addNamedDie(name: string, type: DiceShape) {
  return useInventoryStore.getState().addDie(makeDie({ name, type }))
}

/**
 * Open an entry's dice picker, pin an owned die into a free slot, and close it.
 *
 * This is the ONLY way to attach a specific owned die to a roll now that the
 * standing "Owned Dice" grid and its drop zone are gone (PO (g)).
 */
function pinOwnedDie(dieName: string, entryIndex = -1) {
  const triggers = screen.getAllByTestId('dice-entry-picker-trigger')
  fireEvent.click(triggers.at(entryIndex)!)
  const picker = screen.getByTestId('roll-dice-picker')
  fireEvent.click(within(picker).getByRole('button', { name: `Pin ${dieName}` }))
  fireEvent.click(within(picker).getByRole('button', { name: 'Done' }))
}

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

/** Tap keys by name, turning the keypad to the page each one is on. */
function press(...keys: string[]) {
  for (const key of keys) {
    if (/^\d$/.test(key)) tap('Numbers')
    if (/^D\d+$/.test(key)) tap('Dice')
    tap(/^D\d+$/.test(key) ? `Add 1 ${key} die` : key)
  }
}

/** A persisted roll holding one entry with the given sources. */
function rollWithSources(
  sources: SavedRoll['dice'][number]['sources'],
  overrides: Partial<SavedRoll['dice'][number]> = {},
): SavedRoll {
  return {
    id: 'roll-1',
    name: 'Persisted roll',
    createdAt: 0,
    flatBonus: 0,
    dice: [{ id: 'entry-1', type: 'd20', quantity: sources?.length ?? 1, perDieBonus: 0, sources, ...overrides }],
  }
}

type SavedRollDraft = Omit<SavedRoll, 'id' | 'createdAt'>

function renderBuilder(options: { initialRoll?: SavedRoll; tableDice?: TableDieSummary[] } = {}) {
  const onSave = vi.fn<(roll: SavedRollDraft) => void>()
  const onCancel = vi.fn()

  render(<RollBuilder {...options} onSave={onSave} onCancel={onCancel} />)
  return { onSave, onCancel }
}

function commit(name?: string) {
  const action = name ? 'Save roll' : 'Update roll'
  fireEvent.click(screen.getByRole('button', { name: action }))
  if (name) fireEvent.change(screen.getByLabelText('Roll name'), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: action }))
}

describe('RollBuilder', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useInventoryStore.getState().reset()
  })

  it('saves a readable recipe with several dice and a specific owned die', () => {
    const die = addNamedDie('Lucky D20', 'd20')
    const { onSave } = renderBuilder()
    press('4', 'D6', 'D20')
    pinOwnedDie('Lucky D20')
    expect(screen.getByRole('button', { name: 'Choose dice for 1d20' })).toHaveTextContent('Lucky D20')
    commit('Fireball plus lucky strike')

    const saved = onSave.mock.calls[0][0]
    expect(saved.name).toBe('Fireball plus lucky strike')
    expect(saved.dice[0].sources).toEqual([createAnonymousRollSource(4)])
    expect(getSpecificDieIds(saved.dice[1])).toEqual([die.id])
  })

  it('pins an owned die into an entry through the dice picker', () => {
    const die = addNamedDie('Jade D8', 'd8')
    const { onSave } = renderBuilder()

    fireEvent.click(screen.getByRole('button', { name: /add 1 d8 die/i }))
    pinOwnedDie('Jade D8')
    commit('Jade opener')

    const saved = onSave.mock.calls[0][0]
    expect(saved.dice).toHaveLength(1)
    expect(saved.dice[0].type).toBe('d8')
    expect(getSpecificDieIds(saved.dice[0])).toEqual([die.id])
  })

  it('offers only the entry\'s own die type in the picker', () => {
    addNamedDie('Jade D8', 'd8')
    addNamedDie('Lucky D20', 'd20')
    renderBuilder()

    fireEvent.click(screen.getByRole('button', { name: /add 1 d8 die/i }))
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))

    const picker = screen.getByTestId('roll-dice-picker')
    expect(within(picker).getByRole('button', { name: 'Pin Jade D8' })).toBeInTheDocument()
    expect(within(picker).queryByRole('button', { name: 'Pin Lucky D20' })).not.toBeInTheDocument()
  })

  it('swaps a single pin directly without changing the count or adding a term', () => {
    addNamedDie('Lucky D20', 'd20')
    const spare = addNamedDie('Spare D20', 'd20')
    const { onSave } = renderBuilder()
    fireEvent.click(screen.getByRole('button', { name: /add 1 d20 die/i }))
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))
    const picker = within(screen.getByTestId('roll-dice-picker'))
    fireEvent.click(picker.getByRole('button', { name: 'Pin Lucky D20' }))
    fireEvent.click(picker.getByRole('button', { name: 'Pin Spare D20' }))
    expect(picker.getByRole('button', { name: 'Pin Lucky D20' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(picker.getByRole('button', { name: 'Done' }))
    commit('One pin')
    const { dice } = onSave.mock.calls[0][0]
    expect(dice).toHaveLength(1)
    expect(dice[0].quantity).toBe(1)
    expect(getSpecificDieIds(dice[0])).toEqual([spare.id])
  })

  it('tells the player a percentile pin applies to the ones half', () => {
    addNamedDie('Jade D10', 'd10')
    renderBuilder()

    fireEvent.click(screen.getByRole('button', { name: /add 1 d100 roll/i }))
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))

    const picker = screen.getByTestId('roll-dice-picker')
    expect(within(picker).getByTestId('roll-dice-picker-percentile-notice')).toHaveTextContent(
      /ONES die/,
    )
    expect(within(picker).getByRole('button', { name: 'Pin Jade D10' })).toBeInTheDocument()
  })

  it('closes the picker on Escape without closing the sheet behind it', () => {
    addNamedDie('Lucky D20', 'd20')
    const sheetClose = vi.fn()
    document.addEventListener('keydown', sheetClose)
    renderBuilder()

    fireEvent.click(screen.getByRole('button', { name: /add 1 d20 die/i }))
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))
    fireEvent.keyDown(screen.getByTestId('roll-dice-picker'), { key: 'Escape' })

    expect(screen.queryByTestId('roll-dice-picker')).not.toBeInTheDocument()
    // The document-level listener BottomSheet uses must never see it.
    expect(sheetClose).not.toHaveBeenCalled()
    document.removeEventListener('keydown', sheetClose)
  })

  it('says so when the player owns no dice of the entry type', () => {
    renderBuilder()

    fireEvent.click(screen.getByRole('button', { name: /add 1 d12 die/i }))
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))

    expect(screen.getByTestId('roll-dice-picker-empty')).toHaveTextContent(
      /don’t own any D12/i,
    )
  })

  it('shows a closed range for a roll that cannot exceed its dice', () => {
    // Arrange
    renderBuilder({ initialRoll: rollWithSources([createAnonymousRollSource(1)]) })

    // Assert
    expect(screen.getByText('Range: 1 - 20')).toBeInTheDocument()
  })

  it('marks an exploding roll as open-ended at the top of its range', () => {
    // Arrange — 1d20 that explodes on its maximum face
    renderBuilder({
      initialRoll: rollWithSources([createAnonymousRollSource(1)], { exploding: { on: 'max' } }),
    })

    // Assert — the maximum is a floor for the chain, not a ceiling
    expect(screen.getByText('Range: 1 - 20+')).toBeInTheDocument()
    expect(screen.queryByText('Range: 1 - 20')).not.toBeInTheDocument()
  })

  it('shows inline field errors instead of an alert() when requirements are unmet', () => {
    // Arrange
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    renderBuilder()

    expect(screen.getByText('Choose a die')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save roll' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 D6 die' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save roll' }))
    fireEvent.blur(screen.getByLabelText(/roll name/i))

    // Assert
    const nameField = screen.getByLabelText(/roll name/i)
    expect(nameField).toHaveAttribute('aria-invalid', 'true')
    expect(nameField).toHaveAccessibleDescription('Enter a roll name.')
    expect(screen.getByRole('button', { name: /save roll/i })).toBeDisabled()
    expect(alertSpy).not.toHaveBeenCalled()
    alertSpy.mockRestore()
  })

  it('imports current table dice as grouped generic dice plus specific owned dice', () => {
    const die = addNamedDie('Lucky D20', 'd20')
    const { onSave } = renderBuilder({
      tableDice: [
        { id: 'generic-d6-a', type: 'd6' },
        { id: 'generic-d6-b', type: 'd6' },
        { id: 'owned-d20', type: 'd20', inventoryDieId: die.id, displayName: die.name },
      ],
    })

    fireEvent.click(screen.getByRole('button', { name: /add table/i }))
    commit('Table recipe')

    const saved = onSave.mock.calls[0][0]
    expect(saved.dice).toHaveLength(2)
    expect(saved.dice[0].sources).toEqual([createAnonymousRollSource(2)])
    expect(getSpecificDieIds(saved.dice[1])).toEqual([die.id])
  })

  it('releases a pinned die back to auto fill without changing the dice count', () => {
    addNamedDie('Lucky D20', 'd20')
    const { onSave } = renderBuilder()
    press('4', 'D20')
    pinOwnedDie('Lucky D20')
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))
    const picker = within(screen.getByTestId('roll-dice-picker'))
    fireEvent.click(picker.getByRole('button', { name: 'Unpin Lucky D20' }))
    fireEvent.click(picker.getByRole('button', { name: 'Done' }))
    commit('Released')
    const saved = onSave.mock.calls[0][0]
    expect(saved.dice[0].sources).toEqual([createAnonymousRollSource(4)])
    expect(getRollDiceCount(saved.dice)).toBe(4)
  })

  it('stops offering a die that another entry already pinned', () => {
    addNamedDie('Lucky D20', 'd20')
    renderBuilder()
    press('D20')
    pinOwnedDie('Lucky D20')
    press('Add', 'D20')
    fireEvent.click(screen.getByTestId('dice-entry-picker-trigger'))
    expect(screen.getByRole('button', { name: 'Lucky D20 is already pinned to another entry' })).toBeDisabled()
  })

  it('keeps every owned die while a longer count is typed over one die', () => {
    const [steel, jade, bone] = ['Steel d20', 'Jade d20', 'Bone d20'].map(name => addNamedDie(name, 'd20'))
    const { onSave } = renderBuilder({ initialRoll: rollWithSources([steel, jade, bone].map(die => createSpecificDieRollSource(die.id))) })
    tap('Select 3d20')
    press('1')
    expect(screen.getByRole('alert')).toHaveTextContent('Removed from this roll: Jade d20, Bone d20')
    press('2')
    expect(screen.queryByRole('alert')).toBeNull()
    commit()
    const [entry] = onSave.mock.calls[0][0].dice
    expect(entry.quantity).toBe(12)
    expect(getSpecificDieIds(entry)).toEqual([steel.id, jade.id, bone.id])
  })

  it('still says which owned dice are gone when a later digit brings only some back', () => {
    const dice = Array.from({ length: 12 }, (_, i) => addNamedDie(`Lucky ${i + 1}`, 'd20'))
    renderBuilder({ initialRoll: rollWithSources(dice.map(die => createSpecificDieRollSource(die.id)), { quantity: 12 }) })
    tap('Select 12d20')
    press('1', '0')
    expect(screen.getByRole('alert')).toHaveTextContent('Removed from this roll: Lucky 11, Lucky 12')
  })

  it('gives up generic dice before owned dice when the count shrinks', () => {
    const steel = addNamedDie('Steel d20', 'd20')
    const { onSave } = renderBuilder({
      initialRoll: rollWithSources([createSpecificDieRollSource(steel.id), createAnonymousRollSource(4)], { quantity: 5 }),
    })
    tap('Select 5d20')
    press('2')
    expect(screen.queryByRole('alert')).toBeNull()
    commit()
    expect(onSave.mock.calls[0][0].dice[0].sources).toEqual([createSpecificDieRollSource(steel.id), createAnonymousRollSource(1)])
  })

  it('keeps the keep/drop policy when the count changes', () => {
    const { onSave } = renderBuilder({
      initialRoll: rollWithSources([createAnonymousRollSource(4)], { quantity: 2, rollCount: 4, keepMode: 'highest' }),
    })
    tap('Select 4d20 kh2')
    press('3')
    expect(screen.getByRole('button', { name: 'Select 3d20 kh2' })).toBeInTheDocument()
    commit()
    expect(onSave.mock.calls[0][0].dice[0]).toMatchObject({ rollCount: 3, quantity: 2, keepMode: 'highest' })
  })

  it('blocks a roll over the room dice capacity and explains why', () => {
    const { onSave } = renderBuilder()
    press('2', '0', 'D6', 'Add', '1', '1', 'D20')
    const error = screen.getByTestId('roll-capacity-error')
    expect(error).toHaveTextContent('Rolls are limited to 30 dice')
    expect(error).toHaveTextContent('This roll uses 31')
    const save = screen.getByRole('button', { name: 'Save roll' })
    expect(save).toBeDisabled()
    expect(save).toHaveAttribute('aria-describedby', error.id)
    // Announced politely, without a count that changes on every key.
    const live = screen.getByRole('dialog').querySelector('[aria-live="polite"]')!
    expect(live).toHaveTextContent('Rolls are limited to 30 dice')
    expect(live).not.toHaveTextContent('31')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    tap('One fewer die')
    expect(screen.queryByTestId('roll-capacity-error')).not.toBeInTheDocument()
    commit('Exactly thirty')
    expect(onSave).toHaveBeenCalledOnce()
  })

  it('blocks a roll that mixes counting successes with adding dice up', () => {
    const { onSave } = renderBuilder()
    press('D6', 'D20', 'Rules', 'Count successes ≥')
    expect(screen.getByTestId('roll-success-mode-error')).toHaveTextContent(/every entry, or on none of them/i)
    expect(screen.getByRole('button', { name: 'Save roll' })).toBeDisabled()
    press('Select 1d6', 'Count successes ≥')
    expect(screen.queryByTestId('roll-success-mode-error')).not.toBeInTheDocument()
    commit('Dice pool')
    expect(onSave.mock.calls[0][0].dice.map(die => die.countSuccesses)).toEqual([{ targetNumber: 5 }, { targetNumber: 19 }])
  })
})
