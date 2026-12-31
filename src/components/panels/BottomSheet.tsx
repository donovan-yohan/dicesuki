import { ArrowLeft, X } from 'lucide-react'
import { motion, AnimatePresence, PanInfo, useDragControls } from 'framer-motion'
import { ReactNode, useEffect, useId, useRef } from 'react'
import { useFormViewport } from '../../hooks/useFormViewport'
import { shouldReduceMotion } from '../../animations/ui-transitions'

interface BottomSheetProps {
  isOpen: boolean
  onClose: () => void
  onBack?: () => void
  title: string
  height?: string // e.g., "80vh", "600px"
  children: ReactNode
  showHandle?: boolean // Show drag handle at top
  /**
   * Extra classes for the sheet container, intended for desktop-only widening
   * (e.g. `lg:mx-auto lg:max-w-5xl`). The sheet is `fixed` with `left-0
   * right-0`, so `mx-auto` plus a `max-w-*` centers it without touching the
   * transform framer-motion animates. Mobile layout is unaffected.
   */
  desktopClassName?: string
  /** Panels entered from another sheet can restore to a durable HUD trigger. */
  returnFocus?: () => HTMLElement | null
  handleOnlyDrag?: boolean
  constrainToViewport?: boolean
}

export function BottomSheet({
  isOpen,
  onClose,
  onBack,
  title,
  height = '80vh',
  children,
  showHandle = true,
  desktopClassName = '',
  returnFocus,
  handleOnlyDrag = false,
  constrainToViewport = false,
}: BottomSheetProps) {
  const dragControls = useDragControls()
  const { view, scrollRef } = useFormViewport<HTMLDivElement>(isOpen && constrainToViewport)
  const containerRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const returnFocusRef = useRef(returnFocus)
  returnFocusRef.current = returnFocus
  const reduceMotion = shouldReduceMotion()

  useEffect(() => {
    if (!isOpen) return

    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const sheet = containerRef.current
    const focusableSelector = [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'summary',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',')
    const focusFirst = () => {
      // A retained detail or fast keyboard interaction may already have placed
      // focus inside the sheet before this frame. Do not steal it back.
      if (sheet?.contains(document.activeElement)) return
      const first = sheet?.querySelector<HTMLElement>(focusableSelector)
      ;(first ?? sheet)?.focus()
    }
    const animationFrame = window.requestAnimationFrame(focusFirst)

    const handleKeyDown = (event: KeyboardEvent) => {
      // A nested modal owns focus and Escape while it is open, so the sheet
      // yields both rather than closing out from under it and pulling focus
      // back behind it. Same rule ShopPanel already applies to its own nested
      // modals; without it one Escape dismisses two dialogs at once.
      if (sheet?.querySelector('[role="dialog"][aria-modal="true"]')) return

      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !sheet) return

      const focusable = Array.from(
        sheet.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter(node => !constrainToViewport || node.getClientRects().length > 0)
      if (focusable.length === 0) {
        event.preventDefault()
        sheet.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !sheet.contains(document.activeElement))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(animationFrame)
      document.removeEventListener('keydown', handleKeyDown)
      ;(returnFocusRef.current?.() ?? previouslyFocusedRef.current)?.focus()
      previouslyFocusedRef.current = null
    }
  }, [isOpen, constrainToViewport])

  const sheetVariants = {
    hidden: {
      y: '100%',
      opacity: 0,
    },
    visible: {
      y: 0,
      opacity: 1,
      transition: {
        duration: reduceMotion ? 0 : 0.3,
        ease: [0.4, 0, 0.2, 1] as const, // easeOut cubic bezier
      },
    },
    exit: {
      y: '100%',
      opacity: 0,
      transition: {
        duration: reduceMotion ? 0 : 0.2,
        ease: [0.4, 0, 1, 1] as const, // easeIn cubic bezier
      },
    },
  }

  const backdropVariants = {
    hidden: { opacity: 0 },
    visible: { opacity: 1 },
    exit: { opacity: 0 },
  }

  // Handle drag to dismiss
  function handleDragEnd(_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) {
    const shouldClose = info.velocity.y > 500 || info.offset.y > 150
    if (shouldClose) {
      onClose()
    }
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div
            className="ds-scrim fixed inset-0 z-50"
            variants={backdropVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={onClose}
          />

          {/* Bottom Sheet */}
          <motion.div
            ref={containerRef}
            className={`theme-panel ds-sheet fixed bottom-0 left-0 right-0 z-50 flex flex-col overflow-hidden ${desktopClassName}`.trim()}
            data-short-view={constrainToViewport && view && view.height < 480 ? true : undefined}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            style={{
              height,
              bottom: constrainToViewport ? view?.bottom : undefined,
              maxHeight: constrainToViewport ? (view ? view.height * 0.95 : '95dvh') : '90vh',
            }}
            variants={sheetVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            drag={reduceMotion ? false : 'y'}
            dragControls={dragControls}
            dragListener={!handleOnlyDrag}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.5 }}
            onDragEnd={handleDragEnd}
          >
            {/* Drag Handle */}
            {showHandle && (
              <div className="sheet-handle flex justify-center py-2 cursor-grab active:cursor-grabbing" style={handleOnlyDrag ? { touchAction: 'none' } : undefined} onPointerDown={handleOnlyDrag ? event => dragControls.start(event) : undefined}>
                <div
                  className="w-12 h-1 rounded-full"
                  style={{ backgroundColor: 'var(--color-text-muted)' }}
                />
              </div>
            )}

            {/* Header */}
            <div
              className="sheet-header shrink-0 flex items-center justify-between px-4 pb-2"
            >
              {onBack && (
                <button type="button" aria-label="Back" className="ds-button ds-quiet" onClick={onBack}><ArrowLeft /></button>
              )}
              <h2
                id={titleId}
                className={`ds-title min-w-0 break-words ${onBack ? 'text-center' : ''}`}
              >
                {title}
              </h2>
              <button
                type="button"
                onClick={onClose}
                className="ds-button ds-quiet"
                aria-label="Close panel"
              >
                <X />
              </button>
            </div>

            {/* Content */}
            <div ref={scrollRef} data-sheet-content className={`min-h-0 overflow-y-auto overscroll-contain p-6 ${height === 'auto' ? '' : 'flex-1'} ${constrainToViewport ? 'pb-[max(24px,env(safe-area-inset-bottom))]' : ''}`}>
              {children}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
