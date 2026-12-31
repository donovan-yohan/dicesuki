import { useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Crown, Dices, Ellipsis, LogOut, Plus, Users } from 'lucide-react'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { BottomSheet } from '../panels/BottomSheet'
import { connectionIndicator } from './connectionIndicator'
import { RoomShare } from './RoomShare'
import { RoomSizeControl } from './RoomSizeControl'
import {
  getMotionControl,
  getRoomCapacity,
  getRoller,
  getRoomThemeId,
  getRoomName,
  isRoomPublic,
  ROOM_NAME_MAX_LEN,
  type PlayerInfo,
} from '../../lib/multiplayerMessages'
import { RoomThemePicker } from './RoomThemePicker'
import {
  MOTION_CONTROL_LABELS,
  MOTION_CONTROL_DESCRIPTIONS,
  MOTION_CONTROL_OPTIONS,
} from '../../hooks/useRoomMotionNotices'

type View = 'players' | 'invite'

interface PlayerPanelProps {
  isOpen: boolean
  view?: View
  onClose?: () => void
  /** Navigate to solo after the store has released the seat. */
  onLeave?: () => void
}

export function PlayerPanel({ isOpen, view = 'players', onClose = () => {}, onLeave }: PlayerPanelProps) {
  const roomId = useMultiplayerStore((s) => s.roomId)
  const status = useMultiplayerStore((s) => s.connectionStatus)
  const players = useMultiplayerStore((s) => s.players)
  const hostId = useMultiplayerStore((s) => s.hostId)
  const roomSettings = useMultiplayerStore((s) => s.roomSettings)
  const disconnect = useMultiplayerStore((s) => s.disconnect)
  const [page, setPage] = useState(view)
  const content = useRef<HTMLDivElement>(null)
  const switched = useRef(false)
  useLayoutEffect(() => {
    if (isOpen) setPage(view)
  }, [isOpen, view])
  useLayoutEffect(() => {
    if (!switched.current) return
    switched.current = false
    content.current?.querySelector('button')?.focus()
  }, [page])

  function switchTo(next: View) {
    switched.current = true
    setPage(next)
  }

  const limit = getRoomCapacity(roomSettings)
  const title = page === 'invite' ? 'Invite players' : 'Players'
  const live = status === 'connected' && !!roomId
  const leave = (
    <button type="button" className="ds-button ds-quiet w-full" onClick={() => {
      disconnect()
      onClose()
      onLeave?.()
    }}>
      <LogOut size={18} aria-hidden /> Leave room
    </button>
  )

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title={title} height="auto"
      constrainToViewport handleOnlyDrag desktopClassName="ds-compact-sheet">
      <div key={roomId} ref={content} className="grid min-w-0 grid-cols-1 gap-4 text-theme-text" data-testid="player-roster">
        {!live ? (
          <>
            <p role="status">{status === 'connecting' ? 'Reconnecting…' : 'Room unavailable'}</p>
            {leave}
          </>
        ) : page === 'invite' ? (
          <>
            <RoomShare />
            <button type="button" className="ds-button ds-quiet" onClick={() => switchTo('players')}>
              <Users size={18} aria-hidden /> Players · {players.size} of {limit}
            </button>
          </>
        ) : (
          <>
            <div className="ds-inset flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <div className="text-sm font-semibold text-theme-text-secondary">
                  {isRoomPublic(roomSettings) ? 'Public' : 'Unlisted'} · {players.size} of {limit}
                </div>
                <code className="select-all font-mono text-lg font-bold tracking-widest">{roomId}</code>
              </div>
              <button type="button" className="ds-button ds-primary" onClick={() => switchTo('invite')}>
                <Plus size={19} aria-hidden /> Invite
              </button>
            </div>
            <section aria-label="Filter rolls by player">
              <h3 className="ds-label">Filter rolls by player</h3>
              <ul className="grid grid-cols-1 gap-2">
                {Array.from(players.values()).sort((a, b) => Number(b.id === hostId) - Number(a.id === hostId)).map(player => (
                  <PlayerRow key={player.id} player={player} onClose={onClose} />
                ))}
              </ul>
              {!players.size && <p role="status">Waiting for players…</p>}
            </section>
            <RoomSettings />
            {leave}
          </>
        )}
      </div>
    </BottomSheet>
  )
}

