import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeContext } from '../../contexts/ThemeContext'
import { useInventoryStore } from '../../store/useInventoryStore'
import { ICONLESS_THEME } from '../../test/themeFixtures'
import { THEME_REGISTRY } from '../../themes/registry'
import { defaultTheme, type Theme } from '../../themes/tokens'
import { TableHud, type TableHudProps } from './TableHud'
import { useMultiplayerStore, SOLO_WORKER_SERVER_URL } from '../../store/useMultiplayerStore'

function renderHud(overrides: Partial<TableHudProps> = {}, theme: Theme = defaultTheme) {
  const handlers = {
    onToggleUIVisibility: vi.fn(),
    onOpenDiceManager: vi.fn(),
    onOpenSavedRolls: vi.fn(),
    onOpenHistory: vi.fn(),
    onRoomAction: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenShop: vi.fn(),
    onRotateView: vi.fn(),
    onToggleMotion: vi.fn(),
    onRoll: vi.fn(),
    onStartRoll: vi.fn(),
    onAddDice: vi.fn(),
    onClearAllDice: vi.fn(),
    onOpenInventory: vi.fn(),
  }

  const props: TableHudProps = {
    isUIVisible: true,
    isOverlayOpen: false,
    hasMotion: true,
    motionMode: false,
    showShop: true,
    isDiceManagerOpen: false,
    canRoll: true,
    ...handlers,
    ...overrides,
  }

  const view = render(
    <ThemeContext.Provider
      value={{
        currentTheme: theme,
        setTheme: vi.fn(),
        availableThemes: [theme],
        ownedThemes: [theme.id],
        purchaseTheme: vi.fn(async () => true),
      }}
    >
      <TableHud {...props} />
    </ThemeContext.Provider>,
  )

  return { ...view, handlers, props }
}

