import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAuthStore } from '../../store/useAuthStore'
import { useSavedRollsStore } from '../../store/useSavedRollsStore'
import { executeAdmittedRoll } from '../../lib/monsterManual/execution'
import { SavedRollsPanel } from './SavedRollsPanel'

vi.mock('../../contexts/DiceBackendContext', () => ({ useDiceBackend: () => ({}) }))
vi.mock('../../lib/monsterManual/execution', () => ({ quickActionState: () => 'ready', executeAdmittedRoll: vi.fn() }))

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const rolls = () => useSavedRollsStore.getState().savedRolls
const original = {
  id: 'mine', name: 'Parry', createdAt: 1, updatedAt: 4, flatBonus: 3,
  dice: [{ id: 'a', type: 'd20' as const, quantity: 1, perDieBonus: 0, standardThemeId: 'cyberpunk-cutline' }],
}

beforeEach(() => {
  localStorage.clear()
  useAuthStore.setState({ status: 'loading', user: null })
  useAuthStore.setState({ status: 'guest' })
  useSavedRollsStore.setState({ savedRolls: [original], deletedRolls: {} })
  vi.clearAllMocks()
})

it('opens an actual result, updates one entry and replays its chosen set after rehydration', async () => {
  render(<SavedRollsPanel isOpen result={original} onClose={vi.fn()} />)
  click('Edit number 3'); click('5'); click('Update roll'); click('Update roll')
  expect(rolls()).toMatchObject([{ id: 'mine', name: 'Parry', flatBonus: 5, dice: original.dice }])
  await act(async () => useSavedRollsStore.persist.rehydrate())
  await act(async () => { click('Roll Parry') })
  expect(vi.mocked(executeAdmittedRoll).mock.calls[0][0]).toMatchObject({ id: 'mine', flatBonus: 5, dice: original.dice })
})

it('does not let a stale result overwrite a newer edit, and offers a new save instead', () => {
  render(<SavedRollsPanel isOpen result={{ ...original, updatedAt: 1, flatBonus: 8 }} onClose={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Update roll' })).toBeNull()
  click('Save roll'); click('Save roll')
  expect(rolls()).toMatchObject([{ id: 'mine', flatBonus: 3 }, { flatBonus: 8 }])
})

it('keeps the draft if a concurrent deletion would turn Update into a no-op', () => {
  render(<SavedRollsPanel isOpen onClose={vi.fn()} />)
  click('Edit roll'); click('Update roll')
  act(() => useSavedRollsStore.getState().deleteRoll(original.id))
  click('Update roll')
  expect(screen.getByRole('alert')).toHaveTextContent(/save a copy/i)
  expect(rolls()).toEqual([])
  click('Save a copy'); click('Save roll')
  expect(rolls()).toHaveLength(1)
  expect(rolls()[0].id).not.toBe(original.id)
})

it.each(['edit', 'delete', 'same timestamp edit', 'rehydrated edit'] as const)('holds the draft after another tab’s %s and saves a separate copy', async kind => {
  render(<SavedRollsPanel isOpen onClose={vi.fn()} />)
  click('Edit roll'); click('Edit number 3'); click('5'); click('Update roll')
  const key = 'dicesuki-saved-rolls'
  const other = { ...original, id: 'other', name: 'Unrelated' }
  const latest = { ...original, name: 'Other tab', updatedAt: kind === 'same timestamp edit' ? 4 : 9 }
  const savedRolls = kind === 'delete' ? [other] : [latest, other]
  const deletedRolls = { [kind === 'delete' ? original.id : 'removed']: Date.now() }
  const bytes = JSON.stringify({ version: 2, state: { savedRolls, deletedRolls, currentlyEditing: null } })
  localStorage.setItem(key, bytes)
  if (kind === 'rehydrated edit') await act(async () => useSavedRollsStore.persist.rehydrate())
  click('Update roll')
  expect(localStorage.getItem(key)).toBe(bytes)
  expect(screen.getByRole('alert')).toHaveTextContent(/save a copy/i)
  expect(screen.getByLabelText('Roll name')).toHaveValue('Parry')
  click('Save a copy'); click('Save roll')
  const persisted = JSON.parse(localStorage.getItem(key)!).state
  expect(persisted.deletedRolls).toEqual(deletedRolls)
  expect(persisted.savedRolls).toMatchObject([...savedRolls, { flatBonus: 5 }])
  expect(rolls().at(-1)?.id).not.toBe(original.id)
  expect(rolls()).toEqual(persisted.savedRolls)
})

it('does not publish a failed save and can retry without producing a duplicate', () => {
  render(<SavedRollsPanel isOpen onClose={vi.fn()} />)
  click('New roll'); click('Add 1 D4 die'); click('Save roll')
  fireEvent.change(screen.getByLabelText('Roll name'), { target: { value: 'Luck' } })
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  try {
    click('Save roll')
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t save/i)
    expect(screen.getByLabelText('Roll name')).toHaveValue('Luck')
    expect(rolls()).toEqual([original])
  } finally { storage.mockRestore() }
  click('Save roll')
  expect(rolls().map(roll => roll.name)).toEqual(['Parry', 'Luck'])
})

it('offers explicit replacement instead of silently rolling a different die', async () => {
  useSavedRollsStore.setState({ savedRolls: [{ ...original, dice: [{ ...original.dice[0], sources: [{kind: 'specific', dieId: 'absent'}] }] }] })
  render(<SavedRollsPanel isOpen onClose={vi.fn()} />)
  await waitFor(() => expect(screen.getByText(/A d20 is unavailable/)).toBeVisible())
  expect(screen.getByRole('button', { name: 'Roll Parry' })).toBeDisabled()
  click('Edit roll')
  expect(screen.getByRole('button', { name: /Choose dice for 1d20/ })).toBeEnabled()
})
