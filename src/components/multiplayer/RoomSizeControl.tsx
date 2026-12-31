import { useId } from 'react'
import { useEngineConfig } from '../../config/engineConfig'
import {
  ARENA_PRESETS, presetForAspect, roomArena, roomTableSize, soloArena, soloTableSizes, TABLE_SIZES, windowAspect,
  type TableChoice, type TableSizeId,
} from '../../lib/arenaPresets'
import { SOLO_WORKER_SERVER_URL, useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useUIStore } from '../../store/useUIStore'

interface TableSizesProps {
  value: TableSizeId
  onChange: (size: TableSizeId) => void
  labelledBy: string
  disabled?: boolean
  available?: ReadonlySet<TableSizeId>
}

/** The same box four times, with a die drawn to scale in each. */
function TableSizes({ value, onChange, labelledBy, disabled, available }: TableSizesProps) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="table-sizes">
      {TABLE_SIZES.map(({ id, label, scale }) => {
        const die = 13 / scale
        return (
          <button key={id} type="button" role="radio" aria-checked={id === value} data-testid={`table-size-${id}`}
            disabled={disabled || (available && !available.has(id))} onClick={() => onChange(id)}
            className={`ds-button ${id === value ? 'ds-light' : ''}`}>
            <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
              <rect x="1.5" y="1.5" width="29" height="29" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
              <rect x={16 - die / 2} y={16 - die / 2} width={die} height={die} rx={die / 6} fill="currentColor" />
            </svg>
            {label}
          </button>
        )
      })}
    </div>
  )
}

interface TableChoiceControlProps {
  value: TableChoice
  onChange: (choice: TableChoice) => void
  /** Non-host view: show the current table read-only (Shared-ADR-009 host-only). */
  disabled?: boolean
}

/** Size and shape of a shared table. Changing one keeps the other. */
export function TableChoiceControl({ value, onChange, disabled = false }: TableChoiceControlProps) {
  const id = useId()
  const preset = presetForAspect(value.aspect)
  const fitted = !preset && Math.abs(value.aspect - windowAspect()) < 0.02
  return (
    <div className="flex flex-col gap-2" data-testid="room-size-control">
      <h3 id={`${id}-size`} className="ds-label">Table size</h3>
      <TableSizes labelledBy={`${id}-size`} value={value.size} disabled={disabled} onChange={size => onChange({ ...value, size })} />
      <h3 id={`${id}-shape`} className="ds-label mt-2">Table shape</h3>
      <div role="radiogroup" aria-labelledby={`${id}-shape`} className="arena-choices">
        {ARENA_PRESETS.map(({ id, label, aspect }) => (
          <button key={id} type="button" role="radio" aria-checked={id === preset} disabled={disabled} title={label}
            data-testid={`arena-preset-${id}`} onClick={() => onChange({ ...value, aspect })}
            className={`ds-button ${id === preset ? 'ds-light' : ''}`}>{id}</button>
        ))}
        <button type="button" role="radio" aria-checked={fitted} disabled={disabled} data-testid="arena-preset-fit"
          onClick={() => onChange({ ...value, aspect: windowAspect() })} className={`ds-button ${fitted ? 'ds-light' : ''}`}>
          Fit my screen
        </button>
      </div>
    </div>
  )
}

/** Live control for the room's one shared table. The server resizes it and tells everyone. */
export function RoomSizeControl({ disabled = false }: { disabled?: boolean }) {
  const walls = useEngineConfig()
  const setArena = useMultiplayerStore(s => s.setArena)
  if (!walls) return null
  const value = { size: roomTableSize(walls.arenaHalfX, walls.arenaHalfZ), aspect: walls.arenaHalfX / walls.arenaHalfZ }
  return <TableChoiceControl value={value} disabled={disabled} onChange={choice => setArena(roomArena(choice))} />
}

/** Settings entry. Solo keeps the shape of the screen and remembers the size on this device. */
export function TableSizeSetting() {
  const id = useId()
  const walls = useEngineConfig()
  const solo = useMultiplayerStore(s => s.serverUrl === SOLO_WORKER_SERVER_URL)
  const isHost = useMultiplayerStore(s => s.isHost)
  const setArena = useMultiplayerStore(s => s.setArena)
  const { tableSize, setTableSize } = useUIStore()
  if (!walls || !isHost) return null

  function choose(size: TableSizeId) {
    if (!walls) return
    if (!solo) {
      setArena(roomArena({ size, aspect: walls.arenaHalfX / walls.arenaHalfZ }))
      return
    }
    setTableSize(size)
    const arena = soloArena(size, window.innerWidth, window.innerHeight, walls)
    if (arena) setArena(arena)
  }

  return (
    <section>
      <h3 id={id} className="ds-label">Table size</h3>
      <TableSizes labelledBy={id} value={solo ? tableSize : roomTableSize(walls.arenaHalfX, walls.arenaHalfZ)}
        available={solo ? soloTableSizes(window.innerWidth, window.innerHeight) : undefined} onChange={choose} />
      {!solo && <p className="mt-2 text-sm text-theme-text-secondary">Changes the table for everyone.</p>}
    </section>
  )
}
