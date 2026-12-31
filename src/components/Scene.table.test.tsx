import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CanvasProps } from '@react-three/fiber'
import { MemoryRouter } from 'react-router-dom'
import { PerspectiveCamera, type Camera, type Scene as World } from 'three'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeviceMotionProvider } from '../contexts/DeviceMotionProvider'
import { DiceBackendProvider } from '../contexts/DiceBackendProvider'
import { ThemeProvider } from '../contexts/ThemeProvider'
import { useMultiplayerDiceBackend } from '../hooks/useMultiplayerDiceBackend'
import { useAuthStore } from '../store/useAuthStore'
import { useDiceStore } from '../store/useDiceStore'
import { useDragStore } from '../store/useDragStore'
import { SOLO_WORKER_SERVER_URL, useMultiplayerStore, type MultiplayerDie } from '../store/useMultiplayerStore'
import { useSavedRollsStore } from '../store/useSavedRollsStore'
import { useUIStore } from '../store/useUIStore'
import Scene from './Scene'

// Keep the actual Three scene, camera and frame callbacks. Leave WebGL and
// loading texture/mesh assets to the browser journeys.
const paint = vi.hoisted(() => vi.fn<(_scene: World, _camera: Camera) => void>())
vi.mock('@react-three/fiber', async importOriginal => {
  const fiber = await importOriginal<typeof import('@react-three/fiber')>()
  const { useState } = await import('react')
  return { ...fiber, Canvas: function Canvas(props: CanvasProps) {
    const [camera] = useState(() => new PerspectiveCamera(40))
    return <fiber.Canvas {...props} camera={camera} frameloop="demand" gl={({ canvas }) => ({
      domElement: canvas, render: paint, setSize: vi.fn(), setPixelRatio: vi.fn(),
    })} />
  } }
})
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('./effects/WorldBloom', () => ({ WorldBloom: () => null }))
vi.mock('./multiplayer/MultiplayerArena', () => ({ MultiplayerArena: () => null }))
vi.mock('./multiplayer/MultiplayerDie', () => ({ MultiplayerDie: () => null }))
vi.mock('../lib/deviceDetection', () => ({ detectRenderDeviceTier: async () => 'mid' }))

const die: MultiplayerDie = {
  id: 'd', diceType: 'd20', ownerId: 'me', faceValue: 14, isRolling: false,
  position: [0, 1, 0], targetPosition: [0, 1, 0], prevPosition: [0, 1, 0],
  rotation: [0, 0, 0, 1], targetRotation: [0, 0, 0, 1], prevRotation: [0, 0, 0, 1],
}
const send = vi.fn()
const ready = vi.fn()
function Table({ invite = false }: { invite?: boolean }) {
  const backend = useMultiplayerDiceBackend()
  return <MemoryRouter><ThemeProvider><DeviceMotionProvider><DiceBackendProvider value={backend}>
    <Scene openInvite={invite} onReady={ready} />
  </DiceBackendProvider></DeviceMotionProvider></ThemeProvider></MemoryRouter>
}
function mountTable() {
  const view = render(<Table />)
  fireEvent(window, new Event('resize'))
  return view
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  localStorage.clear()
  useAuthStore.setState({ status: 'loading', user: null })
  useAuthStore.setState({ status: 'guest' })
  useUIStore.setState({ isUIVisible: true, viewRotation: 0, motionMode: false })
  useSavedRollsStore.setState({ savedRolls: [], deletedRolls: {}, currentlyEditing: null })
  useMultiplayerStore.getState().reset()
  useMultiplayerStore.setState({
    serverUrl: SOLO_WORKER_SERVER_URL, roomId: 'solo', connectionStatus: 'connected',
    socket: { send, close: vi.fn() } as unknown as WebSocket, localPlayerId: 'me',
    players: new Map([['me', { id: 'me', displayName: 'Rae', color: '#ff00ff' }]]), dice: new Map([['d', die]]),
  })
  useDiceStore.setState({ settledDice: new Map([['d', { diceId: 'd', type: 'd20', value: 14, settledAt: 1 }]]),
    rollingDice: new Set(), activeSavedRoll: null, rollNotice: null })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useMultiplayerStore.getState().reset()
  localStorage.clear()
})

it('keeps the box still behind the controls, gives the die tray back after an overlay, and releases drag handling on exit', async () => {
  const { unmount } = mountTable()
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
  const camera = paint.mock.calls.at(-1)![1]
  if (!(camera instanceof PerspectiveCamera)) throw new Error('Expected a perspective camera')
  const framed = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse)
  click('Manage Dice')
  click(/Add D6 to table/i)
  expect(JSON.parse(send.mock.calls[0][0]).dice[0]).toMatchObject({ diceType: 'd6' })
  click('Roll History')
  await waitFor(() => expect(screen.queryByTestId('dice-toolbar-rail')).toBeNull())
  click('Close panel')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(screen.getByTestId('dice-toolbar-rail')).toBeVisible())
  click('Manage Dice')
  click('Hide UI')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Roll dice' })).toBeNull())
  expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('14')
  click('Show UI')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Roll dice' })).toBeVisible())
  expect(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse)).toEqual(framed)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(useDragStore.getState().onDiceDelete).toBeDefined()
  unmount()
  expect(useDragStore.getState().onDiceDelete).toBeUndefined()
})

it('opens the calculator from a face, saves its die and bonus, and returns to the unchanged table', async () => {
  mountTable()
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByTestId('roll-grand-total'))
  click('Add'); click('Numbers'); click('4'); click('Save roll')
  fireEvent.change(screen.getByLabelText('Roll name'), { target: { value: 'Recovery' } })
  click('Save roll')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Roll Recovery' })).toBeVisible())
  click('Close panel')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('14')
  expect(useSavedRollsStore.getState().savedRolls).toMatchObject([{ name: 'Recovery', flatBonus: 4, dice: [{ type: 'd20' }] }])
  expect(send).not.toHaveBeenCalled()
  click('Saved rolls')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Roll Recovery' })).toBeVisible())
})

it('switches between joining and creating without unmounting the scene or throwing again', async () => {
  mountTable()
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
  click('Rooms')
  await waitFor(() => expect(screen.getByLabelText('Room code or invite link')).toBeVisible())
  click('Create')
  expect(screen.getByTestId('go-online-create')).toBeDisabled()
  act(() => useUIStore.getState().setUIVisible(false))
  click('Show UI')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByTestId('roll-grand-total')).toHaveTextContent('14')
  expect(ready).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it('explains a blocked sensor on a solo table instead of leaving Shake on and dead', async () => {
  vi.stubGlobal('DeviceMotionEvent', Object.assign(class extends Event {}, { requestPermission: async () => 'denied' }))
  vi.stubGlobal('DeviceOrientationEvent', Object.assign(class extends Event {}, { requestPermission: async () => 'denied' }))
  mountTable()
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
  expect(screen.queryByTestId('room-motion-hint')).toBeNull()
  click('Shake to roll')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Shake to roll' })).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByTestId('room-motion-hint')).toHaveTextContent(/blocked/i)
  click('Shake to roll')
  await waitFor(() => expect(screen.queryByTestId('room-motion-hint')).toBeNull())
})

it('keeps Shake within reach when the phone is turned on its side', async () => {
  vi.stubGlobal('innerWidth', 844)
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: media === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  mountTable()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Shake to roll' })).toBeVisible())
})
