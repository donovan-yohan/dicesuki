import { motion } from 'framer-motion'
import { X } from 'lucide-react'
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react'
import { shouldReduceMotion } from '../../animations/ui-transitions'
import type { DiceShape } from '../../types/diceShape'
import type { RenderDeviceTier } from '../../lib/renderLod'
import { isPaymentsEnabled } from '../../lib/paymentsConfig'
import { WalletConversionError } from '../../lib/walletBalances'
import { useAuthStore } from '../../store/useAuthStore'
import { useWalletStore } from '../../store/useWalletStore'
import {
  MAX_STANDARD_ROLL_CONVERSION_COUNT,
  STAR_BUNDLE_PREVIEWS,
  STARS_PER_STANDARD_ROLL,
} from '../economy/shopCatalog'
import { WalletBalanceSummary } from '../economy/WalletHud'
import { LunarPassCard } from './LunarPassCard'
import { PullBannerScreen } from './PullBannerScreen'

interface ShopPanelProps {
  isOpen: boolean
  onClose: () => void
  initialTab?: 'shop' | 'banners'
  onAddDie?: (type: DiceShape, inventoryDieId: string) => string | null
  tableDiceCount?: number
  deviceTier?: RenderDeviceTier
}

type ConversionNotice =
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string }
  | null

