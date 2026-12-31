import { create } from 'zustand'
import type { DiceShape } from '../lib/geometries'
import type {
  ClientMessage,
  ServerMessage,
  PlayerInfo,
  DiceState,
  DicePresentationMetadata,
  RoomSettings,
  VelocityHistoryEntry,
  MotionControl,
  EngineConfig,
} from '../lib/multiplayerMessages'
import {
  getMotionControl,
  setMotionControl as withMotionControl,
  setRoller as withRoller,
  setRoomThemeId as withRoomTheme,
  setVisibility as withVisibility,
  setRoomName as withRoomName,
} from '../lib/multiplayerMessages'
import type { RoomVisibility } from '../lib/multiplayerMessages'
import type { CarriedDie } from '../lib/roomCarry'
import { MOTION_FIELD_SEND_THROTTLE_MS } from '../config/physicsConfig'
import { getWsServerUrl } from '../lib/multiplayerServer'
import { createWorkerRoomTransport } from '../lib/workerRoomTransport'
import { soloTable, type ArenaRequest } from '../lib/arenaPresets'
import { triggerCollisionFeedback } from '../lib/collisionFeedback'
import { percentileSumCorrection } from '../lib/percentileRolls'
import { aggregateSavedRollPlan, facesFromSettled } from '../lib/savedRollPlan'
import { snapshotCalculation, useDiceStore } from './useDiceStore'
import { useUIStore } from './useUIStore'
import {
  clearRoomSession,
  loadRoomSession,
  mintReconnectToken,
  saveRoomSession,
} from '../lib/roomSession'
import { getSupabaseClient } from '../lib/supabaseClient'

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'

/**
 * Which transport a room connection runs over. `'websocket'` reaches the public
 * multiplayer server over the network; `'worker'` reaches the in-browser WASM
 * room worker over `postMessage` (solo). Both speak the identical JSON room
 * protocol, so every action below (join, spawn, roll, snapshots, settle,
 * settings, drag, motion) is transport-agnostic — only the socket object differs
 * (issue #114, epic #111).
 */
export type RoomTransportKind = 'websocket' | 'worker'

/** Sentinel `serverUrl` recorded for solo (worker-backed) connections. */
export const SOLO_WORKER_SERVER_URL = 'worker://solo'

/**
 * The `WebSocket`-shaped slice the store depends on, satisfied by both a real
 * `WebSocket` (public multiplayer) and the {@link WorkerRoomTransport} (solo).
 * Narrowing to this interface is what makes the connection layer
 * transport-agnostic.
 */
export interface RoomSocket {
  send(data: string): void
  close(): void
  readonly readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: Event) => void) | null
  onclose: ((event: CloseEvent) => void) | null
}

/**
 * Build the room socket for a connection. Public multiplayer opens a real
 * `WebSocket`; solo constructs a {@link WorkerRoomTransport} over the WASM room
 * worker. Both are `WebSocket`-shaped ({@link RoomSocket}), so the rest of the
 * connection logic is identical regardless of transport.
 */
function createRoomSocket(
  transport: RoomTransportKind,
  params: { roomId: string; serverUrl: string },
): RoomSocket {
  if (transport === 'worker') {
    // The box has the shape of the screen at startup. Later window changes and
    // rotations move only the camera (ADR-008); choosing a table size sends set_arena.
    const arena = typeof window !== 'undefined' ? soloTable(useUIStore.getState().tableSize, window.innerWidth, window.innerHeight) : undefined
    return createWorkerRoomTransport(params.roomId, arena?.width, arena?.depth)
  }
  return new WebSocket(`${params.serverUrl}/ws/${params.roomId}`)
}

export interface MultiplayerDie {
  id: string
  ownerId: string
  diceType: DiceShape
  presentation?: DicePresentationMetadata
  // Current rendered position (interpolated)
  position: [number, number, number]
  rotation: [number, number, number, number]
  // Target position (from latest snapshot)
  targetPosition: [number, number, number]
  targetRotation: [number, number, number, number]
  // Previous position (for interpolation)
  prevPosition: [number, number, number]
  prevRotation: [number, number, number, number]
  // State
  isRolling: boolean
  faceValue: number | null
}

interface MultiplayerState {
  // Connection
  connectionStatus: ConnectionStatus
  socket: RoomSocket | null
  serverUrl: string
  connectionError: string | null
  /**
   * Machine-readable code of the server `error` that failed the join, when the
   * failure came from the room protocol rather than the transport. Lets the join
   * surface pick specific copy (e.g. a stale Supabase session) instead of the
   * generic "Connection failed" banner. `null` for transport-level failures.
   */
  connectionErrorCode: string | null
  roomActionError: { code: string; message: string } | null

  // Room
  roomId: string | null
  players: Map<string, PlayerInfo>
  localPlayerId: string | null

  // Reconnect / lifecycle
  /** Stable token that lets the server reclaim this seat on a graceful rejoin. */
  reconnectToken: string | null
  /** Number of consecutive auto-reconnect attempts since the last live socket. */
  reconnectAttempts: number
  /** True when the client itself asked to leave (suppresses auto-reconnect). */
  intentionalDisconnect: boolean
  /** Parameters of the last join, replayed by auto-reconnect. */
  lastJoin: { roomId: string; displayName: string; color: string; serverUrl: string; token: string; transport: RoomTransportKind } | null
  /** User-facing notice shown when a room went away (idle cleanup / unreachable). */
  roomClosedNotice: string | null
  /** Terminal reason supplied when the host removes this client. */
  removedFromRoomNotice: string | null
  // Host role & settings
  hostId: string | null
  isHost: boolean
  roomSettings: RoomSettings
  pendingSettings: { latest: RoomSettings; outstanding: number } | null
  /**
   * Engine physics constants the room delivered via `room_state.config` — the
   * single source of truth from `dicesuki-core` (Shared-ADR-007). `null` until a
   * room is joined. Read through `src/config/engineConfig.ts`, not a local literal.
   */
  engineConfig: EngineConfig | null

  // Dice
  dice: Map<string, MultiplayerDie>
  pendingInventoryDieIds: Set<string>

  // Snapshot interpolation
  lastSnapshotTime: number
  snapshotInterval: number // ms between snapshots (should match server SNAPSHOT_DIVISOR)

  // Parse error tracking
  parseErrorCount: number
  /** Sent local rolls still awaiting ordered roll_started acknowledgements. */
  pendingLocalRolls: number[]
  localRollRequestSequence: number
  /** Spawn echoes are ordered barriers for silent empty-table roll no-ops. */
  pendingSpawnRollBarriers: Map<string, number>
  rollStartedSequence: number
  lastRollStartedDiceIds: string[]