function PlayerRow({ player, onClose }: { player: PlayerInfo; onClose: () => void }) {
  const { id, displayName } = player
  const local = useMultiplayerStore(s => s.localPlayerId === id)
  const host = useMultiplayerStore(s => s.hostId === id)
  const roller = useMultiplayerStore(s => getRoller(s.roomSettings) === id)
  const selected = useMultiplayerStore(s => s.selectedPlayerId === id)
  const select = useMultiplayerStore(s => s.setSelectedPlayerId)
  const canManage = useMultiplayerStore(s => s.isHost)
  const setRoller = useMultiplayerStore(s => s.setRoller)
  const removePlayer = useMultiplayerStore(s => s.removePlayer)
  const [expanded, setExpanded] = useState(false)
  const offline = !local && player.connected === false
  const indicator = connectionIndicator(offline ? 'disconnected' : 'connected')

  return (
    <li className="min-w-0">
      <div className="flex items-center gap-2">
        <button type="button" className={`ds-button min-w-0 flex-1 ${selected ? 'ds-light' : 'ds-outline'}`}
          aria-label={`Filter by ${displayName}${host ? ', host' : ''}${local ? ' (you)' : ''}${roller ? ', rolling for the table' : ''}, ${indicator.label}`}
          aria-pressed={selected} onClick={() => { select(id); onClose() }}>
          <span aria-hidden className="h-5 w-5 shrink-0 rounded-full border-2 border-current" style={{ backgroundColor: player.color }} />
          <span className="min-w-0 flex-1 text-left">
            <bdi className="block truncate">{displayName}</bdi>
            <span className="flex flex-wrap items-center gap-x-2 whitespace-normal text-xs leading-4">
              {local && <span>(You)</span>}
              {host && <span className="inline-flex items-center gap-1"><Crown size={14} role="img" aria-label="Host" />Host</span>}
              {roller && <span className="inline-flex items-center gap-1"><Dices size={14} role="img" aria-label="Rolling for the table" />Roller</span>}
              {offline && <span>Disconnected</span>}
            </span>
          </span>
          {selected && <Check size={17} className="shrink-0" aria-hidden />}
          <span role="img" aria-label={indicator.label} className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: indicator.color }} />
        </button>
        {canManage && (
          <button type="button" className="ds-button min-w-11" aria-label={`Manage ${displayName}`}
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Ellipsis size={20} aria-hidden />
          </button>
        )}
      </div>
      {canManage && expanded && (
        <div className="ds-inset mt-2 grid grid-cols-1 gap-2 p-2">
          <bdi className="break-words px-2 text-sm font-semibold">{displayName}</bdi>
          <p className="px-2 text-sm text-theme-text-secondary">The roller controls everyone’s dice.</p>
          <button type="button" className="ds-button" data-testid={`roller-toggle-${id}`}
            aria-label={roller ? `Revoke roller from ${displayName}` : `Make ${displayName} the roller`}
            aria-pressed={roller} onClick={() => setRoller(roller ? null : id)}>
            <Dices size={18} aria-hidden /> {roller ? 'Revoke roller' : 'Make roller'}
          </button>
          {!local && (
            <button type="button" className="ds-button ds-quiet" data-testid={`remove-player-${id}`}
              aria-label={`Remove ${displayName} from room`} onClick={() => removePlayer(id)}>
              Remove from room
            </button>
          )}
        </div>
      )}
    </li>
  )
}

function RoomSettings() {
  const isHost = useMultiplayerStore(s => s.isHost)
  const settings = useMultiplayerStore(s => s.roomSettings)
  const setMotionControl = useMultiplayerStore(s => s.setMotionControl)
  const setRoomTheme = useMultiplayerStore(s => s.setRoomTheme)
  const setVisibility = useMultiplayerStore(s => s.setVisibility)
  const setRoomName = useMultiplayerStore(s => s.setRoomName)
  const motion = getMotionControl(settings)
  const listed = isRoomPublic(settings)
  const name = getRoomName(settings) ?? ''
  const [expanded, setExpanded] = useState(false)

  return (
    <div>
      <button type="button" className="ds-button ds-outline w-full" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {isHost ? 'Host settings' : 'Room settings'}
        <ChevronDown aria-hidden size={18} className={expanded ? 'rotate-180' : ''} />
      </button>
      {expanded && (
        <div className="mt-4 grid grid-cols-1 gap-5">
          <section data-testid="room-visibility">
            <h3 className="ds-label">Room visibility</h3>
            <div role="radiogroup" aria-label="Room visibility" className="grid grid-cols-2 gap-2">
              {(['unlisted', 'public'] as const).map(mode => {
                const active = listed === (mode === 'public')
                return (
                  <button key={mode} type="button" role="radio" aria-checked={active} disabled={!isHost}
                    data-testid={`visibility-${mode}`} className={`ds-button ${active ? 'ds-light' : ''}`}
                    onClick={() => setVisibility(mode)}>
                    {active && <Check size={16} aria-hidden />} {mode === 'public' ? 'Public' : 'Unlisted'}
                  </button>
                )
              })}
            </div>
            <p className="mt-3 text-sm text-theme-text-secondary">
              {listed ? 'Anyone can find and join this room.' : 'Only people with the link or code can join.'}
            </p>
            {listed && (isHost ? (
              <label className="mt-3 block">
                <span className="ds-label">Public room name</span>
                <input key={name} className="ds-field" defaultValue={name} maxLength={ROOM_NAME_MAX_LEN}
                  data-testid="room-name-input" onBlur={event => {
                    const draft = event.currentTarget.value.trim()
                    if (draft !== name) setRoomName(draft)
                  }} onKeyDown={event => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                  }} />
              </label>
            ) : name && <p className="mt-2 break-words font-semibold">{name}</p>)}
          </section>
          <RoomSizeControl disabled={!isHost} />
          <section data-testid="motion-control">
            <h3 className="ds-label">Shake to roll</h3>
            <div role="radiogroup" aria-label="Room motion mode" className="flex flex-wrap gap-2">
              {MOTION_CONTROL_OPTIONS.map(mode => (
                <button key={mode} type="button" role="radio" aria-checked={mode === motion} disabled={!isHost}
                  className={`ds-button grow ${mode === motion ? 'ds-light' : ''}`}
                  title={MOTION_CONTROL_DESCRIPTIONS[mode]} onClick={() => setMotionControl(mode)}>
                  {mode === motion && <Check size={16} aria-hidden />} {MOTION_CONTROL_LABELS[mode]}
                </button>
              ))}
            </div>
            <p className="mt-3 text-sm text-theme-text-secondary">{MOTION_CONTROL_DESCRIPTIONS[motion]}</p>
          </section>
          <section data-testid="room-theme-control">
            <h3 className="ds-label">Room theme</h3>
            <RoomThemePicker value={getRoomThemeId(settings)} onChange={setRoomTheme} disabled={!isHost} />
            <p className="mt-2 text-sm text-theme-text-secondary">Each player keeps their own dice skins.</p>
          </section>
        </div>
      )}
    </div>
  )
}
