import { motion, AnimatePresence } from 'framer-motion'
import { Dices, Hand } from 'lucide-react'
import { shouldReduceMotion } from '../../animations/ui-transitions'
import { useRoomPresenceNotices } from '../../hooks/useRoomPresenceNotices'
import { useRoomMotionNotices } from '../../hooks/useRoomMotionNotices'
import { useRoomRollerNotices } from '../../hooks/useRoomRollerNotices'

/**
 * Transient in-room notices, below the score: join/leave presence changes
 * and host-driven motion-mode changes. Driven entirely by the multiplayer store.
 */
export function RoomNotices() {
  const { notices, dismiss } = useRoomPresenceNotices()
  const { notices: motionNotices, dismiss: dismissMotion } = useRoomMotionNotices()
  const { notices: rollerNotices, dismiss: dismissRoller } = useRoomRollerNotices()
  const reduceMotion = shouldReduceMotion()

  const enter = !reduceMotion ? { y: -20, opacity: 0 } : { opacity: 0 }
  const shown = !reduceMotion ? { y: 0, opacity: 1 } : { opacity: 1 }

  return (
    <div
      className="empty:hidden max-w-full flex flex-col items-center gap-2 pointer-events-none [overflow-wrap:anywhere]"
      aria-live="polite"
      data-testid="room-notices"
    >
      <AnimatePresence initial={false}>
        {notices.map((notice) => (
          <motion.button
            key={notice.id}
            type="button"
            onClick={() => dismiss(notice.id)}
            className="ds-notice pointer-events-auto"
            initial={enter}
            animate={shown}
            exit={enter}
            transition={{ duration: 0.25, ease: 'easeOut' }}
          >
            <span aria-hidden className="player-dot" style={{ backgroundColor: notice.color }} />
            <span>
              <strong>{notice.displayName}</strong>{' '}
              {{
                join: 'joined',
                leave: 'left',
                disconnect: 'disconnected',
                reconnect: 'reconnected',
              }[notice.kind]}
            </span>
          </motion.button>
        ))}
        {motionNotices.map((notice) => (
          <motion.button
            key={notice.id}
            type="button"
            onClick={() => dismissMotion(notice.id)}
            className="ds-notice pointer-events-auto"
            data-testid="motion-notice"
            initial={enter}
            animate={shown}
            exit={enter}
            transition={{ duration: 0.25, ease: 'easeOut' }}
          >
            <Dices aria-hidden size={18} />
            <span>{notice.message}</span>
          </motion.button>
        ))}
        {rollerNotices.map((notice) => (
          <motion.button
            key={notice.id}
            type="button"
            onClick={() => dismissRoller(notice.id)}
            className="ds-notice pointer-events-auto"
            data-testid="roller-notice"
            initial={enter}
            animate={shown}
            exit={enter}
            transition={{ duration: 0.25, ease: 'easeOut' }}
          >
            <Hand aria-hidden size={18} />
            <span>{notice.message}</span>
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  )
}