  // Actions
  connect: (roomId: string, displayName: string, color: string, serverUrl?: string, transport?: RoomTransportKind) => void
  disconnect: () => void
  /** Close locally without sending Leave or clearing durable resume data. */
  detach: () => void
  /** Retry immediately after a foreground/online lifecycle signal. */
  reconnectNow: () => void
  sendMessage: (msg: ClientMessage) => void
  handleServerMessage: (msg: ServerMessage) => void

  // Game actions
  spawnDice: (diceType: DiceShape, presentation?: DicePresentationMetadata) => string | null
  /**
   * Recreate a batch of carried dice (Shared-ADR-005) in one spawn message, each
   * at its explicit resting position/rotation. Used by the "Go Online" flow to
   * bring a solo room's dice into a fresh server room.
   */
  spawnCarriedDice: (dice: CarriedDie[]) => void
  removeDice: (diceIds: string[]) => void
  /**
   * Roll every die this player owns.
   *
   * `savedRollName` is display-only metadata naming the saved roll this came
   * from (#244) — pass it ONLY from the saved-roll execution path. A plain roll
   * (the HUD button) passes nothing, and the field is then omitted from the
   * wire message entirely.
   */
  roll: (savedRollName?: string) => void
  clearRoomActionError: () => void
  updateColor: (color: string) => void
  updateSettings: (settings: RoomSettings) => void
  /** Host-only: set the room's device-motion policy. No-op for non-hosts. */
  setMotionControl: (mode: MotionControl) => void
  /**
   * Host-only: delegate (or, with `null`, revoke) the roller role — the single
   * player who controls every die on the table (drag + motion). No-op for
   * non-hosts; the server re-validates.
   */
  setRoller: (playerId: string | null) => void
  /** Host-only: mark the room public or unlisted in the browser (#79). */
  setVisibility: (visibility: RoomVisibility) => void
  /** Host-only: set the room's display name for the public browser (#79). */
  setRoomName: (name: string) => void
  /**
   * Host-only: set (or, with `null`, clear) the room's shared visual theme — the
   * environment/tray look every client applies from room settings (#75). No-op
   * for non-hosts; the server re-validates. Personal dice skins are unaffected.
   */
  setRoomTheme: (themeId: string | null) => void
  /**
   * Host-only: resize the shared arena to `aspect` (width/height). The server
   * re-validates, derives area-preserving bounds, and broadcasts `arena_changed`
   * (Shared-ADR-009). No-op for non-hosts. The solo player is the host, so this
   * works in solo too.
   */
  setArena: (arena: ArenaRequest) => void
  /** Host-only removal; the server authoritatively validates the target. */
  removePlayer: (playerId: string) => void
  /**
   * Stream the local player's device-motion field (Shared-ADR-010). Policy-aware:
   * silently drops when motion is disabled (`off`) and throttles to
   * `MOTION_FIELD_SEND_THROTTLE_MS`. A zero field always passes the throttle so
   * motion stops promptly. The server latches the field and remains authoritative
   * over which dice it affects.
   */
  sendMotionField: (
    field: [number, number, number],
    angularAccel?: [number, number, number],
  ) => void

  // Drag actions
  startDrag: (dieId: string, grabOffset: [number, number, number], worldPosition: [number, number, number]) => void
  moveDrag: (dieId: string, worldPosition: [number, number, number]) => void
  endDrag: (dieId: string, velocityHistory: VelocityHistoryEntry[]) => void
  // Player filtering
  selectedPlayerId: string | null
  setSelectedPlayerId: (playerId: string | null) => void

  // Internal
  setConnectionStatus: (status: ConnectionStatus) => void
  reset: () => void
}

const createInitialState = () => ({
  connectionStatus: 'disconnected' as ConnectionStatus,
  socket: null as RoomSocket | null,
  serverUrl: getWsServerUrl(),
  connectionError: null as string | null,
  connectionErrorCode: null as string | null,
  roomActionError: null as { code: string; message: string } | null,
  roomId: null as string | null,
  players: new Map<string, PlayerInfo>(),
  localPlayerId: null as string | null,
  reconnectToken: null as string | null,
  reconnectAttempts: 0,
  intentionalDisconnect: false,
  lastJoin: null as MultiplayerState['lastJoin'],
  roomClosedNotice: null as string | null,
  removedFromRoomNotice: null as string | null,
  hostId: null as string | null,
  isHost: false,
  roomSettings: { version: 1 } as RoomSettings,
  pendingSettings: null,
  engineConfig: null as EngineConfig | null,
  dice: new Map<string, MultiplayerDie>(),
  pendingInventoryDieIds: new Set<string>(),
  lastSnapshotTime: 0,
  snapshotInterval: 1000 / 60, // ~16.67ms — must match server SNAPSHOT_DIVISOR=1 (60Hz)
  selectedPlayerId: null as string | null,
  parseErrorCount: 0,
  pendingLocalRolls: [] as number[],
  localRollRequestSequence: 0,
  pendingSpawnRollBarriers: new Map<string, number>(),
  rollStartedSequence: 0,
  lastRollStartedDiceIds: [] as string[],
})

type StoreSet = (partial: Partial<MultiplayerState>) => void
type StoreGet = () => MultiplayerState

const MAX_RECONNECT_ATTEMPTS = 5
const RECONNECT_BASE_DELAY_MS = 1000
const RECONNECT_MAX_DELAY_MS = 8000
const ROOM_CLOSED_MESSAGE =
  'Lost connection to this room. It may have been closed after a period of inactivity. Rejoin to start again.'
const SOLO_ENGINE_STOPPED_MESSAGE = 'The local dice engine stopped unexpectedly.'

/**
 * Auth rejections the room can raise in place of accepting a `join` (issue #264).
 *
 * The server verifies the Supabase access token against its cached JWKS and
 * answers `AUTH_INVALID` / `AUTH_REQUIRED` *without closing the socket*, so the
 * client has to treat these as a terminal join failure itself. They get their
 * own copy on the join surface because the remedy is a fresh session, not a
 * retry against a different room.
 */
const AUTH_JOIN_ERROR_CODES = new Set(['AUTH_INVALID', 'AUTH_REQUIRED'])

/**
 * Did this join fail because the player's Supabase session is stale/invalid?
 * The join surface asks this to choose sign-out copy over the generic banner.
 */
export function isStaleSessionErrorCode(code: string | null): boolean {
  return code !== null && AUTH_JOIN_ERROR_CODES.has(code)
}

