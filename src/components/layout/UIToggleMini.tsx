import { Eye, EyeOff } from 'lucide-react'
import { HudIcon } from '../icons/HudIcon'

interface UIToggleMiniProps {
  onClick: () => void
  isVisible: boolean
}

/** Never moves, so the tap that clears the table is the same tap that brings the controls back. */
export function UIToggleMini({ onClick, isVisible }: UIToggleMiniProps) {
  const label = isVisible ? 'Hide UI' : 'Show UI'

  return (
    <button type="button" onClick={onClick} className="ds-button hud-button hud-piece hud-toggle" data-hidden={!isVisible || undefined}
      aria-label={label} title={label}>
      <HudIcon name="uiToggle" fallback={isVisible ? EyeOff : Eye} />
    </button>
  )
}
