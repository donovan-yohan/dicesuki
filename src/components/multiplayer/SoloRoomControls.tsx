import { useId, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { BottomSheet } from '../panels/BottomSheet'
import { useIsPresent } from 'framer-motion'
import { Check, ChevronRight } from 'lucide-react'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { usePlayerIdentityStore } from '../../store/usePlayerIdentityStore'
import { JoinRoomForm, IdentityFields } from './RoomEntry'
import { confirmEntry, useEntryIdentity } from './roomAdmission'
import { presetForAspect, roomArena, TABLE_SIZES, type TableChoice } from '../../lib/arenaPresets'
import { useUIStore } from '../../store/useUIStore'
import { useOnlineStatus } from '../../hooks/useOnlineStatus'
import { useCreateRoom } from '../../hooks/useCreateRoom'
import {
  getRoomThemeId,
  ROOM_NAME_MAX_LEN,
  type RoomVisibility,
} from '../../lib/multiplayerMessages'
import { setPendingRoomSetup, type ArenaFootprint } from '../../lib/roomCarry'
import { COLDSTART_WAKING_TITLE, formatColdStartElapsed } from '../../lib/coldStartWait'
import { TableChoiceControl } from './RoomSizeControl'

interface SoloRoomControlsProps {
  active?: boolean
  onClose: () => void
}

type RoomPicker = NonNullable<Parameters<typeof JoinRoomForm>[0]['picker']>

// Public discovery is a step in this sheet, not a route out of the WASM table.
// The history entry belongs to this form only. No draft values go into the URL.
export function SoloRoomControls({ active = true, onClose }: SoloRoomControlsProps) {
  const location = useLocation()
  const navigate = useNavigate()
  const pickerId = useId()
  const browsing = location.state?.roomPicker === pickerId
  const back = () => navigate(-1)
  const close = () => {
    if (browsing) back()
    onClose()
  }
  return (
    <BottomSheet title={browsing ? 'Public rooms' : 'Rooms'}
      isOpen={active} onClose={close} onBack={browsing ? back : undefined}
      height="auto" desktopClassName="ds-compact-sheet" handleOnlyDrag constrainToViewport>
      <RoomForms picker={{
        browsing,
        back,
        open: () => navigate(location, { state: { ...location.state, roomPicker: pickerId } }),
      }} />
    </BottomSheet>
  )
}

function RoomForms({ picker }: { picker: RoomPicker }) {
  const present = useIsPresent()
  const [mode, setMode] = useState<'join' | 'create'>('join')
  // Held here so a typed name survives switching sides.
  const entry = useEntryIdentity()
  if (!present) return null
  return (
    <div data-testid="solo-room-controls">
      {!picker.browsing && (
        <div role="group" aria-label="Join or create" className="room-tabs">
          {(['join', 'create'] as const).map(side => (
            <button key={side} type="button" aria-pressed={mode === side} onClick={() => setMode(side)}>
              {side === 'join' ? 'Join' : 'Create'}
            </button>
          ))}
        </div>
      )}
      {mode === 'join' ? <JoinRoomForm entry={entry} picker={picker} /> : <CreateRoomForm {...entry} />}
    </div>
  )
}

function CreateRoomForm({ identity, fields }: ReturnType<typeof useEntryIdentity>) {
  const roomSettings = useMultiplayerStore(s => s.roomSettings)
  const [table, setTable] = useState<TableChoice>(() => ({ size: useUIStore.getState().tableSize, aspect: 9 / 16 }))
  const isOnline = useOnlineStatus()
  const submitting = useRef(false)
  // Carry the solo room's current look into the room we create (#76 path).
  const currentThemeId = getRoomThemeId(roomSettings)

  // Discovery is a local pre-choice until the room exists; applied host-side on join.
  const [pendingVisibility, setPendingVisibility] = useState<RoomVisibility>('unlisted')
  const [pendingName, setPendingName] = useState('')
  const isPublic = pendingVisibility === 'public'

  // Stash the carry setup only once the server assigns a room id (i.e. creation
  // succeeded), keyed to that exact room so it can never be applied to a
  // different room the user later joins. Snapshots the live dice + the solo
  // arena they were captured in at that moment.
  const { createRoom, isCreating, phase, wakingMessage, waitElapsedSeconds, error } = useCreateRoom({
    themeId: currentThemeId,
    onRoomCreated: (roomId) => {
      const state = useMultiplayerStore.getState()
      const dice = Array.from(state.dice.values()).map((die) => ({
        diceType: die.diceType,
        presentation: die.presentation,
        position: die.position,
        rotation: die.rotation,
      }))
      const engine = state.engineConfig
      const sourceArena: ArenaFootprint | null = engine
        ? { halfX: engine.arenaHalfX, halfZ: engine.arenaHalfZ }
        : null
      setPendingRoomSetup({
        roomId,
        dice,
        sourceArena,
        visibility: pendingVisibility,
        arena: roomArena(table),
        roomName: isPublic ? pendingName.trim() : '',
      })
      usePlayerIdentityStore.getState().setIdentity(identity)
      return confirmEntry(roomId, identity, 'create')
    },
  })

  const disabled = !isOnline || isCreating || !identity.displayName
  return (
    <form onSubmit={event => {
      event.preventDefault()
      if (disabled || submitting.current) return
      submitting.current = true
      void createRoom().finally(() => { submitting.current = false })
    }}>
      <fieldset disabled={isCreating} className="room-fields flex min-w-0 flex-col gap-4">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="New room visibility" data-testid="solo-room-visibility">
          {(['unlisted', 'public'] as const).map(mode => (
            <button key={mode} type="button" aria-pressed={pendingVisibility === mode}
              data-testid={`solo-visibility-${mode}`} onClick={() => setPendingVisibility(mode)}
              className={`ds-button ${pendingVisibility === mode ? 'ds-light' : ''}`}>
              {pendingVisibility === mode && <Check size={17} strokeWidth={3} aria-hidden />}
              {mode === 'public' ? 'Public' : 'Unlisted'}
            </button>
          ))}
        </div>
        <p className="text-sm text-theme-text-secondary">
          {isPublic ? 'Anyone can find and join this room in Public rooms.' : 'Only people with the link or code can join.'}
        </p>
        {isPublic && (
          <label className="block">
            <span className="ds-label">Public room name (optional)</span>
            <input className="ds-field" value={pendingName} maxLength={ROOM_NAME_MAX_LEN}
              data-testid="solo-room-name-input" onChange={e => setPendingName(e.target.value)} />
          </label>
        )}
        <IdentityFields {...fields} />
        {!isOnline && <p role="status">You’re offline. Reconnect to create a room.</p>}
        {phase === 'waking' && wakingMessage && (
          <p role="status" data-testid="go-online-waking" className="ds-inset p-3 text-sm">
            {wakingMessage} {formatColdStartElapsed(waitElapsedSeconds * 1000)}
          </p>
        )}
        {error && (
          <p role="alert" data-testid="go-online-error" className="ds-inset p-3">
            {error.kind === 'create-failed' ? 'Couldn’t create this room. Try again.' : 'Can’t reach the room server. Check your connection and try again.'}
          </p>
        )}
        <button type="submit" className="ds-button ds-primary w-full" disabled={disabled} data-testid="go-online-create">
          {phase === 'waking' ? `${COLDSTART_WAKING_TITLE}…` : isCreating ? 'Creating room…' : error ? 'Try again' : 'Create room'}
        </button>
        <details className="group">
          <summary className="ds-button ds-quiet list-none cursor-pointer [&::-webkit-details-marker]:hidden">
            Table · {TABLE_SIZES.find(({ id }) => id === table.size)!.label}, {presetForAspect(table.aspect) ?? 'my screen'} <ChevronRight aria-hidden size={18} className="group-open:rotate-90" />
          </summary>
          <TableChoiceControl value={table} onChange={setTable} disabled={isCreating} />
        </details>
      </fieldset>
    </form>
  )
}