/**
 * Codes worth one silent self-heal before showing the player anything.
 *
 * The realistic cause is an access token minted under a signing key the server
 * has since rotated away from: supabase-js considers it unexpired and will not
 * refresh on its own, but exchanging the (opaque) refresh token yields a token
 * signed by the current key. One re-`join` on the still-open socket fixes it.
 * Bounded to a single attempt per socket so a genuinely bad session fails fast.
 */
const AUTH_REFRESH_RETRY_CODES = new Set(['AUTH_INVALID'])

const STALE_SESSION_MESSAGE =
  'Your sign-in session is no longer valid for this room server.'
const SIGN_IN_REQUIRED_MESSAGE =
  'This room server needs you signed in before it will seat you.'

/**
 * Player-facing text for a join the server refused.
 *
 * The two auth codes are different problems with different remedies — a
 * credential the server will not accept (`AUTH_INVALID`, fixed by replacing the
 * session) versus no usable credential at all (`AUTH_REQUIRED`, fixed by
 * signing in) — so each gets its own copy rather than the server's
 * developer-facing detail. Every other code is reported verbatim.
 */
export function joinFailureMessage(code: string, serverMessage: string): string {
  if (code === 'AUTH_INVALID') return STALE_SESSION_MESSAGE
  if (code === 'AUTH_REQUIRED') return SIGN_IN_REQUIRED_MESSAGE
  return serverMessage
}

/** True while a join is in flight: the socket exists but `room_state` has not landed. */
function isJoinPhase(get: StoreGet): boolean {
  return get().socket !== null && get().localPlayerId === null
}

/**
 * Fail the in-flight join terminally and surface it on the join form.
 *
 * A join-phase rejection arrives on an open socket but before `room_state`, and
 * the server keeps that socket open. Nothing else resolves the "preparing your
 * room" state, so ANY error in this window has to stop the socket here —
 * otherwise the loader spins forever (issue #264). Auto-reconnect is suppressed
 * so we don't hammer a room that will keep rejecting us.
 */
function failJoin(
  set: StoreSet,
  get: StoreGet,
  error: { code: string; message: string },
) {
  clearReconnectTimer()
  const { socket, roomId, lastJoin } = get()
  if (error.code === 'RECONNECT_UNAUTHORIZED') {
    const rejectedRoomId = roomId ?? lastJoin?.roomId
    if (rejectedRoomId) clearRoomSession(rejectedRoomId)
  }
  set({
    intentionalDisconnect: true,
    connectionError: joinFailureMessage(error.code, error.message),
    connectionErrorCode: error.code,
    connectionStatus: 'disconnected',
    lastJoin: null,
    ...(error.code === 'RECONNECT_UNAUTHORIZED' ? { reconnectToken: null } : {}),
  })
  if (socket) socket.close()
  set({ socket: null })
}

/**
 * Exchange the refresh token for a freshly signed access token and re-send
 * `join` on the same open socket. Falls through to {@link failJoin} whenever the
 * refresh cannot produce a usable token, so the player never waits on a retry
 * that silently went nowhere.
 */
async function retryJoinWithRefreshedSession(
  set: StoreSet,
  get: StoreGet,
  error: { code: string; message: string },
) {
  const socket = get().socket
  const replay = get().lastJoin
  let authToken: string | undefined
  if (socket && replay) {
    try {
      const refreshed = await getSupabaseClient()?.auth.refreshSession()
      authToken = refreshed?.data.session?.access_token
    } catch {
      // Network/refresh failure is indistinguishable from a dead session here:
      // fall through and report the original rejection.
    }
  }
  // The room may have been left (or joined by a racing retry) while we awaited.
  if (get().socket !== socket || get().localPlayerId !== null) return
  if (!authToken || !socket || !replay) {
    failJoin(set, get, error)
    return
  }
  const joinMsg: ClientMessage = {
    type: 'join',
    roomId: replay.roomId,
    displayName: replay.displayName,
    color: replay.color,
    reconnectToken: replay.token,
    authToken,
  }
  // The socket can drop while the refresh is in flight, so the liveness check
  // sits immediately before the send — and a `send` that throws anyway (a
  // socket torn down mid-call) is caught rather than escaping as an unhandled
  // rejection. Either path means the retry never reaches the server, and nothing
  // else would resolve the join, so it has to fail terminally here instead of
  // leaving the loader spinning (#264).
  try {
    if (socket.readyState !== WebSocket.OPEN) {
      failJoin(set, get, error)
      return
    }
    socket.send(JSON.stringify(joinMsg))
  } catch {
    failJoin(set, get, error)
  }
}

/**
 * Do these name the same dice, order aside?
 *
 * Used to match a `roll_complete` against the roll a wave sequence claimed. The
 * room sorts its results by dice id and the claim is recorded in spawn order, so
 * comparison has to be set-wise.
 */
function sameDiceIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const seen = new Set(left)
  return right.every((id) => seen.has(id))
}

let reconnectTimer: ReturnType<typeof setTimeout> | null = null

/** Whether this socket already spent its one silent session-refresh retry (#264). */
let authRefreshRetryUsed = false

/** Timestamp (performance.now) of the last sent motion field, for throttling.
 *  Starts at -Infinity so the first field always passes the throttle. */
let lastMotionFieldSentAt = Number.NEGATIVE_INFINITY
/** Whether the last sent motion field was the zero (stop) field. Lets a single
 *  stop through while motion is enabled, then suppresses the steady stream of
 *  zeros a held-still phone would otherwise emit every frame. */
let lastMotionFieldWasZero = false

function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
}

/**
 * Return a stable per-room reconnect credential from the durable room-session
 * record, minting from browser cryptography when none is valid.
 */
function getOrCreateReconnectToken(roomId: string): string {
  return loadRoomSession(roomId)?.reconnectToken ?? mintReconnectToken()
}

/**
 * Open a WebSocket and wire its lifecycle handlers, including auto-reconnect on
 * an unexpected drop. Shared by the user-initiated `connect` and the backoff
 * reconnect loop.
 */
