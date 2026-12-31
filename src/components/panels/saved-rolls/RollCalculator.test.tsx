import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { formatSavedRoll } from '../../../lib/diceHelpers'
import { useInventoryStore } from '../../../store/useInventoryStore'
import type { SavedRoll } from '../../../types/savedRolls'
import { RollBuilder } from './RollBuilder'

const start: SavedRoll = { id: '', name: '', createdAt: 0, flatBonus: 0,
  dice: [{ id: 'sword', type: 'd20', quantity: 1, perDieBonus: 0 }] }
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

function setup(initialRoll = start) {
  const onSave = vi.fn()
  const onRoll = vi.fn()
  const onCancel = vi.fn()
  render(<RollBuilder initialRoll={initialRoll} onSave={onSave} onCancel={onCancel} onRoll={onRoll} />)
  return { onSave, onRoll, onCancel }
}

beforeEach(() => useInventoryStore.getState().reset())

it('adds a bonus, groups it, multiplies, chooses a set and rolls without asking for a name', () => {
  const { onRoll, onSave } = setup()
  expect(screen.queryByRole('textbox')).toBeNull()
  tap('Add'); tap('Numbers'); tap('3'); tap('Select 1d20'); tap('Open bracket'); tap('Close bracket'); tap('Multiply'); tap('2')
  tap(/Choose dice for 1d20/); tap('Woodland'); tap('Done')
  tap('Roll now')
  const roll = onRoll.mock.calls[0][0]
  expect(formatSavedRoll(roll)).toBe('(1d20 + 3) × 2')
  expect(roll.dice[0].standardThemeId).toBe('sunlit-glade-cel')
  expect(onSave).not.toHaveBeenCalled()
})

it('puts focus back on the chooser when the dice picker closes', () => {
  setup()
  tap(/Choose dice for 1d20/); tap('Done')
  expect(screen.getByRole('button', { name: 'Choose dice for 1d20' })).toHaveFocus()
})

it('points the chooser at the last die by default and follows a tap on any other term', () => {
  setup()
  tap('Add 1 D6 die')
  const d6 = screen.getByRole('button', { name: 'Select 1d6' })
  const d20 = screen.getByRole('button', { name: 'Select 1d20' })
  expect(d6).toHaveAttribute('aria-current', 'true')
  expect(screen.getByRole('button', { name: 'Choose dice for 1d6' })).toHaveTextContent('Choose die')
  fireEvent.click(d20)
  expect(d6).not.toHaveAttribute('aria-current')
  expect(d20).toHaveAttribute('aria-current', 'true')
  tap('Choose dice for 1d20'); tap('Woodland'); tap('Done')
  expect(screen.getByRole('button', { name: 'Choose dice for 1d20' })).toHaveTextContent('Woodland d20')
})

it('requires a closed group, then asks for a name only on save', () => {
  const { onSave } = setup()
  tap('Subtract'); tap('Open bracket'); tap('Add 1 D6 die'); tap('Add'); tap('Numbers'); tap('2')
  expect(screen.getByRole('button', { name: 'Roll now' })).toBeDisabled()
  expect(screen.getByText(/Close the bracket/)).toBeInTheDocument()
  tap('Close bracket'); tap('Save roll')
  fireEvent.change(screen.getByLabelText('Roll name'), { target: { value: 'Counterattack' } })
  tap('Save roll')
  expect(onSave).toHaveBeenCalledOnce()
  expect(formatSavedRoll(onSave.mock.calls[0][0])).toBe('1d20 - (1d6 + 2)')
})

it('changes a number on an existing roll and can explicitly save a copy', () => {
  const { onSave } = setup({ ...start, name: 'Sneak', id: 'saved', flatBonus: 2 })
  tap('Edit number 2'); tap('5'); tap('Update roll'); tap('Save a copy')
  fireEvent.change(screen.getByLabelText('Roll name'), { target: { value: 'Sneak II' } })
  tap('Save roll')
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Sneak II', flatBonus: 5 }), true)
})

it('protects the original when closing a modified formula', () => {
  const { onSave, onCancel } = setup()
  tap('Add 1 D6 die'); tap('Close panel'); tap('Keep editing'); tap('Close panel'); tap('Discard changes')
  expect(onCancel).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
  expect(start.dice).toHaveLength(1)
})

it('shows an unavailable owned slot and lets the user pick a replacement', () => {
  const { onRoll } = setup({ ...start, dice: [{ ...start.dice[0], sources: [{ kind: 'specific', dieId: 'gone' }] }] })
  expect(screen.getByRole('button', { name: 'Roll now' })).toBeDisabled()
  tap(/Choose dice for 1d20/); tap(/Remove unavailable die/); tap('Dungeon'); tap('Done'); tap('Roll now')
  expect(onRoll.mock.calls[0][0].dice[0].standardThemeId).toBe('monster-dungeon')
})

it('rolls everything in a repeated bracket, typed the way it is written', () => {
  const { onRoll } = setup({ ...start, dice: [] })
  tap('Numbers'); tap('2'); tap('Open bracket'); tap('Dice'); tap('Add 1 D20 die'); tap('Add'); tap('Numbers'); tap('1'); tap('Close bracket')
  expect(screen.getByText('Range: 4 - 42')).toBeInTheDocument()
  tap('Roll now')
  const roll = onRoll.mock.calls[0][0]
  expect(formatSavedRoll(roll)).toBe('2(d20+1)')
  expect(roll.dice).toMatchObject([{ type: 'd20', quantity: 2, perDieBonus: 1 }])
})

it('clears everything in one tap and brings it back with undo', () => {
  setup({ ...start, flatBonus: 12 })
  tap('Backspace')
  expect(screen.getByRole('button', { name: 'Edit number 1' })).toBeInTheDocument()
  tap('Clear')
  expect(screen.getByText('Choose a die')).toBeInTheDocument()
  tap('Undo'); tap('Undo')
  expect(screen.getByRole('button', { name: 'Edit number 12' })).toBeInTheDocument()
})

it('offers only the keys on the page that is showing', () => {
  setup()
  expect(screen.queryByRole('button', { name: '7' })).toBeNull()
  tap('Numbers')
  expect(screen.getByRole('button', { name: '7' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Add 1 D6 die' })).toBeNull()
  tap('Rules')
  expect(screen.queryByRole('button', { name: 'Multiply' })).toBeNull()
  tap('Keep best')
  expect(screen.getByRole('button', { name: 'Select 2d20 kh1' })).toBeInTheDocument()
})

it('takes a whole formula from a keyboard on any page', () => {
  const { onRoll } = setup()
  for (const key of ['+', '1', '2', 'Backspace', '0']) fireEvent.keyDown(window, { key })
  tap('Roll now')
  expect(formatSavedRoll(onRoll.mock.calls[0][0])).toBe('1d20 + 10')
})
