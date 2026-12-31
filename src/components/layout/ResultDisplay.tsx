import { Copy, Pencil, RotateCcw, X } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { dieChipLabel } from '../../lib/basicDice'
import { formatBonus } from '../../lib/diceHelpers'
import { derivePercentilePairs, groupPercentileResults, percentileSumCorrection } from '../../lib/percentileRolls'
import { removeExplosionDice } from '../../lib/savedRollExecution'
import { aggregateSavedRollPlan, facesFromSettled, getExplosionDiceIds } from '../../lib/savedRollPlan'
import { differsFromSaved, rollOnTable, tableRoll, toTableDie } from '../../lib/tableRoll'
import { useDiceStore } from '../../store/useDiceStore'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useSavedRollsStore } from '../../store/useSavedRollsStore'
import type { SavedRoll } from '../../types/savedRolls'
import type { TableDieSummary } from '../../types/tableDice'

interface ResultProps {
  tableDice?: TableDieSummary[]
  onEdit?: (roll: SavedRoll) => void
  inert?: boolean
  railOpen?: boolean
  /** The player hid the controls. Leaves the number and nothing to tap. */
  totalOnly?: boolean
  children?: ReactNode
}

interface Chip {
  id: string
  label: string
  /** Null while the die is still moving. */
  face: number | null
  /** What it adds to the total after clamps, bonuses and success counting. */
  score: number
  modifier: number
  dropped: boolean
}

/** Past this many, one chip per die says less than the dice themselves. */
const MAX_DIE_CHIPS = 6

function byType(chips: Chip[]) {
  const types = new Map<string, { count: number; score: number; moving: boolean }>()
  for (const { label, face, score, dropped } of chips) {
    if (dropped) continue
    const type = types.get(label) ?? { count: 0, score: 0, moving: false }
    types.set(label, { count: type.count + 1, score: type.score + score, moving: type.moving || face === null })
  }
  return [...types]
}

