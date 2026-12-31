import { Bookmark, Box, History, Smartphone } from 'lucide-react'
import { HudIcon } from '../icons/HudIcon'
import { CenterRollButton } from './CenterRollButton'

interface BottomNavProps {
  onOpenDiceManager: () => void
  onOpenSavedRolls: () => void
  onOpenHistory: () => void
  onRoll: () => void
  onStartRoll: () => void
  canRoll: boolean
  diceManagerOpen?: boolean
  motionMode?: boolean
  /** Absent where there is nothing to shake. */
  onToggleMotion?: () => void
}

export function BottomNav({
  onOpenDiceManager, onOpenSavedRolls, onOpenHistory, onRoll, onStartRoll, canRoll, diceManagerOpen = false,
  motionMode = false, onToggleMotion,
}: BottomNavProps) {
  return (
    <nav className="theme-hud table-dock" aria-label="Table actions">
      <button type="button" className="ds-button hud-button hud-piece" data-nav-item="Dice Manager" aria-label="Manage Dice" title="Dice" aria-expanded={diceManagerOpen} onClick={onOpenDiceManager}>
        <HudIcon name="dice" fallback={Box} />
      </button>
      <button type="button" className="ds-button hud-button hud-piece" data-nav-item="Saved Rolls" aria-label="Saved rolls" title="Saved rolls" onClick={onOpenSavedRolls}>
        <HudIcon name="savedRolls" fallback={Bookmark} />
      </button>
      <CenterRollButton onClick={canRoll ? onRoll : onStartRoll} empty={!canRoll} />
      <button type="button" className="ds-button hud-button hud-piece" data-nav-item="Roll History" aria-label="Roll History" title="Roll history" onClick={onOpenHistory}>
        <HudIcon name="history" fallback={History} />
      </button>
      {onToggleMotion && (
        <button type="button" className="ds-button hud-button hud-piece" data-nav-item="Shake" aria-label="Shake to roll" title="Shake to roll" aria-pressed={motionMode} onClick={onToggleMotion}>
          <HudIcon name="motion" fallback={Smartphone} />
        </button>
      )}
    </nav>
  )
}
