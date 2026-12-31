import { footprint } from '../../lib/arenaPresets'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useEffect, useLayoutEffect, useState } from 'react'
import { isStaleSessionErrorCode, useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useAuthStore } from '../../store/useAuthStore'
import { useMultiplayerDiceBackend } from '../../hooks/useMultiplayerDiceBackend'
import { DiceBackendProvider } from '../../contexts/DiceBackendProvider'
import { useDiceStore } from '../../store/useDiceStore'
import { JoinRoomForm, RoomPage } from './RoomEntry'
import { clearEntry, readEntry, type Identity } from './roomAdmission'
import { parseRoomCode } from '../../lib/roomLinks'
import { getRoomServerConfig } from '../../lib/multiplayerServer'
import { setRoomName, setRoomThemeId, setVisibility } from '../../lib/multiplayerMessages'
import { consumePendingRoomSetup, fitCarriedDice } from '../../lib/roomCarry'
import Scene from '../Scene'
import { StartupGate, StartupSplash } from '../brand/StartupSplash'
import { loadRoomSession, saveRoomSession } from '../../lib/roomSession'

export function MultiplayerRoom() {
  const { roomId } = useParams<{ roomId: string }>()
  const location = useLocation()
  return <RoomRoute key={location.key} roomId={roomId ?? ''} state={location.state} />
}

