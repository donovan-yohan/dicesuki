import { createContext, StrictMode, useContext } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineConfig } from '../../lib/multiplayerMessages'
import { ThemeContext } from '../../contexts/ThemeContext'
import { defaultTheme } from '../../themes/tokens'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { usePlayerIdentityStore } from '../../store/usePlayerIdentityStore'
import { clearPendingRoomSetup, consumePendingRoomSetup, setPendingRoomSetup } from '../../lib/roomCarry'
import { clearRoomSession, saveRoomSession } from '../../lib/roomSession'
import { MultiplayerRoom } from './MultiplayerRoom'
import { SoloRoomControls } from './SoloRoomControls'
import { RoomBrowser } from './RoomBrowser'

vi.mock('../Scene', () => ({ default: () => null }))

const fetchMock = vi.fn<typeof fetch>()
const opened = vi.fn()
const sent = vi.fn()
class Socket {
  static OPEN = 1
  readyState = Socket.OPEN
  send = sent
  constructor() { opened() }
  close() {}
}

const code = '-aB_7-'
const roomPath = `/room/${code}`
const response = (body: unknown = {}) => Response.json(body)
const health = () => response({ status: 'ok', instanceId: 'instance' })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

const Active = createContext(true)

function mount(mode: 'join' | 'create', initial = '/') {
  function Sheet() {
    return <SoloRoomControls active={useContext(Active)} onClose={vi.fn()} />
  }
  const router = createMemoryRouter([
    { path: '/', element: <Sheet /> },
    { path: '/rooms', element: <RoomBrowser /> },
    { path: '/room/:roomId', element: <MultiplayerRoom /> },
  ], { initialEntries: [initial] })
  function tree(active: boolean) {
    return (
      <StrictMode>
        <ThemeContext.Provider value={{ currentTheme: defaultTheme, setTheme: vi.fn(), availableThemes: [defaultTheme],
          ownedThemes: [defaultTheme.id], purchaseTheme: vi.fn() }}>
          <Active.Provider value={active}><RouterProvider router={router} /></Active.Provider>
        </ThemeContext.Provider>
      </StrictMode>
    )
  }
  const view = render(tree(true))
  if (mode === 'create') click('Create')
  return { router, close: () => view.rerender(tree(false)) }
}