function establishConnection(
  set: StoreSet,
  get: StoreGet,
  params: { roomId: string; displayName: string; color: string; serverUrl: string; token: string; transport: RoomTransportKind },
) {
  const { roomId, displayName, color, serverUrl, token, transport } = params
  const existingSocket = get().socket
  if (existingSocket) {
    existingSocket.close()
  }

  const socket = createRoomSocket(transport, params)
  // Each fresh socket gets its own single-retry budget for a stale session.
  authRefreshRetryUsed = false
  set({ socket, connectionStatus: 'connecting', serverUrl, parseErrorCount: 0, pendingSettings: null })

  socket.onopen = async () => {
    if (get().socket !== socket) {
      socket.close()
      return
    }
    // A live connection resets the retry budget and clears prior notices.
    set({
      socket,
      connectionStatus: 'connected',
      roomId,
      reconnectAttempts: 0,
      connectionError: null,
      connectionErrorCode: null,
      roomClosedNotice: null,
      removedFromRoomNotice: null,
    })
    let authToken: string | undefined
    if (transport === 'websocket') {
      try {
        authToken = (await getSupabaseClient()?.auth.getSession())?.data.session?.access_token
      } catch {
        // Auth is optional. A failed session read joins as a guest; the server
        // still prevents a guest from reclaiming an authenticated seat.
      }
    }
    if (get().socket !== socket || socket.readyState !== WebSocket.OPEN) return
    const joinMsg: ClientMessage = {
      type: 'join',
      roomId,
      displayName,
      color,
      reconnectToken: token,
      ...(authToken ? { authToken } : {}),
    }
    socket.send(JSON.stringify(joinMsg))
  }

  socket.onmessage = (event) => {
    // A superseded socket must not speak for the store. `reconnectNow()` can
    // replace the socket while the old one still has frames queued, and since
    // #264 an `error` frame is terminal for whatever join is in flight — so a
    // dying socket's rejection could otherwise kill its replacement's join.
    // `onopen`/`onclose` already guard this way; `onmessage` now matches.
    if (get().socket !== socket) return
    try {
      const msg: ServerMessage = JSON.parse(event.data)
      get().handleServerMessage(msg)
      if (get().parseErrorCount !== 0) {
        set({ parseErrorCount: 0 })
      }
    } catch (e) {
      console.error('[Multiplayer] Failed to parse server message:', e)
      const newCount = get().parseErrorCount + 1
      if (newCount > 3) {
        set({ parseErrorCount: newCount, connectionStatus: 'error' })
      } else {
        set({ parseErrorCount: newCount })
      }
    }
  }

  socket.onerror = (error) => {
    // Log only — the following `onclose` drives state and reconnection so we
    // don't tear down the socket mid-retry.
    console.error('[Multiplayer] WebSocket error:', error)
  }

  socket.onclose = () => {
    if (get().socket !== socket) return

    const { intentionalDisconnect, reconnectAttempts, lastJoin } = get()
    if (intentionalDisconnect) {
      set({ connectionStatus: 'disconnected', socket: null })
      return
    }

    // The solo worker transport is local: it never drops mid-session, and
    // re-spinning a fresh wasm room would silently lose all table state. Treat an
    // unexpected close as terminal rather than reconnecting.
    if (lastJoin?.transport === 'worker') {
      set({
        connectionStatus: 'disconnected',
        socket: null,
        connectionError: SOLO_ENGINE_STOPPED_MESSAGE,
      })
      return
    }

    // Exhausted retries (or no join to replay): surface an understandable notice
    // instead of failing silently.
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS || !lastJoin) {
      set({
        connectionStatus: 'disconnected',
        socket: null,
        roomClosedNotice: ROOM_CLOSED_MESSAGE,
      })
      return
    }

    const attempt = reconnectAttempts + 1
    const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1), RECONNECT_MAX_DELAY_MS)
    set({ connectionStatus: 'connecting', socket: null, reconnectAttempts: attempt })
    clearReconnectTimer()
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      const replay = get().lastJoin
      if (replay && !get().intentionalDisconnect) {
        establishConnection(set, get, replay)
      }
    }, delay)
  }
}

// Only the host can replace the map. Base quick successive edits on the last
// successful send, without showing any setting until its ordered server echo.
function changeHostSettings(state: MultiplayerState, change: (settings: RoomSettings) => RoomSettings) {
  if (!state.isHost) return
  state.updateSettings(change(state.pendingSettings?.latest ?? state.roomSettings))
}

