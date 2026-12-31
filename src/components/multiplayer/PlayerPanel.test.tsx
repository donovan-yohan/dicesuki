import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeContext } from '../../contexts/ThemeContext'
import type { EngineConfig, PlayerInfo } from '../../lib/multiplayerMessages'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { defaultTheme } from '../../themes/tokens'
import { PlayerPanel } from './PlayerPanel'
import { connectionIndicator } from './connectionIndicator'

const player = (id: string, name: string, color = '#8B5CF6'): PlayerInfo => ({
  id,
  displayName: name,
  color,
})

function setRoster(players: PlayerInfo[], opts: {
  localPlayerId: string | null
  hostId: string | null
}) {
  const map = new Map<string, PlayerInfo>()
  for (const p of players) map.set(p.id, p)
  useMultiplayerStore.setState({
    players: map,
    localPlayerId: opts.localPlayerId,
    hostId: opts.hostId,
    roomId: 'ROOM42',
    connectionStatus: 'connected',
  })
}

function renderPanel(view: 'players' | 'invite' = 'players', onClose = vi.fn(), onLeave = vi.fn()) {
  return render(
    <ThemeContext.Provider
      value={{
        currentTheme: defaultTheme,
        setTheme: vi.fn(),
        availableThemes: [defaultTheme],
        ownedThemes: [defaultTheme.id],
        purchaseTheme: vi.fn(async () => true),
      }}
    >
      <PlayerPanel isOpen view={view} onClose={onClose} onLeave={onLeave} />
    </ThemeContext.Provider>,
  )
}

beforeEach(() => useMultiplayerStore.getState().reset())
afterEach(() => {
  cleanup()
  useMultiplayerStore.getState().reset()
})

function openSettings() {
  fireEvent.click(screen.getByRole('button', { name: /^(Host|Room) settings$/ }))
}

describe('connectionIndicator', () => {
  it('maps each status to a distinct label', () => {
    expect(connectionIndicator('connected').label).toBe('Connected')
    expect(connectionIndicator('connecting').label).toBe('Connecting')
    expect(connectionIndicator('error').label).toBe('Connection error')
    expect(connectionIndicator('disconnected').label).toBe('Disconnected')
  })
})

describe('PlayerPanel roster', () => {
  it('lists every player with name, host badge, and a You tag for the local player', () => {
    // Arrange
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })

    // Act
    renderPanel()

    // Assert
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('Bob')).toBeInTheDocument()
    expect(screen.getByText('(You)')).toBeInTheDocument()
    // Host badge is announced on Alice's row via aria-label
    expect(
      screen.getByRole('button', { name: /filter by alice, host/i }),
    ).toBeInTheDocument()
    // Host label appears exactly once
    expect(screen.getAllByLabelText('Host')).toHaveLength(1)
  })

  it('renders a connection indicator for each player', () => {
    // Arrange
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })

    // Act
    renderPanel()

    // Assert: both players show a Connected dot
    expect(screen.getAllByLabelText('Connected')).toHaveLength(2)
  })

  it('toggles the player filter when a roster row is clicked', () => {
    // Arrange
    setRoster([player('a', 'Alice')], { localPlayerId: 'a', hostId: 'a' })
    const close = vi.fn()
    renderPanel('players', close)
    fireEvent.click(screen.getByRole('button', { name: /filter by alice/i }))
    expect(close).toHaveBeenCalledOnce()

    // Assert
    expect(useMultiplayerStore.getState().selectedPlayerId).toBe('a')

    // Act again: clicking the same row clears the filter
    fireEvent.click(screen.getByRole('button', { name: /filter by alice/i }))
    expect(useMultiplayerStore.getState().selectedPlayerId).toBeNull()
  })

  it('shows held-seat presence and lets only the host remove a remote player', () => {
    const send = vi.fn()
    setRoster([
      player('a', 'Alice'),
      { ...player('b', 'Bob'), connected: false },
    ], { localPlayerId: 'a', hostId: 'a' })
    useMultiplayerStore.setState({
      isHost: true,
      socket: { send, close: vi.fn() } as never,
    })
    renderPanel()

    expect(screen.getByText('Disconnected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Manage Alice' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage Bob' }))
    fireEvent.click(screen.getByTestId('remove-player-b'))
    expect(JSON.parse(send.mock.calls[0][0])).toEqual({ type: 'remove_player', playerId: 'b' })
    expect(screen.queryByTestId('remove-player-a')).not.toBeInTheDocument()
  })
})

