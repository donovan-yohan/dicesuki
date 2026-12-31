import { useId, useState, type ReactNode } from 'react'
import { formatSavedRoll } from '../../../lib/diceHelpers'
import { diceLabel } from '../../../lib/rollDiceLabels'
import type { InventoryDie } from '../../../types/inventory'
import type { SavedRoll } from '../../../types/savedRolls'

interface NameFormProps {
  preview: SavedRoll
  owned: InventoryDie[]
  editing: boolean
  invalid: boolean
  guest: boolean
  name: string
  description: string
  onName: (name: string) => void
  onDescription: (description: string) => void
  onCopy: () => void
  onSave: () => void
  children: ReactNode
}

export function RollNameForm({
  preview, owned, editing, invalid, guest, name, description, onName, onDescription, onCopy, onSave, children,
}: NameFormProps) {
  const nameIssue = useId()
  const [touched, setTouched] = useState(false)
  return (
    <form className="roll-editor" onSubmit={event => { event.preventDefault(); onSave() }}>
      <div className="roll-name-preview ds-inset p-3 [overflow-wrap:anywhere]">
        <div className="font-black text-lg">{formatSavedRoll(preview, false)}</div>
        <p className="text-sm text-theme-text-secondary">{preview.dice.map(entry => diceLabel(entry, owned)).filter(Boolean).join(' · ')}</p>
      </div>
      <label><span className="ds-label">Roll name</span>
        <input className="ds-field" aria-label="Roll name" value={name} enterKeyHint="done" autoComplete="off" maxLength={100}
          aria-describedby={touched && !name.trim() ? nameIssue : undefined}
          aria-invalid={touched && !name.trim()} onBlur={() => setTouched(true)} onChange={event => onName(event.target.value)} />
      </label>
      {touched && !name.trim() && <p id={nameIssue} role="alert" className="text-sm">Enter a roll name.</p>}
      <label><span className="ds-label">Description (optional)</span>
        <input className="ds-field" enterKeyHint="done" value={description} maxLength={500} onChange={event => onDescription(event.target.value)} />
      </label>
      <p className="text-sm text-theme-text-secondary">{guest ? 'Personal rolls · On this device' : 'Personal rolls · Your account'}</p>
      {children}
      <button type="submit" className="ds-button ds-primary" disabled={invalid || !name.trim()}>{editing ? 'Update roll' : 'Save roll'}</button>
      {editing && <button type="button" className="ds-button ds-quiet" onClick={onCopy}>Save a copy</button>}
    </form>
  )
}