export const ShopPanel = memo(function ShopPanel({
  isOpen,
  onClose,
  initialTab = 'shop',
  onAddDie = () => null,
  tableDiceCount = 0,
  deviceTier = 'high',
}: ShopPanelProps) {
  const authStatus = useAuthStore(state => state.status)
  const signIn = useAuthStore(state => state.signInWithDiscord)
  const walletUserId = useWalletStore(state => state.userId)
  const promotionalStars = useWalletStore(state => state.wallet.stars.promotional)
  const paidStars = useWalletStore(state => state.wallet.stars.paid ?? 0)
  const dust = useWalletStore(state => state.wallet.dust.earned)
  const standardTickets = useWalletStore(state => state.tickets.standard_roll)
  const premiumTickets = useWalletStore(state => state.tickets.premium_roll)
  const stale = useWalletStore(state => state.stale)
  const subscription = useWalletStore(state => state.subscription)
  const refreshBalances = useWalletStore(state => state.refresh)
  const convertStars = useWalletStore(state => state.convertStarsToStandardRoll)
  const [quantity, setQuantity] = useState(1)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<ConversionNotice>(null)
  const [activeTab, setActiveTab] = useState<'shop' | 'banners'>(initialTab)
  const pendingRef = useRef(false)
  const dialogRef = useRef<HTMLElement>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const bannersTabId = useId()
  const shopTabId = useId()
  const bannersPanelId = useId()
  const shopPanelId = useId()
  onCloseRef.current = onClose
  const affordable = Math.floor(promotionalStars / STARS_PER_STANDARD_ROLL)
  const maximumConvertible = Math.min(
    affordable,
    MAX_STANDARD_ROLL_CONVERSION_COUNT,
  )
  const quantityCeiling = Math.max(1, maximumConvertible)
  const paymentsEnabled = isPaymentsEnabled()
  const reduceMotion = shouldReduceMotion()

  useEffect(() => {
    setQuantity(current => Math.min(Math.max(current, 1), quantityCeiling))
  }, [quantityCeiling])

  useEffect(() => {
    if (isOpen) setActiveTab(initialTab)
  }, [initialTab, isOpen])

  // Guests get the same shell, so they get the same focus trap and Escape.
  useEffect(() => {
    if (!isOpen) return

    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    const focusableSelector = [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',')
    const focusFirst = () => {
      const first = dialog?.querySelector<HTMLElement>(focusableSelector)
      ;(first ?? dialog)?.focus()
    }
    const animationFrame = window.requestAnimationFrame(focusFirst)

    const handleKeyDown = (event: KeyboardEvent) => {
      // A nested modal owns focus and Escape while it is open.
      const hasNestedModal = Boolean(dialog?.querySelector(
        '[role="dialog"][aria-modal="true"]',
      ))
      if (hasNestedModal) return

      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(focusableSelector),
      )
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(animationFrame)
      document.removeEventListener('keydown', handleKeyDown)
      previouslyFocusedRef.current?.focus()
      previouslyFocusedRef.current = null
    }
  }, [isOpen])

  const changeQuantity = useCallback((delta: number) => {
    setNotice(null)
    setQuantity(current => Math.min(Math.max(current + delta, 1), quantityCeiling))
  }, [quantityCeiling])

  const handleConvert = useCallback(async () => {
    if (
      pendingRef.current ||
      !walletUserId ||
      maximumConvertible < 1 ||
      quantity < 1 ||
      quantity > maximumConvertible
    ) {
      return
    }

    pendingRef.current = true
    setPending(true)
    setNotice(null)
    try {
      const receipt = await convertStars(quantity)
      setNotice({
        kind: 'success',
        message: `Converted ${receipt.rollCount} ${receipt.rollCount === 1 ? 'roll' : 'rolls'}. Balances updated.`,
      })
    } catch (error) {
      setNotice({
        kind: 'error',
        message: conversionErrorCopy(error),
      })
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }, [convertStars, maximumConvertible, quantity, walletUserId])

  if (!isOpen) return null

  const signedIn = authStatus === 'authenticated'

  return (
      <motion.section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shop-title"
        tabIndex={-1}
        className="theme-panel fixed inset-0 z-50 flex h-[100dvh] flex-col overflow-hidden bg-theme-bg text-theme-text"
        // No `exit`: the panel is unmounted by its own `isOpen` guard, so there
        // is no AnimatePresence that could ever play one.
        initial={{ y: reduceMotion ? 0 : '100%', opacity: reduceMotion ? 1 : 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: reduceMotion ? 0 : 0.3, ease: [0.4, 0, 0.2, 1] }}
      >
        {/* A sideways phone fits the title, tabs and close button on one row. */}
        <header className="shrink-0 border-b bg-theme-surface px-4 pt-2 short:flex short:flex-wrap short:items-center short:gap-x-4">
          <div className="flex min-h-11 items-center justify-between gap-3 short:contents">
            <h1 id="shop-title" className="ds-title">Shop</h1>
            <button
              type="button"
              className="ds-button ds-quiet short:order-1"
              onClick={onClose}
              aria-label="Close Shop"
            >
              <X />
            </button>
          </div>
          <nav role="tablist" aria-label="Shop sections" className="grid grid-cols-2 gap-2 short:flex-1">
            <button
              id={bannersTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'banners'}
              aria-controls={bannersPanelId}
              className={`min-h-11 border-b-2 font-bold ${activeTab === 'banners' ? 'border-theme-accent' : 'border-transparent'}`}
              onClick={() => setActiveTab('banners')}
            >
              Banners
            </button>
            <button
              id={shopTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'shop'}
              aria-controls={shopPanelId}
              className={`min-h-11 border-b-2 font-bold ${activeTab === 'shop' ? 'border-theme-accent' : 'border-transparent'}`}
              onClick={() => setActiveTab('shop')}
            >
              Wallet &amp; bundles
            </button>
          </nav>
          {/* The wallet block is account data — auth-gated, shell is not. */}
          {signedIn && (
            <div className="pb-3 pt-2 short:order-2 short:w-full">
              <WalletBalanceSummary
                stars={promotionalStars + paidStars}
                dust={dust}
                standardTickets={standardTickets}
                premiumTickets={premiumTickets}
                stale={stale}
              />
            </div>
          )}
        </header>

        {activeTab === 'banners' ? (
          <div
            id={bannersPanelId}
            role="tabpanel"
            aria-labelledby={bannersTabId}
            className="flex min-h-0 flex-1 flex-col"
          >
            <PullBannerScreen
              onAddDie={onAddDie}
              tableDiceCount={tableDiceCount}
              deviceTier={deviceTier}
            />
          </div>
        ) : (
          <div
            id={shopPanelId}
            role="tabpanel"
            aria-labelledby={shopTabId}
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-20 pt-5"
          >
        {!signedIn ? (
          <section aria-labelledby="conversion-heading" className="ds-panel flex flex-col gap-3 p-4">
            <h3 id="conversion-heading" className="text-lg font-bold">Stars → standard rolls</h3>
            <p className="text-sm text-theme-text-secondary">
              Sign in to hold Stars, convert them into standard rolls, and keep
              everything you pull.
            </p>
            <button type="button" className="ds-button ds-primary" onClick={() => void signIn()}>
              Sign in with Discord
            </button>
          </section>
        ) : (
        <section aria-labelledby="conversion-heading" className="ds-panel flex flex-col gap-3 p-4">
          <div>
            <h3 id="conversion-heading" className="text-lg font-bold">Stars → standard rolls</h3>
            <p className="mt-1 text-sm text-theme-text-secondary">
              {STARS_PER_STANDARD_ROLL} Stars = 1 standard roll
            </p>
            <p className="mt-1 text-xs text-theme-text-muted">
              {promotionalStars.toLocaleString()} promotional Stars available · up to {maximumConvertible.toLocaleString()} rolls
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Decrease roll quantity"
              onClick={() => changeQuantity(-1)}
              disabled={pending || quantity <= 1}
              className="ds-button"
            >
              −
            </button>
            <output aria-label="Roll quantity" className="min-w-12 text-center text-lg font-bold">
              {quantity}
            </output>
            <button
              type="button"
              aria-label="Increase roll quantity"
              onClick={() => changeQuantity(1)}
              disabled={
                pending ||
                maximumConvertible < 1 ||
                quantity >= maximumConvertible
              }
              className="ds-button"
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={handleConvert}
            disabled={
              pending ||
              !walletUserId ||
              maximumConvertible < 1 ||
              quantity > maximumConvertible
            }
            className="ds-button ds-primary"
          >
            {pending
              ? 'Converting…'
              : `Convert ${quantity * STARS_PER_STANDARD_ROLL} Stars`}
          </button>

          {notice && (
            <p
              role={notice.kind === 'error' ? 'alert' : 'status'}
              aria-live={notice.kind === 'success' ? 'polite' : undefined}
              className={`text-sm font-medium ${notice.kind === 'error' ? 'text-theme-error' : 'text-theme-text-secondary'}`}
            >
              {notice.message}
            </p>
          )}
        </section>
        )}

        <LunarPassCard
          key={`${walletUserId ?? 'none'}:${subscription?.subscriptionId ?? 'none'}`}
          userId={walletUserId}
          subscription={subscription}
          paymentsEnabled={paymentsEnabled}
          refreshBalances={refreshBalances}
        />

        {!paymentsEnabled && (
          <section aria-labelledby="bundle-heading" className="flex flex-col gap-3">
            <div>
              <h3 id="bundle-heading" className="text-lg font-bold">Star bundles</h3>
              <p className="mt-1 text-sm text-theme-text-muted">Coming soon</p>
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-3">
              {STAR_BUNDLE_PREVIEWS.map(bundle => (
                <button
                  key={bundle.sku}
                  type="button"
                  disabled
                  aria-label={`${bundle.name}: ${bundle.stars} Stars for $${bundle.priceUsd}, coming soon`}
                  className="ds-button flex-col items-start gap-1 p-3 text-left"
                >
                  <strong className="text-sm">{bundle.name}</strong>
                  <span className="text-sm">{bundle.stars.toLocaleString()} Stars</span>
                  <span className="text-xs">${bundle.priceUsd} · coming soon</span>
                </button>
              ))}
            </div>
          </section>
        )}
          </div>
        )}
      </motion.section>
  )
})

function conversionErrorCopy(error: unknown): string {
  if (!(error instanceof WalletConversionError)) {
    return 'Conversion failed. Please try again.'
  }

  switch (error.kind) {
    case 'invalid_request':
      return 'Choose a valid number of rolls and try again.'
    case 'insufficient_funds':
      return "You don't have enough Stars for that conversion."
    case 'rpc_failure':
      return 'Conversion failed. Please try again.'
    default:
      return 'Conversion failed. Please try again.'
  }
}

export default ShopPanel