function RoomRoute({ roomId, state }: { roomId: string; state: unknown }) {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const connectionStatus = useMultiplayerStore((s) => s.connectionStatus)
  const connectionError = useMultiplayerStore((s) => s.connectionError)
  const connectionErrorCode = useMultiplayerStore((s) => s.connectionErrorCode)
  const roomClosedNotice = useMultiplayerStore((s) => s.roomClosedNotice)
  const removedFromRoomNotice = useMultiplayerStore((s) => s.removedFromRoomNotice)
  const playerCount = useMultiplayerStore((s) => s.players.size)
  const localPlayerId = useMultiplayerStore((s) => s.localPlayerId)
  const engineConfig = useMultiplayerStore((s) => s.engineConfig)
  const diceCount = useMultiplayerStore((s) => s.dice.size)
  const isHost = useMultiplayerStore((s) => s.isHost)
  const connect = useMultiplayerStore((s) => s.connect)
  const detach = useMultiplayerStore((s) => s.detach)
  const reconnectNow = useMultiplayerStore((s) => s.reconnectNow)

  const authStatus = useAuthStore(s => s.status)
  const signOut = useAuthStore(s => s.signOut)
  const serverConfig = getRoomServerConfig()
  const [confirmed] = useState(() => readEntry(roomId, state))
  const [saved] = useState(() => {
    if (confirmed || parseRoomCode(roomId) !== roomId) return null
    const session = loadRoomSession(roomId)
    return session && { displayName: session.displayName, color: session.color }
  })
  const [attempt, setAttempt] = useState<Identity | null>(null)
  const initialThemeId = searchParams.get('theme')
  const initialName = searchParams.get('name')?.slice(0, 20)
  const multiplayerBackend = useMultiplayerDiceBackend()
  const roomIsReady = connectionStatus === 'connected' && localPlayerId !== null && engineConfig !== null

  // Release the outgoing socket before the next route opens its solo worker.
  useLayoutEffect(() => {
    useDiceStore.getState().reset()
    return () => {
      detach()
      useDiceStore.getState().reset()
    }
  }, [detach])

  useEffect(() => {
    if (!confirmed) return
    clearEntry(confirmed)
    // Wait out StrictMode's mount/cleanup replay before opening a socket.
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setAttempt(confirmed.identity)
      connect(roomId, confirmed.identity.displayName, confirmed.identity.color, serverConfig.wsUrl)
    })
    return () => { active = false }
  }, [confirmed, connect, roomId, serverConfig.wsUrl])

  // Browser timers can be heavily throttled while a phone is backgrounded.
  // Foreground/restore/network signals bypass pending backoff and retry now.
  useEffect(() => {
    const resumeIfNeeded = () => {
      const state = useMultiplayerStore.getState()
      if (document.visibilityState === 'visible' && state.connectionStatus !== 'connected'
        && state.lastJoin?.roomId === roomId) {
        reconnectNow()
      }
    }
    const persistActiveSession = () => {
      const replay = useMultiplayerStore.getState().lastJoin
      if (replay?.transport === 'websocket') {
        saveRoomSession({
          roomId: replay.roomId,
          displayName: replay.displayName,
          color: replay.color,
          reconnectToken: replay.token,
        })
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') persistActiveSession()
      else resumeIfNeeded()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', resumeIfNeeded)
    window.addEventListener('pagehide', persistActiveSession)
    window.addEventListener('online', resumeIfNeeded)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', resumeIfNeeded)
      window.removeEventListener('pagehide', persistActiveSession)
      window.removeEventListener('online', resumeIfNeeded)
    }
  }, [reconnectNow, roomId])

  // update_settings replaces the whole map. Apply the creator's choices
  // together, using the server's first settings as the base for unknown fields.
  useEffect(() => {
    if (confirmed?.source !== 'create' || !roomId || !roomIsReady || !attempt) return
    const store = useMultiplayerStore.getState()
    if (store.roomId !== roomId) return
    const setup = consumePendingRoomSetup(roomId)
    if (!setup || !store.isHost) return
    let settings = store.roomSettings
    if (initialThemeId) settings = setRoomThemeId(settings, initialThemeId)
    if (setup.visibility === 'public') {
      settings = setRoomName(setVisibility(settings, 'public'), setup.roomName)
    }
    if (settings !== store.roomSettings) store.updateSettings(settings)
    // Build the chosen table before any dice land on it, then scale the carried
    // layout to it so dice keep their relative arrangement instead of being
    // clamped onto the walls.
    if (setup.arena) store.setArena(setup.arena)
    const engine = store.engineConfig
    const destArena = setup.arena ? footprint(setup.arena) : engine ? { halfX: engine.arenaHalfX, halfZ: engine.arenaHalfZ } : null
    store.spawnCarriedDice(fitCarriedDice(setup.dice, setup.sourceArena, destArena))
  }, [confirmed, roomId, roomIsReady, attempt, initialThemeId])

  if (confirmed && !attempt) return <StartupSplash phase="multiplayer" />

  if (!attempt || connectionStatus === 'disconnected' || connectionStatus === 'error') {
    const needsSignIn = connectionErrorCode === 'AUTH_REQUIRED'
    let notice = null
    if (removedFromRoomNotice) {
      notice = <p className="ds-inset p-3" role="alert" data-testid="removed-from-room-notice">The host removed you from the room.</p>
    } else if (roomClosedNotice) {
      notice = <p className="ds-inset p-3" role="alert">Lost connection to the room. Try again or ask for a new invite.</p>
    } else if (attempt && isStaleSessionErrorCode(connectionErrorCode)) {
      notice = (
        <div className="ds-inset space-y-2 p-3" role="alert" data-testid="join-auth-notice">
          <p>{needsSignIn ? 'Sign in to join this room. Return to solo to sign in.' : 'Your session has expired. Sign out and sign back in from the solo table.'}</p>
          {!needsSignIn && authStatus === 'authenticated' && (
            <button type="button" className="ds-button ds-outline" data-testid="join-auth-sign-out" onClick={() => void signOut()}>Sign out</button>
          )}
        </div>
      )
    } else if (attempt && (connectionError || connectionStatus === 'error')) {
      notice = (
        <p className="ds-inset p-3" role="alert" data-testid="join-connection-notice">
          <strong>Connection failed.</strong> {joinError(connectionErrorCode, connectionError)}
        </p>
      )
    }
    return (
      <RoomPage title="Join room">
        <JoinRoomForm roomId={roomId} initial={attempt ?? saved ?? (initialName ? { displayName: initialName } : undefined)}
          resume={Boolean(saved && !attempt)} notice={notice}
          onJoin={identity => {
            if (connectionStatus === 'error') detach()
            setAttempt(identity)
            connect(roomId, identity.displayName, identity.color, serverConfig.wsUrl)
          }} />
      </RoomPage>
    )
  }

  // Keep the branded loader up through the join round-trip. A live WebSocket is
  // not enough: `localPlayerId` arrives with room_state after the socket opens.
  if (connectionStatus === 'connecting' || (connectionStatus === 'connected' && !roomIsReady)) {
    return (
      <>
        <StartupSplash phase={connectionStatus === 'connecting' ? 'multiplayer' : 'room'} />
        <div className="ds-page fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[1001] flex justify-center">
          <button className="ds-button ds-outline" onClick={() => navigate('/', { replace: true })}>Back to solo</button>
        </div>
      </>
    )
  }

  // Connected — render the unified Scene with multiplayer backend
  return (
    <div
      data-testid="multiplayer-room"
      data-connection-status={connectionStatus}
      data-player-count={playerCount}
      data-local-player-ready={localPlayerId ? 'true' : 'false'}
      data-engine-ready={engineConfig ? 'true' : 'false'}
      data-dice-count={diceCount}
      style={{ width: '100vw', height: '100dvh', position: 'relative', overflow: 'hidden' }}
    >
      <StartupGate ready={roomIsReady} phase="room">
        {(onContentReady) => (
          <DiceBackendProvider value={multiplayerBackend}>
            <Scene
              onReady={onContentReady}
              openInvite={confirmed?.source === 'create' && isHost && confirmed.identity === attempt}
              onLeaveRoom={() => navigate('/', { replace: true })}
            />
          </DiceBackendProvider>
        )}
      </StartupGate>
    </div>
  )
}

function joinError(code: string | null, message: string | null) {
  switch (code) {
    case 'ROOM_FULL': {
      const count = /^Room is full \((\d{1,3}\/\d{1,3}) players\)$/.exec(message ?? '')?.[1]
      return count ? `Room is full (${count} players).` : 'Room is full. Try again when a seat opens.'
    }
    case 'ROOM_NOT_FOUND': return 'This room is no longer available. Check the code.'
    case 'INVALID_NAME': return 'Choose a display name with 1 to 20 characters.'
    case 'RECONNECT_UNAUTHORIZED': return 'Your seat expired. Join again to take a new seat.'
    default: return 'Check your connection and try again.'
  }
}