describe('PlayerPanel motion control', () => {
  it('lets the host pick a motion mode and sends it to the server', () => {
    // Arrange: local player is the host with a connected socket.
    const send = vi.fn()
    setRoster([player('a', 'Alice')], { localPlayerId: 'a', hostId: 'a' })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1 },
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()
    openSettings()

    // Act: choose the whole-room policy.
    fireEvent.click(screen.getByRole('radio', { name: /whole room/i }))

    // Assert
    expect(send).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload).toEqual({
      type: 'update_settings',
      settings: { version: 1, motionControl: 'room' },
    })
  })

  it('shows the current mode read-only for non-hosts', () => {
    // Arrange: local player is not the host.
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })
    useMultiplayerStore.setState({
      isHost: false,
      roomSettings: { version: 1, motionControl: 'off' },
    })
    renderPanel()
    openSettings()

    // Assert: the active option reflects the current mode and controls are disabled.
    const off = screen.getByRole('radio', { name: /^off$/i })
    expect(off).toHaveAttribute('aria-checked', 'true')
    expect(off).toBeDisabled()
    expect(screen.getByRole('radio', { name: /whole room/i })).toBeDisabled()
  })

  it('gives the host a Fit-my-screen arena button that sends the window aspect', () => {
    // Arrange: local player is the host with a connected socket.
    const send = vi.fn()
    setRoster([player('a', 'Alice')], { localPlayerId: 'a', hostId: 'a' })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1 },
      engineConfig: { arenaHalfX: 4.5, arenaHalfZ: 8 } as EngineConfig,
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()
    openSettings()

    // Act: fit the shared arena to the host's browser window (ADR 009 auto preset).
    fireEvent.click(screen.getByTestId('arena-preset-fit'))

    // Assert: a set_arena with a positive aspect went to the server.
    expect(send).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload.type).toBe('set_arena')
    expect(typeof payload.aspect).toBe('number')
    expect(payload.aspect).toBeGreaterThan(0)
  })

  it('shows the Fit-my-screen arena button disabled for non-hosts', () => {
    // Arrange: local player is not the host.
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })
    useMultiplayerStore.setState({ isHost: false, roomSettings: { version: 1 }, engineConfig: { arenaHalfX: 4.5, arenaHalfZ: 8 } as EngineConfig })
    renderPanel()
    openSettings()

    // Assert: the auto/fit control is present but read-only for non-hosts.
    expect(screen.getByTestId('arena-preset-fit')).toBeDisabled()
  })
})

describe('PlayerPanel delegated roller', () => {
  it('lets the host hand the dice to a player and sends it to the server', () => {
    // Arrange
    const send = vi.fn()
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'a',
      hostId: 'a',
    })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1 },
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()

    fireEvent.click(screen.getByRole('button', { name: 'Manage Bob' }))
    // Act: give Bob the dice.
    fireEvent.click(screen.getByRole('button', { name: /make bob the roller/i }))

    // Assert
    expect(send).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload).toEqual({
      type: 'update_settings',
      settings: { version: 1, roller: 'b' },
    })
  })

  it('shows who holds the dice and lets the host revoke', () => {
    // Arrange: Bob is already the roller.
    const send = vi.fn()
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'a',
      hostId: 'a',
    })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1, roller: 'b' },
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()

    // Assert: everyone sees a single "rolling" badge (on Bob's row).
    expect(screen.getByLabelText('Rolling for the table')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Manage Bob' }))
    // Act: host revokes via Bob's now-active toggle.
    fireEvent.click(screen.getByRole('button', { name: /revoke roller from bob/i }))

    // Assert: revocation clears the roller field.
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload).toEqual({ type: 'update_settings', settings: { version: 1 } })
  })

  it('shows the roller badge to non-hosts but no assignment controls', () => {
    // Arrange: local player is not the host; Alice holds the dice.
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })
    useMultiplayerStore.setState({
      isHost: false,
      roomSettings: { version: 1, roller: 'a' },
    })
    renderPanel()

    // Assert: the badge is visible, but non-hosts get no assign/revoke buttons.
    expect(screen.getByLabelText('Rolling for the table')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /make .* the roller/i }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /revoke roller/i }),
    ).not.toBeInTheDocument()
  })
})