export const useMultiplayerStore = create<MultiplayerState>((set, get) => ({
  ...createInitialState(),

  connect: (roomId: string, displayName: string, color: string, serverUrlOverride?: string, transport: RoomTransportKind = 'websocket') => {
    clearReconnectTimer()
    // Solo (worker) connections have no network server; record a sentinel URL so
    // any UI that reads `serverUrl` shows something coherent.
    const activeServerUrl =
      transport === 'worker' ? SOLO_WORKER_SERVER_URL : serverUrlOverride || get().serverUrl
    const token = getOrCreateReconnectToken(roomId)

    // Fresh, user-initiated connection: clear any prior notice and reset the
    // reconnect budget. The token comes from the bounded local room-session
    // record so reload/browser restoration can reclaim a held seat.
    set({
      connectionError: null,
      connectionErrorCode: null,
      roomClosedNotice: null,
      removedFromRoomNotice: null,
      intentionalDisconnect: false,
      reconnectAttempts: 0,
      reconnectToken: token,
      lastJoin: { roomId, displayName, color, serverUrl: activeServerUrl, token, transport },
    })

    if (transport === 'websocket') {
      saveRoomSession({ roomId, displayName, color, reconnectToken: token })
    }

    establishConnection(set, get, { roomId, displayName, color, serverUrl: activeServerUrl, token, transport })
  },

  disconnect: () => {
    clearReconnectTimer()
    const { socket, connectionStatus, roomId, lastJoin } = get()
    // Signal an intentional leave so the server frees the seat immediately
    // (no grace hold) and `onclose` does not auto-reconnect.
    set({ intentionalDisconnect: true })
    if (socket && connectionStatus === 'connected') {
      try {
        socket.send(JSON.stringify({ type: 'leave' } as ClientMessage))
      } catch {
        // socket may already be closing — ignore.
      }
    }
    if (socket) {
      socket.close()
    }
    const sessionRoomId = roomId ?? lastJoin?.roomId
    if (sessionRoomId && lastJoin?.transport !== 'worker') clearRoomSession(sessionRoomId)
    get().reset()
  },

  detach: () => {
    clearReconnectTimer()
    const { socket, lastJoin } = get()
    if (lastJoin?.transport === 'websocket') {
      saveRoomSession({
        roomId: lastJoin.roomId,
        displayName: lastJoin.displayName,
        color: lastJoin.color,
        reconnectToken: lastJoin.token,
      })
    }
    set({ intentionalDisconnect: true, socket: null, connectionStatus: 'disconnected' })
    if (socket) socket.close()
    get().reset()
  },

  reconnectNow: () => {
    const state = get()
    if (state.intentionalDisconnect || !state.lastJoin || state.lastJoin.transport === 'worker') return
    if (state.socket?.readyState === WebSocket.OPEN) return
    clearReconnectTimer()
    set({ reconnectAttempts: 0 })
    establishConnection(set, get, state.lastJoin)
  },

  sendMessage: (msg: ClientMessage) => {
    const { socket, connectionStatus } = get()
    if (socket && connectionStatus === 'connected') {
      try {
        socket.send(JSON.stringify(msg))
        if (msg.type === 'update_settings' && get().isHost) {
          const outstanding = (get().pendingSettings?.outstanding ?? 0) + 1
          set({ pendingSettings: { latest: msg.settings, outstanding } })
        }
      } catch (error) {
        set({
          roomActionError: {
            code: 'SEND_FAILED',
            message: error instanceof Error ? error.message : 'Could not send the room action.',
          },
        })
      }
    } else {
      set({
        roomActionError: {
          code: 'ROOM_DISCONNECTED',
          message: 'The room is not connected. Reconnect and try again.',
        },
      })
    }
  },

  handleServerMessage: (msg: ServerMessage) => {
    switch (msg.type) {
      case 'room_state': {
        // A new transport cannot acknowledge requests from its predecessor.
        useDiceStore.getState().cancelSavedRollExecution()
        set({ pendingLocalRolls: [], pendingSpawnRollBarriers: new Map() })
        const players = new Map<string, PlayerInfo>()
        for (const p of msg.players) {
          players.set(p.id, p)
        }
        const dice = new Map<string, MultiplayerDie>()
        for (const d of msg.dice) {
          dice.set(d.id, diceStateToMultiplayerDie(d))
        }
        // Prefer the server-echoed id (robust across rejoin, where the reclaimed
        // player is not necessarily last in the unordered list). Fall back to the
        // last player for older servers that don't send it.
        const localPlayerId = msg.localPlayerId ?? msg.players[msg.players.length - 1]?.id ?? null
        const pendingInventoryDieIds = removeResolvedPendingInventoryIds(
          get().pendingInventoryDieIds,
          msg.dice,
          localPlayerId,
        )
        const hostId = msg.hostId ?? null
        const selection = get().selectedPlayerId
        set({
          players,
          selectedPlayerId: selection && players.has(selection) ? selection : null,
          dice,
          pendingInventoryDieIds,
          localPlayerId,
          hostId,
          isHost: localPlayerId !== null && localPlayerId === hostId,
          roomSettings: msg.settings,
          pendingSettings: null,
          // Engine constants from the room's dicesuki-core build. Older servers
          // that predate Shared-ADR-007 omit this; keep any prior value rather
          // than clobbering it with null.
          ...(msg.config ? { engineConfig: msg.config } : {}),
        })
        const replay = get().lastJoin
        if (replay?.transport === 'websocket') {
          saveRoomSession({
            roomId: replay.roomId,
            displayName: replay.displayName,
            color: replay.color,
            reconnectToken: replay.token,
          })
        }
        break
      }

      case 'host_changed': {
        const { localPlayerId } = get()
        set({
          hostId: msg.hostId,
          pendingSettings: null,
          isHost: localPlayerId !== null && localPlayerId === msg.hostId,
        })
        break
      }

      case 'settings_updated': {
        const pending = get().pendingSettings
        set({
          roomSettings: msg.settings,
          pendingSettings: pending && pending.outstanding > 1
            ? { ...pending, outstanding: pending.outstanding - 1 }
            : null,
        })
        break
      }

      case 'arena_changed': {
        // Host resized the shared arena (Shared-ADR-009): adopt the new engine
        // config so walls, shadows, and camera reflow. Same write as room_state.
        set({ engineConfig: msg.config })
        break
      }

      case 'player_joined': {
        const { players } = get()
        const newPlayers = new Map(players)
        newPlayers.set(msg.player.id, msg.player)
        set({ players: newPlayers })
        break
      }

      case 'player_left': {
        const { players } = get()
        const newPlayers = new Map(players)
        newPlayers.delete(msg.playerId)
        set({
          players: newPlayers,
          ...(get().selectedPlayerId === msg.playerId ? { selectedPlayerId: null } : {}),
        })
        break
      }

      case 'player_presence_changed': {
        const player = get().players.get(msg.playerId)
        if (!player) break
        const players = new Map(get().players)
        players.set(msg.playerId, { ...player, connected: msg.connected })
        set({ players })
        break
      }

      case 'removed_from_room': {
        clearReconnectTimer()
        const { roomId, lastJoin, socket } = get()
        const sessionRoomId = roomId ?? lastJoin?.roomId
        if (sessionRoomId) clearRoomSession(sessionRoomId)
        set({
          intentionalDisconnect: true,
          connectionStatus: 'disconnected',
          socket: null,
          lastJoin: null,
          reconnectToken: null,
          removedFromRoomNotice: msg.reason,
          selectedPlayerId: null,
          players: new Map(),
          dice: new Map(),
          localPlayerId: null,
          hostId: null,
          isHost: false,
          pendingSettings: null,
        })
        if (socket) socket.close()
        break
      }

      case 'dice_spawned': {
        const { dice } = get()
        const newDice = new Map(dice)
        for (const d of msg.dice) {
          newDice.set(d.id, diceStateToMultiplayerDie(d))
        }
        const pendingInventoryDieIds = removeResolvedPendingInventoryIds(
          get().pendingInventoryDieIds,
          msg.dice,
          get().localPlayerId,
        )
        const barriers = new Map(get().pendingSpawnRollBarriers)
        let barrier = -1
        for (const die of msg.dice) {
          if (die.ownerId !== get().localPlayerId) continue
          barrier = Math.max(barrier, barriers.get(die.id) ?? -1)
          barriers.delete(die.id)
        }
        // The room has processed every command before this spawn. Any earlier
        // roll without a launch echo was an empty-table no-op. Preserve rolls
        // sent AFTER the spawn, even across an intervening empty removal echo.
        set((state) => ({
          dice: newDice, pendingInventoryDieIds,
          pendingSpawnRollBarriers: barriers,
          pendingLocalRolls: state.pendingLocalRolls.filter((request) => request > barrier),
        }))
        break
      }

      case 'dice_removed': {
        const { dice } = get()
        const newDice = new Map(dice)
        // Removing a die the room still tracks for an explicit roll shrinks that
        // roll to its survivors and the room completes it from them (issue
        // #226), so a `roll_complete` IS coming — the cycle is marked all the
        // same, and the provisional row it writes is superseded when that
        // message lands. Against a room old enough to cancel the roll instead,
        // the mark is the roll's only trace.
        //
        // Mark ONCE for the whole message, before anything is deleted: the
        // owner has to be read off the die while it is still here, and it is
        // the ROLL's owner. Only our own dice are ever in the cycle (issue
        // #221), so a rival's removals fall through this untouched — the room
        // speaks for their roll, as it does for the rest of it.
        const { players: removalPlayers } = get()
        const cycleDice = useDiceStore.getState().currentRollCycleDice
        const cancelledId = msg.diceIds.find((id) => cycleDice.has(id))
        const rollOwnerId = cancelledId === undefined
          ? undefined
          : dice.get(cancelledId)?.ownerId
        const rollOwner = rollOwnerId ? removalPlayers.get(rollOwnerId) : undefined

        for (const id of msg.diceIds) newDice.delete(id)

        // One call for the whole message, not one per die. This also mirrors the
        // removal into the roll-result store so the top-of-screen total and
        // per-die chips drop the deleted faces — otherwise a settled value
        // lingers and later rolls appear to add to a stale sum.
        useDiceStore.getState().applyDiceRemoval(
          msg.diceIds,
          rollOwnerId && rollOwner
            ? { id: rollOwnerId, displayName: rollOwner.displayName, color: rollOwner.color }
            : undefined,
        )
        set({ dice: newDice })
        break
      }

      case 'roll_started': {
        const { dice, localPlayerId } = get()
        const newDice = new Map(dice)
        for (const id of msg.diceIds) {
          const die = newDice.get(id)
          if (die) {
            newDice.set(id, { ...die, isRolling: true, faceValue: null })
          }
        }
        set((state) => ({
          dice: newDice,
          pendingLocalRolls: msg.playerId === localPlayerId
            ? state.pendingLocalRolls.slice(1) : state.pendingLocalRolls,
          rollStartedSequence: state.rollStartedSequence + 1,
          lastRollStartedDiceIds: [...msg.diceIds],
        }))

        if (msg.playerId === localPlayerId && useDiceStore.getState().savedRollWavesPending) {
          useDiceStore.getState().beginSavedRollWaves(msg.diceIds)
        }

        // Also mark in the unified dice store — but only OUR roll opens or
        // extends the roll cycle (issue #221). Every player's `roll_started`
        // used to, so a rival rolling mid-sequence reset the cycle and took our
        // wave's dice with it, and their dice then sat in our cycle waiting to
        // orphan it. Their dice are still marked rolling so the HUD drops their
        // stale faces, and their roll is still recorded — by its own
        // `roll_complete`, which is a different path entirely.
        useDiceStore.getState().markDiceRolling(msg.diceIds, {
          ownRoll: msg.playerId === localPlayerId,
        })
        break
      }

      case 'physics_snapshot': {
        const { dice } = get()
        const newDice = new Map(dice)
        const now = performance.now()
        for (const snap of msg.dice) {
          const die = newDice.get(snap.id)
          if (die) {
            newDice.set(snap.id, {
              ...die,
              prevPosition: die.targetPosition,
              prevRotation: die.targetRotation,
              targetPosition: snap.p,
              targetRotation: snap.r,
            })
          }
        }
        set({ dice: newDice, lastSnapshotTime: now })
        break
      }

      case 'die_settled': {
        const { dice } = get()
        const newDice = new Map(dice)
        const die = newDice.get(msg.diceId)
        if (die) {
          newDice.set(msg.diceId, {
            ...die,
            isRolling: false,
            faceValue: msg.faceValue,
            position: msg.position,
            rotation: msg.rotation,
            targetPosition: msg.position,
            targetRotation: msg.rotation,
            prevPosition: msg.position,
            prevRotation: msg.rotation,
          })
        }
        set({ dice: newDice })

        // Also record in unified dice store
        if (die) {
          useDiceStore.getState().recordDieSettled(
            msg.diceId,
            msg.faceValue,
            die.diceType,
            die.presentation,
          )
        }
        break
      }

      case 'dice_knocked': {
        // A settled die was bumped back into motion by a collision. Mark it rolling so
        // the UI stops showing a stale settled value; the authoritative re-settled face
        // arrives later via `die_settled`. Fire collision haptics/SFX at the impact.
        const { dice } = get()
        const die = dice.get(msg.diceId)
        if (die) {
          const newDice = new Map(dice)
          newDice.set(msg.diceId, { ...die, isRolling: true, faceValue: null })
          set({ dice: newDice })
          // Motion invalidates the old face without opening a new roll cycle.
          useDiceStore.getState().markDiceRolling([msg.diceId], { ownRoll: false })
        }
        triggerCollisionFeedback(msg.impactSpeed)
        break
      }

      case 'roll_complete': {
        const { players, localPlayerId, pendingLocalRolls } = get()
        // Ordered transport: a completion before the last requested launch is
        // stale, for ordinary rolls as well as saved rolls.
        if (msg.playerId === localPlayerId && pendingLocalRolls.length > 0) break
        const player = players.get(msg.playerId)
        if (player) {
          const diceState = useDiceStore.getState()

          // This handler is THE history writer for a roll (issue #211): the
          // settle-cycle drain in `useDiceStore` deliberately records nothing,
          // so a roll lands in history exactly once, attributed, whoever rolled
          // it. The row covers `pending.dice_ids` — the same dice the local
          // cycle tracked — so nothing is lost by it being the only one.
          //
          // The one exception: a saved roll with follow-up waves is not finished
          // when the room says the *roll* is — reroll and explosion dice are
          // still to come — so it claims this message up front and
          // `finishSavedRollWaves` writes the attributed row once the waves land.
          //
          // The claim is matched on the roll's DICE, not on "are waves running
          // right now". A saved roll that configures reroll or exploding but
          // triggers neither closes its wave sequence in the same task its dice
          // settle in, which is before this message crosses the socket; a latch
          // check would find it already cleared and write the duplicate row all
          // over again. Only the base wave is ever an explicit roll, so exactly
          // one message per saved roll is ever dropped.
          //
          // The comparison stays an exact set because the CLAIM tracks the
          // room's `pending_roll`: `applyDiceRemoval` shrinks it as dice leave
          // the roll (issue #226), so it still names precisely the survivors
          // the room reports. Matching a subset here instead would let a
          // completion for a genuinely different, smaller roll be swallowed.
          const suppressed = diceState.suppressedRollDiceIds
          if (
            msg.playerId === localPlayerId
            && suppressed !== null
            && sameDiceIdSet(suppressed, msg.results.map((r) => r.diceId))
          ) {
            diceState.clearSuppressedRollComplete()
            break
          }

          const now = Date.now()
          const dice = msg.results.map((r) => ({
            diceId: r.diceId,
            value: r.faceValue,
            type: r.diceType.toString(),
            settledAt: now,
            presentation: r.presentation,
          }))


          // The room's own `total` is a plain face sum — it has no concept of
          // keep/drop, clamps, success counting or bonuses. Only the roller
          // holds the saved-roll plan, so only the roller's row can be
          // corrected; a remote viewer's row stays the raw sum by design
          // (docs/guides/saved-rolls.md).
          //
          // The percentile correction applies to whatever the plan does NOT
          // own: `msg.total` is a plain face sum, already right for a pair
          // except `00 + 0` (room 0, player 100). The pairing rides on
          // `presentation`, which the server echoes back on every result, so
          // this is correct for REMOTE players' rolls too. A plan combines its
          // own pairs, so correcting them again would double-count.
          const active = msg.playerId === localPlayerId ? diceState.activeSavedRoll : null
          const plan = active?.plan
          let sum: number
          if (plan) {
            const aggregate = aggregateSavedRollPlan(
              plan,
              facesFromSettled(dice.map((d) => [d.diceId, d])),
            )
            const unplanned = dice.filter((d) => !aggregate.dice.has(d.diceId))
            sum = aggregate.total
              + unplanned.reduce((acc, d) => acc + d.value, 0)
              + percentileSumCorrection(unplanned)
          } else {
            sum = dice.reduce((acc, d) => acc + d.value, 0) + percentileSumCorrection(dice)
          }

          // Supersedes the provisional row the orphan path writes when a removal
          // shrinks a roll: the room completes that roll from the survivors
          // (issue #226) and its word replaces the client's guess, keeping one
          // row per roll. An ordinary roll simply appends.
          diceState.recordRoomCompletedRoll({
            dice,
            sum,
            calculation: snapshotCalculation(active, dice),
            timestamp: now,
            player: {
              id: msg.playerId,
              displayName: player.displayName,
              color: player.color,
            },
          })
        }
        break
      }

      case 'error': {
        console.error(`[Multiplayer] Server error: ${msg.code} - ${msg.message}`)
        if (msg.code === 'NOT_HOST') set({ pendingSettings: null })
        set({ roomActionError: { code: msg.code, message: msg.message } })
        if (get().pendingInventoryDieIds.size > 0) {
          set({ pendingInventoryDieIds: new Set<string>() })
        }
        // Any rejection arriving on an open socket before `room_state` is a
        // failed join. The server does not close the socket after answering, so
        // if we swallow the error here the join surface waits forever (#264) —
        // there is no other signal that resolves it. Mid-session errors (a
        // `localPlayerId` exists) keep their own per-action handling above.
        if (isJoinPhase(get)) {
          if (AUTH_REFRESH_RETRY_CODES.has(msg.code) && !authRefreshRetryUsed) {
            authRefreshRetryUsed = true
            void retryJoinWithRefreshedSession(set, get, msg)
            break
          }
          failJoin(set, get, msg)
        }
        break
      }
    }
  },

  spawnDice: (diceType: DiceShape, presentation?: DicePresentationMetadata) => {
    const { connectionStatus, dice, localPlayerId, pendingInventoryDieIds, socket } = get()
    if (!socket || connectionStatus !== 'connected') {
      set({
        roomActionError: {
          code: 'ROOM_DISCONNECTED',
          message: 'The room is not connected. Reconnect and try again.',
        },
      })
      return null
    }

    const inventoryDieId = presentation?.inventoryDieId
    if (inventoryDieId) {
      const inventoryDieAlreadyOwned = Array.from(dice.values()).some((die) => (
        die.presentation?.inventoryDieId === inventoryDieId
        && (!localPlayerId || die.ownerId === localPlayerId)
      ))
      if (pendingInventoryDieIds.has(inventoryDieId) || inventoryDieAlreadyOwned) {
        console.warn(`[Multiplayer] Inventory die ${inventoryDieId} is already pending or on the table`)
        set({
          roomActionError: {
            code: 'DIE_ALREADY_IN_USE',
            message: 'That inventory die is already on the table.',
          },
        })
        return null
      }
      set({ pendingInventoryDieIds: new Set(pendingInventoryDieIds).add(inventoryDieId) })
    }

    const id = createDiceSpawnId(inventoryDieId ?? diceType)
    set((state) => ({
      pendingSpawnRollBarriers: new Map(state.pendingSpawnRollBarriers).set(id, state.localRollRequestSequence),
    }))
    try {
      socket.send(JSON.stringify({
        type: 'spawn_dice',
        dice: [{ id, diceType, presentation }],
      }))
      return id
    } catch (error) {
      const barriers = new Map(get().pendingSpawnRollBarriers)
      barriers.delete(id)
      set({ pendingSpawnRollBarriers: barriers })
      if (inventoryDieId) {
        const nextPending = new Set(get().pendingInventoryDieIds)
        nextPending.delete(inventoryDieId)
        set({ pendingInventoryDieIds: nextPending })
      }
      set({
        roomActionError: {
          code: 'SPAWN_SEND_FAILED',
          message: error instanceof Error ? error.message : 'Could not spawn the die.',
        },
      })
      return null
    }
  },

  spawnCarriedDice: (dice: CarriedDie[]) => {
    const { connectionStatus, socket, pendingInventoryDieIds } = get()
    if (!socket || connectionStatus !== 'connected' || dice.length === 0) {
      return
    }

    const entries = dice.map((die) => ({
      id: createDiceSpawnId(die.presentation?.inventoryDieId ?? die.diceType),
      diceType: die.diceType,
      presentation: die.presentation,
      position: die.position,
      rotation: die.rotation,
    }))

    // Mark carried inventory dice pending so the toolbar/panel can't also spawn
    // them before the server acknowledges (mirrors `spawnDice`).
    const inventoryIds = dice
      .map((die) => die.presentation?.inventoryDieId)
      .filter((id): id is string => Boolean(id))
    if (inventoryIds.length > 0) {
      const next = new Set(pendingInventoryDieIds)
      inventoryIds.forEach((id) => next.add(id))
      set({ pendingInventoryDieIds: next })
    }

    set((state) => ({
      pendingSpawnRollBarriers: new Map([
        ...state.pendingSpawnRollBarriers,
        ...entries.map((entry): [string, number] => [entry.id, state.localRollRequestSequence]),
      ]),
    }))
    socket.send(JSON.stringify({ type: 'spawn_dice', dice: entries }))
  },

  removeDice: (diceIds: string[]) => {
    get().sendMessage({ type: 'remove_dice', diceIds })
  },

  roll: (savedRollName?: string) => {
    // `typeof` rather than a truthiness check on purpose. This action is passed
    // straight to React event handlers (`onRoll`/`onClick`), so a future wiring
    // that forwards the handler by reference would hand a SyntheticEvent in as
    // the first argument. Serializing that would make the whole `roll` message
    // undeserializable server-side — a silently broken Roll button — so
    // anything that is not a real string is dropped here.
    const fromRecipe = typeof savedRollName === 'string'
    const name = fromRecipe ? savedRollName.trim() : ''
    // Count every call path (named base waves and anonymous HUD rolls) before
    // starting the observer or sending: worker transports may answer inline.
    const request = get().localRollRequestSequence + 1
    set((state) => ({
      localRollRequestSequence: request,
      pendingLocalRolls: [...state.pendingLocalRolls, request],
      roomActionError: null,
    }))
    // Roll now passes an empty name for an unsaved recipe. It owns the pending
    // start; only a separate HUD tap may supersede that start before its ack.
    if (!fromRecipe && !useDiceStore.getState().restartSavedRollExecution?.()) {
      useDiceStore.getState().cancelSavedRollExecution()
    }
    get().sendMessage(name.length > 0 ? { type: 'roll', savedRollName: name } : { type: 'roll' })
    if (get().roomActionError) {
      set((state) => ({ pendingLocalRolls: state.pendingLocalRolls.filter((id) => id !== request) }))
    }
  },

  clearRoomActionError: () => {
    set({ roomActionError: null })
  },

  updateColor: (color: string) => {
    get().sendMessage({ type: 'update_color', color })
  },

  updateSettings: (settings: RoomSettings) => {
    // Server authoritatively rejects non-host mutations; gate optimistically
    // in the UI via `isHost`, but the server remains the source of truth.
    get().sendMessage({ type: 'update_settings', settings })
  },

  setMotionControl: mode => changeHostSettings(get(), settings => withMotionControl(settings, mode)),
  setRoller: playerId => changeHostSettings(get(), settings => withRoller(settings, playerId)),
  setRoomTheme: themeId => changeHostSettings(get(), settings => withRoomTheme(settings, themeId)),
  setVisibility: visibility => changeHostSettings(get(), settings => withVisibility(settings, visibility)),
  setRoomName: name => changeHostSettings(get(), settings => withRoomName(settings, name)),

  setArena: ({ aspect, area }) => {
    // Host-only; the server re-validates. Sends a dedicated set_arena message;
    // the room replies with a broadcast arena_changed carrying the new bounds.
    if (!get().isHost) return
    get().sendMessage({ type: 'set_arena', aspect, area })
  },

  removePlayer: (playerId: string) => {
    if (!get().isHost || playerId === get().localPlayerId) return
    get().sendMessage({ type: 'remove_player', playerId })
  },

  sendMotionField: (field: [number, number, number], angularAccel?: [number, number, number]) => {
    // Optimistic policy gate: when motion is disabled room-wide there is nothing
    // to send. The server re-checks the policy and ownership authoritatively.
    if (getMotionControl(get().roomSettings) === 'off') return

    // Throttle the continuous stream so a moving phone doesn't flood the socket. A
    // zero field (motion stopping) skips the throttle so the dice stop promptly —
    // but only the FIRST zero after motion: a held-still phone (motion on, no shake)
    // emits a zero field every frame, and those must not flood the socket.
    const angular = angularAccel ?? [0, 0, 0]
    const isZero = field[0] === 0 && field[1] === 0 && field[2] === 0
      && angular[0] === 0 && angular[1] === 0 && angular[2] === 0
    const message = angularAccel === undefined
      ? { type: 'motion_field' as const, field }
      : { type: 'motion_field' as const, field, angularAccel }
    if (isZero) {
      if (lastMotionFieldWasZero) return
      lastMotionFieldWasZero = true
      lastMotionFieldSentAt = performance.now()
      get().sendMessage(message)
      return
    }

    const now = performance.now()
    if (now - lastMotionFieldSentAt < MOTION_FIELD_SEND_THROTTLE_MS) return
    lastMotionFieldSentAt = now
    lastMotionFieldWasZero = false

    get().sendMessage(message)
  },

  startDrag: (dieId, grabOffset, worldPosition) => {
    get().sendMessage({ type: 'drag_start', dieId, grabOffset, worldPosition })
  },

  moveDrag: (dieId, worldPosition) => {
    get().sendMessage({ type: 'drag_move', dieId, worldPosition })
  },

  endDrag: (dieId, velocityHistory) => {
    get().sendMessage({ type: 'drag_end', dieId, velocityHistory })
  },

  setSelectedPlayerId: (playerId: string | null) => {
    const current = get().selectedPlayerId
    set({ selectedPlayerId: current === playerId ? null : playerId })
  },

  setConnectionStatus: (status: ConnectionStatus) => {
    set({ connectionStatus: status })
  },

  reset: () => {
    useDiceStore.getState().cancelSavedRollExecution()
    clearReconnectTimer()
    lastMotionFieldSentAt = Number.NEGATIVE_INFINITY
    lastMotionFieldWasZero = false
    authRefreshRetryUsed = false
    set({
      ...createInitialState(),
      // `serverUrl` is connection configuration, not room state: leaving a room
      // must not forget which server the client is pointed at, or reconnecting
      // to a custom/self-hosted room server would silently fall back to the
      // default. Covered by "reset preserves serverUrl" in the store tests.
      serverUrl: get().serverUrl,
    })
  },
}))

function createDiceSpawnId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function removeResolvedPendingInventoryIds(
  pendingInventoryDieIds: Set<string>,
  dice: DiceState[],
  localPlayerId: string | null,
): Set<string> {
  if (pendingInventoryDieIds.size === 0) {
    return pendingInventoryDieIds
  }

  const resolvedInventoryDieIds = new Set(
    dice
      .filter((die) => !localPlayerId || die.ownerId === localPlayerId)
      .map((die) => die.presentation?.inventoryDieId)
      .filter((id): id is string => Boolean(id)),
  )
  if (resolvedInventoryDieIds.size === 0) {
    return pendingInventoryDieIds
  }

  return new Set(
    Array.from(pendingInventoryDieIds).filter((id) => !resolvedInventoryDieIds.has(id)),
  )
}

function diceStateToMultiplayerDie(d: DiceState): MultiplayerDie {
  return {
    id: d.id,
    ownerId: d.ownerId,
    diceType: d.diceType,
    presentation: d.presentation,
    position: d.position,
    rotation: d.rotation,
    targetPosition: d.position,
    targetRotation: d.rotation,
    prevPosition: d.position,
    prevRotation: d.rotation,
    isRolling: false,
    faceValue: null,
  }
}
