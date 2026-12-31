import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useDiceStore, type RollSnapshot } from '../../store/useDiceStore'
import { HistoryPanel } from './HistoryPanel'

function roll(id: string): RollSnapshot {
  return {
    id, timestamp: 1700000000000, sum: 9,
    dice: [
      { diceId: 'top', type: 'd20', value: 15, settledAt: 1 },
      { diceId: 'lower', type: 'd6', value: 4, settledAt: 2 },
    ],
    calculation: { name: 'Counterattack', formula: '1d20 - (1d6 + 2)' },
  }
}

function history(...rollHistory: RollSnapshot[]) {
  act(() => useDiceStore.setState({ rollHistory }))
}

afterEach(() => history())

describe('Roll history', () => {
  it('shows the attributed raw faces of a peer separately from the formula used for my score', () => {
    history(roll('mine'), {
      ...roll('peer'), calculation: undefined, sum: 19,
      player: { id: 'peer', displayName: 'Sora', color: '#123456' },
    })
    render(<HistoryPanel isOpen onClose={() => {}} />)
    const [peer, mine] = screen.getAllByTestId('history-roll')
    expect(within(peer).getByText('Sora')).toBeInTheDocument()
    expect(within(peer).getByTestId('history-total')).toHaveTextContent('19')
    expect(within(peer).queryByText('Counterattack')).toBeNull()
    expect(within(mine).getByText('1d20 - (1d6 + 2)')).toBeInTheDocument()
    expect(within(mine).getByTestId('history-total')).toHaveTextContent('9')
  })

  it('clears only after confirmation and never carries that confirmation to a new throw', () => {
    history(roll('first'))
    render(<HistoryPanel isOpen onClose={() => {}} />)
    const clear = () => fireEvent.click(screen.getByRole('button', { name: 'Clear history' }))
    clear()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Counterattack')).toBeInTheDocument()
    clear()
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getByText('No rolls yet')).toBeInTheDocument()
    history(roll('second'))
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull()
    clear()
    history(roll('second'), roll('incoming'))
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull()
  })

  it('can still read the score of a stored roll with an invalid date', () => {
    history({ ...roll('old'), timestamp: Number.MAX_SAFE_INTEGER })
    render(<HistoryPanel isOpen onClose={() => {}} />)
    expect(screen.getByText('Counterattack')).toBeInTheDocument()
    expect(screen.queryByRole('time')).toBeNull()
  })
})