export function ResultDisplay({ tableDice = [], onEdit, inert, railOpen, totalOnly, children }: ResultProps) {
  const settled = useDiceStore(state => state.settledDice)
  const rolling = useDiceStore(state => state.rollingDice)
  const active = useDiceStore(state => state.activeSavedRoll)
  const throwing = useDiceStore(state => state.savedRollExecution !== null)
  const saved = useSavedRollsStore(state => state.savedRolls.find(roll => roll.id === active?.recipe?.id))
  const notice = useDiceStore(state => state.rollNotice)
  const selected = useMultiplayerStore(state => state.selectedPlayerId)
  const local = useMultiplayerStore(state => state.localPlayerId)
  const roomDice = useMultiplayerStore(state => state.dice)
  const players = useMultiplayerStore(state => state.players)
  const clearFilter = useMultiplayerStore(state => state.setSelectedPlayerId)
  const filter = local ? selected : null
  const peer = filter && filter !== local
  const roll = useMemo(() => {
    if (peer || !active) return null
    if (!active.recipe || !active.plan) return { ...active, edited: false }
    // Rerolls and explosions swap dice mid-throw. Those are never the player's edits, so go by the recipe alone.
    if (throwing) return { ...active, edited: differsFromSaved(active.recipe, active.recipe, saved) }
    const now = rollOnTable(active.recipe, active.plan, tableDice)
    return now && { ...active, ...now, edited: differsFromSaved(active.recipe, now.recipe, saved) }
  }, [peer, active, throwing, tableDice, saved])
  const filtered = useMemo(() => filter
    ? new Map([...settled].filter(([id]) => roomDice.get(id)?.ownerId === filter)) : settled,
  [filter, roomDice, settled])
  const spinning = [...rolling].filter(id => !filter || roomDice.get(id)?.ownerId === filter)
  const values = [...filtered.values()]
  const groups = groupPercentileResults(values)
  const others = [...roomDice.values()].filter(die => local && die.ownerId !== local && (!filter || filter === die.ownerId))
  // A peer shares faces and shapes, not ownership or a private roll definition.
  const copy = Boolean(peer || (others.length && !tableDice.length && !roll))
  const mixed = others.length > 0 && !copy
  // Bonuses are known only to whoever rolled. Leave them out of the table's total so everyone sees the same one.
  const scoring = mixed ? null : roll
  const aggregate = scoring?.plan ? aggregateSavedRollPlan(scoring.plan, facesFromSettled(filtered)) : null
  const bonus = scoring?.flatBonus ?? 0
  // Only loose dice need the double-zero correction. The plan already scores its own d100s.
  const loose = aggregate ? values.filter(die => !aggregate.dice.has(die.diceId)) : values
  const total = (aggregate?.total ?? bonus) + percentileSumCorrection(loose)
    + loose.reduce((sum, die) => sum + die.value + (scoring?.perDieBonuses.get(die.diceId) ?? 0), 0)

  const oneOwner = others.length > 0 && others.every(die => die.ownerId === others[0].ownerId)
  const roller = copy && oneOwner ? players.get(others[0].ownerId) : undefined
  const ownName = mixed || copy ? undefined : roll?.name
  const peerName = peer ? players.get(filter)?.displayName ?? 'Player' : undefined
  const title = roller ? `${roller.displayName} ${spinning.length ? 'rolling' : 'rolled'}`
    : peerName ?? (mixed || copy ? 'Table total' : ownName)
  const edited = Boolean(ownName && roll?.edited)
  const usingPeerDice = copy && others.length > 0
  const action = usingPeerDice ? 'Use these dice' : mixed ? 'Edit yours' : 'Edit roll'
  const score = spinning.length ? '?' : values.length ? String(total) : ''
  const privateScore = players.size > 1 && scoring && Boolean(bonus || scoring.plan?.formula || scoring.perDieBonuses.size || aggregate?.isSuccessCounting || aggregate?.droppedCount)

  const chips = groups.map((group): Chip => {
    const pair = group.kind === 'percentile'
    const die = pair ? group.ones : group.die
    const scored = aggregate?.dice.get(die.diceId)
    const zeroIsTen = die.value === 0 && scored && scoring?.plan?.entries.find(entry => entry.entryId === scored.entryId)?.d10ZeroIsTen
    const face = pair ? group.value : zeroIsTen ? 10 : die.value
    const modifier = scored?.bonus ?? ((scoring?.perDieBonuses.get(die.diceId) ?? 0)
      + (pair ? scoring?.perDieBonuses.get(group.tens.diceId) ?? 0 : 0))
    const dropped = Boolean(scored && !scored.kept)
    return {
      id: die.diceId, label: `${pair ? 'D100' : dieChipLabel(die.type, die.presentation)}${dropped ? ' (dropped)' : ''}`,
      face, modifier, dropped, score: scored ? scored.score ?? 0 : face + modifier,
    }
  })
  const moving = spinning.flatMap(id => roomDice.get(id) ?? [])
  const pairs = derivePercentilePairs(moving.map(die => ({ diceId: die.id, presentation: die.presentation })))
  for (const { id, diceType, presentation } of moving) {
    if (pairs.some(pair => pair.tensDieId === id)) continue
    const label = pairs.some(pair => pair.onesDieId === id) ? 'D100' : dieChipLabel(diceType, presentation)
    chips.push({ id, label, face: null, score: 0, modifier: 0, dropped: false })
  }
  // Dice land in any order. Keep the row still while they do.
  chips.sort((a, b) => parseInt(a.label.slice(1)) - parseInt(b.label.slice(1)) || a.id.localeCompare(b.id))
  const exploded = Boolean(roll?.plan && !throwing && !spinning.length && getExplosionDiceIds(roll.plan).length)
  const asked = roll?.plan?.entries.flatMap(entry => entry.groups).filter(group => group.memberIds.length).length ?? 0
  const showBreakdown = groups.length + spinning.length > 1 || !!roll || !!notice

  function edit() {
    if (!copy) return onEdit?.(roll?.recipe ?? tableRoll(tableDice))
    onEdit?.(tableRoll(others.map(({ id, diceType, presentation }) => toTableDie({
      id, diceType, presentation: { percentilePairId: presentation?.percentilePairId, percentileRole: presentation?.percentileRole },
    }))))
  }

  const number = <span data-testid="roll-grand-total" aria-live="polite" className="ticket-score" data-long={score.length > 4 || undefined}>{score}</span>
  if (totalOnly) return <div className="table-result theme-hud hud-piece">{number}</div>

  return (
    <div className="table-result theme-hud" data-rail={railOpen || undefined} inert={inert}>
      {score && (
        <button type="button" className="result-ticket hud-piece" data-testid="edit-table-roll" onClick={edit}
          aria-label={`${action}: ${title ? `${title}${edited ? ' (edited)' : ''}, ` : ''}${spinning.length ? 'rolling' : `total ${score}`}`}>
          {number}
          {title && <span className="ticket-name">
            {roller && <span className="player-dot" style={{ backgroundColor: roller.color }} />}
            <span className="line-clamp-2">{title}</span>
            {edited && <span className="ticket-edited">*</span>}
          </span>}
          {usingPeerDice ? <Copy size={14} /> : <Pencil size={14} />}
        </button>
      )}
      {(filter || privateScore) && (
        <div className="result-filter hud-piece">
          {!score && peerName && <span>{peerName}</span>}
          {!!privateScore && <span>Others see raw faces</span>}
          {filter && <button type="button" className="ds-button ds-quiet" onClick={() => clearFilter(null)}>
            {peer ? 'Show everyone' : 'Your dice'} <X size={16} />
          </button>}
        </div>
      )}
      <div className={showBreakdown ? 'result-breakdown hud-piece' : 'sr-only'}>
        {aggregate?.isSuccessCounting && !spinning.length && <span>{Math.abs(total) === 1 ? 'success' : 'successes'}</span>}
        {!!aggregate?.droppedCount && !spinning.length && <span data-testid="roll-dropped-hint">{aggregate.droppedCount} dropped</span>}
        {chips.length > MAX_DIE_CHIPS ? byType(chips).map(([label, { count, score: subtotal, moving }]) => (
          <span key={label} data-testid="result-type-chip" data-moving={moving || undefined}>
            <span>{count > 1 ? `${count} ${label}` : label}</span><strong>{moving ? '?' : subtotal}</strong>
          </span>
        )) : chips.map(({ id, label, face, modifier, dropped }) => face === null ? (
          <span key={id}><span>{label}</span><strong>?</strong></span>
        ) : (
          <span key={id} data-testid="result-die-chip" data-dropped={dropped}>
            <span title={label}>{label}</span><strong>{face}</strong>
            {!dropped && modifier !== 0 && <b>{formatBonus(modifier)}</b>}
          </span>
        ))}
        {!!bonus && !aggregate?.isSuccessCounting && <span><b>{formatBonus(bonus)}</b></span>}
      </div>
      {exploded && (
        <button type="button" className="ds-button ds-compact roll-reset hud-piece" onClick={removeExplosionDice}>
          <RotateCcw size={15} />Reset to {asked} {asked === 1 ? 'die' : 'dice'}
        </button>
      )}
      {notice && <div role="status" data-testid="roll-notice" className="ds-panel roll-notice hud-piece">{notice}</div>}
      {children}
    </div>
  )
}
