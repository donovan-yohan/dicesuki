import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Backpack, Menu, RotateCw, Settings, ShoppingBag, Users, X } from 'lucide-react'
import { EASING, shouldReduceMotion, TIMING } from '../../animations/ui-transitions'
import type { DiceShape } from '../../types/diceShape'
import { SOLO_WORKER_SERVER_URL, useMultiplayerStore } from '../../store/useMultiplayerStore'
import { getRoomCapacity } from '../../lib/multiplayerMessages'
import { HudIcon } from '../icons/HudIcon'
import { BottomNav } from './BottomNav'
import { DiceToolbar } from './DiceToolbar'
import { UIToggleMini } from './UIToggleMini'

export type RoomAction = 'rooms' | 'players' | 'invite'

export interface TableHudProps {
  isUIVisible: boolean
  isOverlayOpen: boolean
  hasMotion: boolean
  motionMode: boolean
  showShop: boolean
  isDiceManagerOpen: boolean
  canRoll: boolean
  children?: ReactNode
  onStartRoll: () => void
  onToggleUIVisibility: () => void
  onOpenDiceManager: () => void
  onOpenSavedRolls: () => void
  onOpenHistory: () => void
  onRoomAction: (action: RoomAction) => void
  onOpenSettings: () => void
  onOpenShop: () => void
  onRotateView: () => void
  onToggleMotion: () => void
  onRoll: () => void
  onAddDice: (type: DiceShape, inventoryDieId?: string) => void
  onClearAllDice: () => void
  onOpenInventory: () => void
}

function TableMenu({ showShop, onOpenSettings, onOpenInventory, onOpenShop, onRotateView }: TableHudProps) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const leave = (event: FocusEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', leave)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('focusin', leave)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  function choose(action?: () => void) {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
    action?.()
  }

  const transition = { duration: shouldReduceMotion() ? 0 : TIMING.fast, ease: EASING.smooth }

  return (
    <div ref={container} className="pointer-events-auto">
      <button ref={trigger} type="button" className="ds-button hud-button hud-piece table-menu-trigger" aria-label="Table menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X /> : <Menu />}
      </button>
      <AnimatePresence>
        {open && <motion.div key="backdrop" className="table-menu-backdrop" onClick={() => choose()} transition={transition}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, pointerEvents: 'none' }} />}
        {open && <motion.div key="menu" className="table-menu ds-panel" role="group" aria-label="Table options" transition={transition}
          initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%', pointerEvents: 'none' }}>
          <img src="/brand/dicesuki-wordmark.svg" alt="Dicesuki" draggable={false} />
          <button type="button" onClick={() => choose(onOpenSettings)}><HudIcon name="settings" fallback={Settings} />Settings</button>
          <button type="button" onClick={() => choose(onOpenInventory)}><Backpack />Inventory</button>
          {showShop && <button type="button" onClick={() => choose(onOpenShop)}><HudIcon name="shop" fallback={ShoppingBag} />Shop</button>}
          <button type="button" aria-label="Rotate view 90 degrees" data-testid="rotate-view-button" onClick={() => choose(onRotateView)}><HudIcon name="rotate" fallback={RotateCw} />Rotate view</button>
        </motion.div>}
      </AnimatePresence>
    </div>
  )
}

export function TableHud(props: TableHudProps) {
  const { isUIVisible, isOverlayOpen, isDiceManagerOpen, onRoomAction } = props
  const roomId = useMultiplayerStore(state => state.roomId)
  const solo = useMultiplayerStore(state => state.serverUrl === SOLO_WORKER_SERVER_URL)
  const connected = useMultiplayerStore(state => state.connectionStatus === 'connected')
  const count = useMultiplayerStore(state => state.players.size)
  const limit = useMultiplayerStore(state => getRoomCapacity(state.roomSettings))

  return (
    <div className="theme-hud table-controls" data-rail={isDiceManagerOpen || undefined} inert={isOverlayOpen}>
      <div aria-hidden="true" className="table-rim" />
      <header className="table-header">
        {isUIVisible && <TableMenu {...props} />}
        <div className="table-corner">
          <UIToggleMini onClick={props.onToggleUIVisibility} isVisible={isUIVisible} />
          {isUIVisible && (solo ? (
            <button type="button" className="ds-button hud-button hud-piece" aria-label="Rooms" title="Rooms" onClick={() => onRoomAction('rooms')}>
              <HudIcon name="profile" fallback={Users} />
            </button>
          ) : connected && roomId ? (
            <button type="button" className="ds-button hud-button hud-piece room-button" title={`Room ${roomId}`}
              aria-label={`Players in room ${roomId}, ${count} of ${limit}`} onClick={() => onRoomAction('players')}>
              <HudIcon name="profile" fallback={Users} /><span>{count}/{limit}</span>
            </button>
          ) : <span className="room-status" role="status">Reconnecting…</span>)}
        </div>
      </header>
      {props.children}
      {isUIVisible && <BottomNav
        onOpenDiceManager={props.onOpenDiceManager}
        onOpenSavedRolls={props.onOpenSavedRolls}
        onOpenHistory={props.onOpenHistory}
        onRoll={props.onRoll}
        onStartRoll={props.onStartRoll}
        canRoll={props.canRoll}
        diceManagerOpen={isDiceManagerOpen}
        motionMode={props.motionMode}
        onToggleMotion={props.hasMotion ? props.onToggleMotion : undefined}
      />}
      <DiceToolbar
        isOpen={isUIVisible && isDiceManagerOpen && !isOverlayOpen}
        onAddDice={props.onAddDice}
        onClearAllDice={props.onClearAllDice}
        onOpenInventory={props.onOpenInventory}
      />
    </div>
  )
}
