import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { EngineConfig } from '../../lib/multiplayerMessages'
import { SOLO_WORKER_SERVER_URL, useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useUIStore } from '../../store/useUIStore'
import { RoomSizeControl, TableSizeSetting } from './RoomSizeControl'

const send = vi.fn()
const sent = () => send.mock.calls.map(([data]) => JSON.parse(data))

function table(arenaHalfX: number, arenaHalfZ: number, state = {}) {
  useMultiplayerStore.setState({
    connectionStatus: 'connected', socket: { send } as unknown as WebSocket, isHost: true,
    engineConfig: { arenaHalfX, arenaHalfZ } as EngineConfig, ...state,
  })
}

beforeEach(() => {
  send.mockClear()
  useMultiplayerStore.getState().reset()
  useUIStore.getState().setTableSize('medium')
})
afterEach(() => useMultiplayerStore.getState().reset())

describe('RoomSizeControl', () => {
  it('shows the room as it is, and changes size without touching shape or the other way round', () => {
    table(6, 6)
    render(<RoomSizeControl />)
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '1:1' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: 'Huge' }))
    fireEvent.click(screen.getByRole('radio', { name: '16:9' }))
    const [size, shape] = sent()
    expect(size).toMatchObject({ type: 'set_arena', aspect: 1 })
    expect(size.area).toBeCloseTo(144 * 1.6 ** 2)
    expect(shape).toEqual({ type: 'set_arena', aspect: 16 / 9, area: 144 })
    // Nothing is saved to this device: the table belongs to the room.
    expect(useUIStore.getState().tableSize).toBe('medium')
  })

  it('is read-only for guests', () => {
    table(9.6, 9.6, { isHost: false })
    render(<RoomSizeControl disabled />)
    expect(screen.getByRole('radio', { name: 'Huge' })).toBeChecked()
    for (const option of screen.getAllByRole('radio')) expect(option).toBeDisabled()
  })
})

describe('TableSizeSetting', () => {
  it('resizes a solo table to this screen and remembers it', () => {
    table(6, 5, { serverUrl: SOLO_WORKER_SERVER_URL })
    render(<TableSizeSetting />)
    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))
    const [{ aspect, area }] = sent()
    expect(aspect).toBeCloseTo(window.innerWidth / window.innerHeight)
    expect(area).toBeGreaterThan(144)
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked()
    expect(localStorage.getItem('tableSize')).toBe('large')
  })

  it('lets a host change the shared table, and stays out of a guest\'s settings', () => {
    table(4.5, 8, { serverUrl: 'wss://rooms.test' })
    const { unmount } = render(<TableSizeSetting />)
    expect(screen.getByText('Changes the table for everyone.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
    expect(sent()[0]).toMatchObject({ type: 'set_arena', aspect: 4.5 / 8 })
    expect(localStorage.getItem('tableSize')).toBe('medium')
    unmount()

    useMultiplayerStore.setState({ isHost: false })
    render(<TableSizeSetting />)
    expect(screen.queryByRole('radio')).toBeNull()
  })
})