describe('PlayerPanel room theme', () => {
  it('lets the host pick a shared room theme and sends it to the server', () => {
    // Arrange
    const send = vi.fn()
    setRoster([player('a', 'Alice')], { localPlayerId: 'a', hostId: 'a' })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1 },
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()
    openSettings()

    // Act: host selects the current cyberpunk world preview card.
    fireEvent.click(screen.getByTestId('room-theme-card-cyberpunk-cutline'))

    // Assert: the choice goes out as a host settings mutation.
    expect(send).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload).toEqual({
      type: 'update_settings',
      settings: { version: 1, themeId: 'cyberpunk-cutline' },
    })
  })

  it('reflects the active room theme and clears back to per-player', () => {
    const send = vi.fn()
    setRoster([player('a', 'Alice')], { localPlayerId: 'a', hostId: 'a' })
    useMultiplayerStore.setState({
      isHost: true,
      roomSettings: { version: 1, themeId: 'fantasy-earth' },
      socket: { send } as unknown as WebSocket,
    })
    renderPanel()
    openSettings()

    // The legacy room selection marks its current world without a settings write.
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByTestId('room-theme-card-sunlit-glade-cel')).toHaveAttribute(
      'aria-checked',
      'true',
    )

    // Act: clear back to "each player's own".
    fireEvent.click(screen.getByTestId('room-theme-card-none'))
    const payload = JSON.parse(send.mock.calls[0][0])
    expect(payload).toEqual({ type: 'update_settings', settings: { version: 1 } })
  })

  it('disables the theme selector for non-hosts', () => {
    setRoster([player('a', 'Alice'), player('b', 'Bob')], {
      localPlayerId: 'b',
      hostId: 'a',
    })
    useMultiplayerStore.setState({
      isHost: false,
      roomSettings: { version: 1, themeId: 'neon-cyber-city' },
    })
    renderPanel()
    openSettings()

    const card = screen.getByTestId('room-theme-card-cyberpunk-cutline') as HTMLButtonElement
    expect(card.disabled).toBe(true)
    // Non-hosts still see the room's current theme reflected.
    expect(card).toHaveAttribute('aria-checked', 'true')
  })
})

describe('Room sheet', () => {
  beforeEach(() => {
    setRoster([player('b', 'Bob'), player('a', 'Alice')], { localPlayerId: 'b', hostId: 'a' })
    useMultiplayerStore.setState({ roomId: 'M7a_2K', roomSettings: { version: 1, playerCap: 4 } })
  })

  it('opens Invite directly and moves focus between views in one dialog', () => {
    renderPanel('invite')
    expect(screen.getByRole('dialog', { name: 'Invite players' })).toHaveTextContent('M7a_2K')
    fireEvent.click(screen.getByRole('button', { name: /Players · 2 of 4/ }))
    expect(screen.getByRole('dialog', { name: 'Players' })).toBeInTheDocument()
    const invite = screen.getByRole('button', { name: 'Invite' })
    expect(invite).toHaveFocus()
    expect(screen.getAllByRole('button', { name: /Filter by/ })[0]).toHaveTextContent('Alice')
    expect(screen.queryByRole('button', { name: /Manage/ })).toBeNull()
    fireEvent.click(invite)
    expect(screen.getByRole('button', { name: 'Copy link' })).toHaveFocus()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('updates occupancy and hides stale invitations on connection loss', () => {
    renderPanel('invite')
    act(() => useMultiplayerStore.setState({ players: new Map([['b', player('b', 'Bob')]]) }))
    expect(screen.getByText(/Players · 1 of 4/)).toBeInTheDocument()
    act(() => useMultiplayerStore.setState({ connectionStatus: 'connecting' }))
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting')
    expect(screen.queryByText(/1 of 4/)).toBeNull()
    expect(screen.queryByText('Copy link')).toBeNull()
  })

  it('waits for confirmed public visibility before offering a room name', () => {
    const send = vi.fn()
    useMultiplayerStore.setState({ hostId: 'b', isHost: true, socket: { send } as unknown as WebSocket })
    renderPanel()
    expect(screen.queryByRole('radio')).toBeNull()
    openSettings()
    expect(screen.getByRole('radio', { name: 'Unlisted' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Public' }))
    const settings = { version: 1, playerCap: 4, visibility: 'public' }
    expect(JSON.parse(send.mock.calls[0][0])).toEqual({ type: 'update_settings', settings })
    expect(screen.queryByLabelText('Public room name')).toBeNull()
    act(() => useMultiplayerStore.setState({ roomSettings: settings }))
    const input = screen.getByLabelText('Public room name')
    fireEvent.change(input, { target: { value: ' Friday night ' } })
    expect(send).toHaveBeenCalledOnce()
    fireEvent.blur(input)
    expect(JSON.parse(send.mock.calls[1][0]).settings).toEqual({ ...settings, roomName: 'Friday night' })
  })

  it('releases the seat and clears the session before returning to solo', () => {
    const send = vi.fn()
    const close = vi.fn()
    const onLeave = vi.fn(() => expect(useMultiplayerStore.getState().roomId).toBeNull())
    useMultiplayerStore.setState({ socket: { send, close } as unknown as WebSocket })
    renderPanel('players', vi.fn(), onLeave)
    fireEvent.click(screen.getByRole('button', { name: 'Leave room' }))
    expect(JSON.parse(send.mock.calls[0][0])).toEqual({ type: 'leave' })
    expect(close).toHaveBeenCalledOnce()
    expect(onLeave).toHaveBeenCalledOnce()
  })
})
