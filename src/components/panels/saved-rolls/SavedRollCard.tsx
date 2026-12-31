import { useRef, useState } from 'react'
import { formulaError } from '../../../lib/rollFormula'
import { Dices, Ellipsis, Pencil, Star } from 'lucide-react'
import type { SavedRoll } from '../../../types/savedRolls'
import { formatSavedRoll, calculateSavedRollRange, getDiceEntryBadges } from '../../../lib/diceHelpers'
import { diceIssue, diceLabel } from '../../../lib/rollDiceLabels'
import { useInventoryStore } from '../../../store/useInventoryStore'

interface Props {
  roll: SavedRoll
  onRoll: (roll: SavedRoll) => void
  onEdit: (roll: SavedRoll) => void
  onDelete: (roll: SavedRoll) => void
  onToggleFavorite: (roll: SavedRoll) => void
  onDuplicate?: (roll: SavedRoll) => void
  onMove?: (roll: SavedRoll) => void
  describedBy?: string
  disabled?: boolean
}
export function SavedRollCard({ roll, onRoll, onEdit, onDelete, onToggleFavorite, onDuplicate, onMove, describedBy, disabled = false }: Props) {
  const owned = useInventoryStore(state => state.dice)
  const [expanded, setExpanded] = useState(false)
  const more = useRef<HTMLButtonElement>(null)
  const issue = formulaError(roll) ?? diceIssue(roll.dice, owned)
  const labels = roll.dice.map(entry => diceLabel(entry, owned)).filter(Boolean)
  const range = calculateSavedRollRange(roll)
  const badges = roll.dice.flatMap(getDiceEntryBadges)
  return (
    <article data-roll-id={roll.id} className="saved-recipe ds-inset" onKeyDown={event => {
      if (!expanded || event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      setExpanded(false)
      more.current?.focus()
    }}>
      <div className="flex gap-2 items-start">
        <div className="min-w-0 flex-1">
          <h3>{roll.name}</h3>
          <p className="text-lg text-theme-accent font-extrabold">{formatSavedRoll(roll, false)}</p>
          {!!labels.length && <p className="text-sm font-extrabold">{labels.join(' · ')}</p>}
        </div>
        <button type="button" onClick={() => onToggleFavorite(roll)} className="ds-button ds-quiet" aria-label={roll.isFavorite ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={!!roll.isFavorite}>
          <Star size={19} fill={roll.isFavorite ? 'currentColor' : 'none'} />
        </button>
      </div>
      {issue && <p className="text-sm font-bold">{issue}</p>}
      {roll.description && <p className="text-sm text-theme-text-secondary">{roll.description}</p>}
      <div className="flex items-start gap-2">
        <button type="button" data-roll-action onClick={() => onRoll(roll)} disabled={disabled || !!issue} aria-describedby={describedBy}
          aria-label={`Roll ${roll.name}`} className="ds-button ds-primary flex-1"><Dices size={19} />Roll</button>
        <button type="button" className="ds-button" onClick={() => onEdit(roll)} aria-label="Edit roll"><Pencil size={16} />Edit</button>
        <button type="button" ref={more} className="ds-button ds-quiet" aria-expanded={expanded}
          aria-label={`More actions for ${roll.name}`} onClick={() => setExpanded(value => !value)}><Ellipsis /></button>
      </div>
      {expanded && (
        <div className="recipe-options ds-panel">
          {!issue && !(range.open && roll.formula) && <p>Range: {range.min}-{range.max}{range.open ? '+' : ''}</p>}
          {!!badges.length && <p>{badges.join(' · ')}</p>}
          {!!roll.tags?.length && <p>{roll.tags.join(' · ')}</p>}
          {onDuplicate && <button type="button" className="ds-button" onClick={() => onDuplicate(roll)}>Duplicate</button>}
          {onMove && <button type="button" className="ds-button" onClick={() => onMove(roll)}>Move to group</button>}
          <button type="button" className="ds-button ds-quiet" onClick={() => onDelete(roll)}>Delete roll</button>
        </div>
      )}
    </article>
  )
}
