import { History, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useDiceStore, type RollSnapshot } from '../../store/useDiceStore'
import { groupPercentileResults } from '../../lib/percentileRolls'
import { dieChipLabel } from '../../lib/basicDice'
import { BottomSheet } from './BottomSheet'

interface HistoryPanelProps {
  isOpen: boolean
  onClose: () => void
}

export function HistoryPanel({ isOpen, onClose }: HistoryPanelProps) {
  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Roll History" height="auto"
      handleOnlyDrag constrainToViewport desktopClassName="ds-compact-sheet">
      {isOpen && <HistoryList />}
    </BottomSheet>
  )
}

function HistoryList() {
  const rolls = useDiceStore(state => state.rollHistory)
  const [confirmThrough, setConfirmThrough] = useState<string | null>(null)
  const latestId = rolls.at(-1)?.id

  if (!rolls.length) return (
    <div className="ds-inset flex flex-col items-center gap-2 px-4 py-8 text-center">
      <History size={32} aria-hidden="true" />
      <h3 className="text-lg font-extrabold">No rolls yet</h3>
      <p className="text-sm text-theme-text-secondary">Roll the dice to see the result here.</p>
    </div>
  )

  return (
    <>
      <ol className="grid gap-3" aria-label="Newest rolls first">
        {[...rolls].reverse().map((roll, index) => (
          <li className="ds-inset min-w-0 p-4" key={roll.id} data-testid="history-roll">
            <HistoryResult roll={roll} number={rolls.length - index} />
          </li>
        ))}
      </ol>
      {latestId && confirmThrough === latestId ? (
        <div className="mt-4 grid grid-cols-2 gap-2" role="group" aria-label="Clear all history?">
          <button type="button" className="ds-button ds-outline" onClick={() => setConfirmThrough(null)}>Cancel</button>
          <button type="button" className="ds-button ds-primary" onClick={() => useDiceStore.getState().clearHistory()}>Clear all</button>
        </div>
      ) : (
        <button type="button" className="ds-button ds-quiet mt-3 w-full" onClick={() => setConfirmThrough(latestId ?? null)}>
          <Trash2 size={18} />Clear history
        </button>
      )}
    </>
  )
}

function HistoryResult({ roll, number }: { roll: RollSnapshot; number: number }) {
  const played = new Date(roll.timestamp)
  return (
    <>
      <div className="history-ticket">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-theme-text-secondary">
            {roll.player ? (
              <span className="flex min-w-0 items-center gap-1.5 font-extrabold">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: roll.player.color }} />
                <span className="truncate">{roll.player.displayName}</span>
              </span>
            ) : <span>Roll #{number}</span>}
            {Number.isFinite(played.getTime()) && (
              <time dateTime={played.toISOString()}>{played.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
            )}
          </div>
          {roll.calculation?.name && <h3 className="mt-1 text-lg font-extrabold">{roll.calculation.name}</h3>}
          {roll.calculation && <p className="font-bold">{roll.calculation.formula}</p>}
        </div>
        <strong data-testid="history-total">{roll.sum}</strong>
      </div>
      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Dice faces">
        {groupPercentileResults(roll.dice).map(group => {
          const pair = group.kind === 'percentile'
          const die = pair ? group.tens : group.die
          const label = pair ? 'D100' : dieChipLabel(die.type, die.presentation)
          const detail = pair ? `${group.tens.value.toString().padStart(2, '0')} + ${group.ones.value}`
            : die.presentation?.inventoryDieId
              ? [die.type.toUpperCase(), die.presentation.rarity].filter(Boolean).join(' · ') : null
          return (
            <li key={die.diceId} className="history-face">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span>{label}</span>
                {detail && <span className="block text-xs">{detail}</span>}
              </span>
              <strong>{pair ? group.value : die.value}</strong>
            </li>
          )
        })}
      </ul>
    </>
  )
}
