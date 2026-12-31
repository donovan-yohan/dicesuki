import { ChevronRight, Palette, Vibrate } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useHapticFeedback } from '../../hooks/useHapticFeedback'
import { TableSizeSetting } from '../multiplayer/RoomSizeControl'
import { ThemeSelector } from '../ThemeSelector'
import { AccountSection } from './AccountSection'
import { BottomSheet } from './BottomSheet'

interface SettingsPanelProps {
  isOpen: boolean
  onClose: () => void
}

export function SettingsPanel({ isOpen, onClose }: SettingsPanelProps) {
  return isOpen ? <Settings onClose={onClose} /> : null
}

function Settings({ onClose }: Pick<SettingsPanelProps, 'onClose'>) {
  const [choosing, setChoosing] = useState(false)
  const { isEnabled, isSupported, setEnabled } = useHapticFeedback()
  if (choosing) return <ThemeSelector isOpen onClose={() => setChoosing(false)} />

  return (
    <BottomSheet isOpen onClose={onClose} title="Settings" height="auto" handleOnlyDrag constrainToViewport
      desktopClassName="ds-compact-sheet" returnFocus={() => document.querySelector('button[aria-label="Table menu"]')}>
      <AccountSection />
      <div className="grid gap-3">
        <TableSizeSetting />
        <button type="button" className="ds-button settings-row" onClick={() => setChoosing(true)}>
          <Palette />
          <span>Change Theme<small>Table, dice and controls</small></span>
          <ChevronRight />
        </button>
        {isSupported && (
          <button type="button" className="ds-button settings-row" role="switch" aria-checked={isEnabled}
            aria-label="Toggle haptic feedback" onClick={() => setEnabled(!isEnabled)}>
            <Vibrate />
            <span>Haptic feedback<small>Vibrate when dice collide</small></span>
            <span className="settings-switch" aria-hidden="true" />
          </button>
        )}
      </div>
      <footer className="mt-3 flex justify-center">
        <Link className="ds-button ds-quiet" to="/terms">Terms</Link>
        <Link className="ds-button ds-quiet" to="/privacy">Privacy</Link>
      </footer>
    </BottomSheet>
  )
}