describe('TableHud', () => {
  beforeEach(() => {
    useInventoryStore.setState({ dice: [] })
    useMultiplayerStore.getState().reset()
    useMultiplayerStore.setState({ serverUrl: SOLO_WORKER_SERVER_URL, roomId: 'solo', connectionStatus: 'connected' })
  })

  const button = (name: string) => screen.getByRole('button', { name })
  const openMenu = () => fireEvent.click(button('Table menu'))

  it('keeps rooms to one header button on a solo table', () => {
    const { handlers } = renderHud()
    expect(button('Rooms').closest('header')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /join|create|invite/i })).toBeNull()
    fireEvent.click(button('Rooms'))
    expect(handlers.onRoomAction.mock.calls).toEqual([['rooms']])
    expect(handlers.onRoll).not.toHaveBeenCalled()
  })

  it('shows the real code and room count, and opens the roster from them', () => {
    useMultiplayerStore.setState({
      serverUrl: 'ws://localhost', roomId: 'Ab-_1X', localPlayerId: 'p1', roomSettings: { version: 1, playerCap: 5 },
      players: new Map([['p1', { id: 'p1', displayName: 'A', color: '#eeeeee' }]]),
    })
    const { handlers } = renderHud()
    expect(screen.queryByRole('button', { name: 'Rooms' })).toBeNull()
    expect(screen.getByText('1/5')).toBeVisible()
    fireEvent.click(button('Players in room Ab-_1X, 1 of 5'))
    expect(handlers.onRoomAction.mock.calls).toEqual([['players']])
  })

  it('does not claim a live room during a reconnect', () => {
    useMultiplayerStore.setState({ serverUrl: 'ws://localhost', roomId: 'aB-_89', connectionStatus: 'connecting' })
    renderHud()
    expect(screen.getByText('Reconnecting…')).toBeVisible()
    expect(screen.queryByRole('button', { name: /rooms?/i })).toBeNull()
  })

  it('turns shake on and off from the dock, and says which it is', () => {
    const { handlers, unmount } = renderHud()
    expect(button('Shake to roll')).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button('Shake to roll'))
    expect(handlers.onToggleMotion).toHaveBeenCalledOnce()
    unmount()
    renderHud({ motionMode: true })
    expect(button('Shake to roll')).toHaveAttribute('aria-pressed', 'true')
  })

  it.each(THEME_REGISTRY)('draws every control it can with the icons of $id', theme => {
    renderHud({}, theme)
    openMenu()
    const { roll, dice, history, savedRolls, motion, profile, settings, shop, rotate, uiToggle } = theme.assets.icons
    const drawn = Array.from(document.querySelectorAll<HTMLElement>('[data-theme-icon]'), icon => icon.dataset.themeIcon)
    expect(drawn.sort()).toEqual([roll, dice, history, savedRolls, motion, profile, settings, shop, rotate, uiToggle].sort())
  })

  it('keeps the logo in the sidebar and off the table', async () => {
    renderHud()
    expect(screen.queryByRole('img', { name: 'Dicesuki' })).toBeNull()
    openMenu()
    expect(within(screen.getByRole('group', { name: 'Table options' })).getByRole('img', { name: 'Dicesuki' })).toBeVisible()
    openMenu()
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Dicesuki' })).toBeNull())
  })

  it('keeps the occasional controls and earned shop behind the menu without losing their actions', () => {
    const { handlers } = renderHud()
    expect(screen.queryByText('Settings')).toBeNull()
    for (const [label, action] of [
      ['Settings', handlers.onOpenSettings], ['Shop', handlers.onOpenShop], ['Inventory', handlers.onOpenInventory],
      ['Rotate view 90 degrees', handlers.onRotateView],
    ] as const) {
      openMenu()
      fireEvent.click(button(label))
      expect(action).toHaveBeenCalledOnce()
    }
  })

  it('does not expose the shop or motion on an ineligible desktop; Escape returns to the trigger', async () => {
    renderHud({ showShop: false, hasMotion: false }, ICONLESS_THEME)
    openMenu()
    expect(screen.queryByRole('button', { name: 'Shake to roll' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Shop' })).toBeNull()
    // Safari's Tab key skips buttons, so Escape can arrive with nothing focused.
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(button('Table menu')).toHaveFocus()
    expect(button('Table menu')).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('Settings')).toBeNull())
  })

  it('hides everything but the total and the way back in one tap', () => {
    const { handlers, unmount } = renderHud()
    fireEvent.click(button('Hide UI'))
    expect(handlers.onToggleUIVisibility).toHaveBeenCalledOnce()
    unmount()
    renderHud({ isUIVisible: false, isDiceManagerOpen: true, children: <output>14</output> })
    expect(screen.getByText('14')).toBeVisible()
    expect(screen.getAllByRole('button')).toEqual([button('Show UI')])
  })

  it('keeps a way back when hidden', () => {
    const { handlers } = renderHud({ isUIVisible: false })
    fireEvent.click(button('Show UI'))
    expect(handlers.onToggleUIVisibility).toHaveBeenCalledOnce()
  })

  it('yields the control surface and the dice rail to an overlay', () => {
    renderHud({ isOverlayOpen: true, isDiceManagerOpen: true })
    expect(screen.getByLabelText('Manage Dice').closest('[inert]')).toBeTruthy()
    expect(screen.queryByTestId('dice-toolbar-rail')).toBeNull()
  })

  it('opens the dice rail and hands its actions to the table', () => {
    const { handlers } = renderHud({ isDiceManagerOpen: true })
    expect(screen.getByTestId('dice-toolbar-rail')).toBeVisible()
    expect(screen.getByTestId('dice-toolbar-scroll')).toHaveClass('overflow-y-auto')
    fireEvent.click(button('Add D20 to table'))
    fireEvent.click(button('Clear all dice'))
    expect(handlers.onAddDice).toHaveBeenCalledWith('d20')
    expect(handlers.onClearAllDice).toHaveBeenCalledOnce()
  })
})
