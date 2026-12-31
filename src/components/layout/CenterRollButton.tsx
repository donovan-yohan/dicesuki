import { Dices, Plus } from 'lucide-react'
import { HudIcon } from '../icons/HudIcon'

interface CenterRollButtonProps {
  onClick: () => void
  empty: boolean
}

export function CenterRollButton({ onClick, empty }: CenterRollButtonProps) {
  return (
    <button
      type="button"
      onClick={() => onClick()}
      className="ds-button ds-primary hud-piece"
      data-nav-item="ROLL"
      aria-label={empty ? 'New roll' : 'Roll dice'}
    >
      {empty ? <><Plus size={18} />New roll</> : (
        <><HudIcon name="roll" fallback={Dices} className="h-5 w-5" />Roll</>
      )}
    </button>
  )
}