describe('room entry through the real router and room store', () => {
  beforeEach(() => {
    localStorage.clear()
    clearPendingRoomSetup()
    useMultiplayerStore.getState().reset()
    usePlayerIdentityStore.setState({ displayName: 'Mika', color: '#123456' })
    opened.mockClear()
    sent.mockClear()
    vi.stubGlobal('WebSocket', Socket)
    vi.stubGlobal('fetch', fetchMock.mockReset())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('advances from a code to the missing name with the phone keyboard', () => {
    usePlayerIdentityStore.setState({ displayName: '' })
    mount('join')
    const input = screen.getByLabelText('Room code or invite link')
    fill('Room code or invite link', code)
    expect(input).toHaveAttribute('enterkeyhint', 'next')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByLabelText('Display name')).toHaveFocus()
    expect(fetchMock).not.toHaveBeenCalled()
    fill('Display name', 'Ember')
    expect(input).toHaveAttribute('enterkeyhint', 'go')
  })

  it('preflights only the parsed code, submits once and never replays sheet consent on Forward', async () => {
    fetchMock.mockResolvedValue(response())
    const { router } = mount('join')
    const input = screen.getByLabelText('Room code or invite link')
    expect(input).toHaveAttribute('autocapitalize', 'none')
    expect(input).toHaveAttribute('autocorrect', 'off')
    fill('Room code or invite link', `https://elsewhere.invalid${roomPath}`)
    click('Join room')
    expect(input).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent('six')
    expect(fetchMock).not.toHaveBeenCalled()
    fill('Room code or invite link', `${location.origin}${roomPath}?name=Other&theme=other`)
    fill('Display name', '  Kira  ')
    click('Mint')
    const submit = screen.getByRole('button', { name: 'Join room' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/rooms\/-aB_7-$/)
    expect(router.state.location).toMatchObject({ pathname: roomPath, search: '' })
    expect(useMultiplayerStore.getState().lastJoin).toMatchObject({ roomId: code, displayName: 'Kira', color: '#6CCFB3' })
    await act(async () => { useMultiplayerStore.getState().socket?.onopen?.(new Event('open')) })
    expect(sent).toHaveBeenCalledOnce()
    expect(JSON.parse(sent.mock.calls[0][0])).toMatchObject({ type: 'join', roomId: code, displayName: 'Kira', color: '#6CCFB3' })
    await act(() => router.navigate(-1))
    expect(useMultiplayerStore.getState().socket).toBeNull()
    clearRoomSession(code)
    await act(() => router.navigate(1))
    expect(screen.getByText(code)).toBeVisible()
    click('Change room')
    expect(screen.getByLabelText('Room code or invite link')).toHaveValue(code)
    expect(opened).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('keeps the solo table and identity on 404 and retries without retyping', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(response())
    const { router } = mount('join')
    fill('Room code or invite link', code)
    fill('Display name', 'Jo')
    click('Gold')
    click('Join room')
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer available')
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByLabelText('Display name')).toHaveValue('Jo')
    expect(screen.getByRole('button', { name: 'Gold' })).toHaveAttribute('aria-pressed', 'true')
    click('Try Again')
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(useMultiplayerStore.getState().lastJoin).toMatchObject({ roomId: code, displayName: 'Jo' })
  })

  it('creates once and goes straight to socket admission carrying the theme and public choice', async () => {
    useMultiplayerStore.setState({ roomSettings: { version: 1, themeId: 'neon' } })
    fetchMock.mockResolvedValueOnce(health()).mockResolvedValueOnce(response({ roomId: code }))
    const { router } = mount('create')
    expect(screen.getByRole('button', { name: 'Unlisted' })).toHaveAttribute('aria-pressed', 'true')
    click('Public')
    fill('Public room name (optional)', 'Orbit')
    fill('Display name', 'Amy')
    fireEvent.click(screen.getByText(/^Table · Medium, 9:16/))
    fireEvent.click(screen.getByRole('radio', { name: 'Huge' }))
    fireEvent.click(screen.getByRole('radio', { name: '1:1' }))
    expect(screen.getByText(/^Table · Huge, 1:1/)).toBeInTheDocument()
    // Choosing a table for the new room leaves the solo one alone.
    expect(useMultiplayerStore.getState().engineConfig).toBeNull()
    const submit = screen.getByRole('button', { name: 'Create room' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(router.state.location).toMatchObject({ pathname: roomPath, search: '?theme=neon' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(useMultiplayerStore.getState().lastJoin).toMatchObject({ roomId: code, displayName: 'Amy', color: '#123456' })
    await act(async () => { useMultiplayerStore.getState().socket?.onopen?.(new Event('open')) })
    expect(sent).toHaveBeenCalledOnce()
    const store = useMultiplayerStore.getState()
    const settings = { version: 1, playerCap: 4 }
    act(() => store.handleServerMessage({
      type: 'room_state', roomId: code, hostId: 'host', players: [{ id: 'host', displayName: 'Amy', color: '#123456' }],
      dice: [], settings, config: { arenaHalfX: 4.5, arenaHalfZ: 8 } as EngineConfig,
    }))
    // Each update replaces the entire settings map on the server, not just its changed fields.
    const expected = { ...settings, themeId: 'neon', visibility: 'public', roomName: 'Orbit' }
    const updates = () => sent.mock.calls.map(([data]) => JSON.parse(data)).filter(msg => msg.type === 'update_settings')
    expect(updates()).toEqual([{ type: 'update_settings', settings: expected }])
    const tables = sent.mock.calls.map(([data]) => JSON.parse(data)).filter(msg => msg.type === 'set_arena')
    expect(tables).toHaveLength(1)
    expect(tables[0]).toMatchObject({ aspect: 1 })
    expect(tables[0].area).toBeCloseTo(144 * 1.6 ** 2)
    expect(consumePendingRoomSetup(code)).toBeNull()
    expect(useMultiplayerStore.getState().roomSettings).toEqual(settings)
    act(() => store.handleServerMessage({ type: 'settings_updated', settings: expected }))
    expect(useMultiplayerStore.getState().roomSettings).toEqual(expected)
    expect(updates()).toHaveLength(1)
  })

  it.each(['create', 'join'] as const)('drops a late %s response when the sheet closes', async mode => {
    let release!: (result: Response) => void
    const responsePromise = new Promise<Response>(resolve => { release = resolve })
    if (mode === 'create') fetchMock.mockResolvedValueOnce(health())
    fetchMock.mockReturnValueOnce(responsePromise)
    const { router, close } = mount(mode)
    if (mode === 'join') fill('Room code or invite link', code)
    click(mode === 'join' ? 'Join room' : 'Create room')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(mode === 'join' ? 1 : 2))
    close()
    if (mode === 'create') expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true)
    await act(async () => { release(response({ roomId: code })) })
    expect(router.state.location.pathname).toBe('/')
    expect(consumePendingRoomSetup(code)).toBeNull()
    expect(opened).not.toHaveBeenCalled()
  })

  it('browses without leaving solo and restores the join draft on browser Back', async () => {
    fetchMock.mockImplementation(async () => response({ rooms: [{ roomId: code, name: 'Orbit', playerCount: 1, themeId: null }], total: 1 }))
    const { router } = mount('join')
    fill('Room code or invite link', 'Za1_9-')
    fill('Display name', 'Sora')
    click('Gold')
    click('Browse public rooms')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Join Orbit' })).toBeVisible())
    expect(router.state.location.pathname).toBe('/')
    await act(() => router.navigate(-1))
    expect(screen.getByLabelText('Room code or invite link')).toHaveValue('Za1_9-')
    expect(screen.getByLabelText('Display name')).toHaveValue('Sora')
    expect(screen.getByRole('button', { name: 'Gold' })).toHaveAttribute('aria-pressed', 'true')
    click('Browse public rooms')
    fireEvent.click(await screen.findByRole('button', { name: 'Join Orbit' }))
    expect(await screen.findByLabelText('Room code or invite link')).toHaveValue(code)
    expect(screen.getByLabelText('Display name')).toHaveValue('Sora')
    expect(opened).not.toHaveBeenCalled()
    expect(router.state.location.pathname).toBe('/')
  })

  it('carries the name and color across when the player changes their mind about hosting', async () => {
    const { router } = mount('join')
    fill('Display name', 'Sora')
    click('Gold')
    click('Create')
    expect(screen.queryByLabelText('Room code or invite link')).toBeNull()
    expect(screen.getByLabelText('Display name')).toHaveValue('Sora')
    expect(screen.getByRole('button', { name: 'Gold' })).toHaveAttribute('aria-pressed', 'true')
    click('Join')
    expect(screen.getByLabelText('Display name')).toHaveValue('Sora')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(router.state.location.pathname).toBe('/')
  })

  it('drops a late create response when the player switches to joining instead', async () => {
    let release!: (result: Response) => void
    fetchMock.mockResolvedValueOnce(health()).mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve }))
    const { router } = mount('create')
    click('Create room')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    click('Join')
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true)
    await act(async () => { release(response({ roomId: code })) })
    expect(router.state.location.pathname).toBe('/')
    expect(opened).not.toHaveBeenCalled()
  })

  it('requires confirmation from public browsing, and drops pending preflight on browser Back', async () => {
    let release!: (result: Response) => void
    const check = new Promise<Response>(resolve => { release = resolve })
    fetchMock.mockImplementation(async url => String(url).includes('/api/rooms?')
      ? response({ rooms: [{ roomId: code, name: 'Orbit', playerCount: 1, themeId: null }], total: 1 }) : check)
    const { router } = mount('join', '/rooms')
    fireEvent.click(await screen.findByRole('button', { name: 'Join Orbit' }))
    expect(await screen.findByText(code)).toBeVisible()
    expect(screen.getByLabelText('Display name')).toHaveValue('Mika')
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes('/api/rooms?'))).toBe(true)
    click('Join room')
    await act(() => router.navigate(-1))
    await act(async () => { release(response()) })
    expect(router.state.location.pathname).toBe('/rooms')
    expect(opened).not.toHaveBeenCalled()
  })

  it('never treats a malformed creation response as a route and retries with the original fields', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(health()).mockResolvedValueOnce(response({ roomId: '../rooms' }))
      .mockResolvedValueOnce(health()).mockResolvedValueOnce(response({ roomId: code }))
    const { router } = mount('create')
    click('Public')
    fill('Public room name (optional)', 'Dawn')
    click('Create room')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create')
    log.mockRestore()
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByLabelText('Public room name (optional)')).toHaveValue('Dawn')
    expect(opened).not.toHaveBeenCalled()
    click('Try again')
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(consumePendingRoomSetup(code)).toMatchObject({ roomName: 'Dawn', visibility: 'public' })
  })

  it('keeps a cold link affirmative, hides server diagnostics and accepts a corrected destination', async () => {
    fetchMock.mockResolvedValue(response())
    const { router } = mount('join', `${roomPath}?name=Rin`)
    expect(screen.getByLabelText('Display name')).toHaveValue('Rin')
    expect(fetchMock).not.toHaveBeenCalled()
    click('Join room')
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    act(() => {
      useMultiplayerStore.getState().handleServerMessage({ type: 'error', code: 'UNKNOWN', message: 'ws://private:9000' })
    })
    log.mockRestore()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection failed')
    expect(screen.queryByText(/private:9000/)).toBeNull()
    expect(screen.getByLabelText('Display name')).toHaveValue('Rin')
    fill('Room code or invite link', '_a123_')
    expect(screen.queryByRole('alert')).toBeNull()
    click('Join room')
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(2))
    expect(router.state.location.pathname).toBe('/room/_a123_')
    expect(useMultiplayerStore.getState().lastJoin).toMatchObject({ roomId: '_a123_', displayName: 'Rin' })
    click('Back to solo')
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(useMultiplayerStore.getState().socket).toBeNull()
  })

  it('does not publish an abandoned setup or replay a URL theme when rejoining as host', async () => {
    setPendingRoomSetup({ roomId: code, dice: [], sourceArena: null, roomName: 'Old room', visibility: 'public' })
    fetchMock.mockResolvedValue(response())
    mount('join', `${roomPath}?theme=neon`)
    click('Join room')
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    await act(async () => { useMultiplayerStore.getState().socket?.onopen?.(new Event('open')) })
    act(() => useMultiplayerStore.getState().handleServerMessage({
      type: 'room_state', roomId: code, hostId: 'host', players: [{ id: 'host', displayName: 'Mika', color: '#123456' }],
      dice: [], settings: { version: 1, themeId: 'woodland', visibility: 'unlisted' },
      config: { arenaHalfX: 4.5, arenaHalfZ: 8 } as EngineConfig,
    }))
    expect(sent.mock.calls.map(([data]) => JSON.parse(data).type)).toEqual(['join'])
  })

  it('resumes exactly once in StrictMode without overwriting the remembered profile', async () => {
    saveRoomSession({ roomId: code, displayName: 'Prior seat', color: '#887766', reconnectToken: 'token-held-in-storage-only' })
    fetchMock.mockResolvedValue(response())
    mount('join', roomPath)
    await waitFor(() => expect(opened).toHaveBeenCalledOnce())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(useMultiplayerStore.getState().lastJoin).toMatchObject({ displayName: 'Prior seat', token: 'token-held-in-storage-only' })
    expect(usePlayerIdentityStore.getState().displayName).toBe('Mika')
  })
})
