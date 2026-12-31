import { memo } from 'react'
import { CurrencyGlyph, type CurrencyKind } from './CurrencyGlyph'

export interface WalletBalanceSummaryProps {
  stars: number
  dust: number
  standardTickets: number
  premiumTickets?: number
  stale?: boolean
}

export const WalletBalanceSummary = memo(function WalletBalanceSummary({
  stars,
  dust,
  standardTickets,
  premiumTickets = 0,
  stale = false,
}: WalletBalanceSummaryProps) {
  const balances: Balance[] = [
    { label: 'Stars', value: stars, kind: 'stars' },
    { label: 'Dust', value: dust, kind: 'dust' },
    {
      label: 'Standard rolls',
      compactLabel: 'Rolls',
      value: standardTickets,
      kind: 'roll',
    },
  ]

  if (premiumTickets > 0) {
    balances.push({ label: 'Premium rolls', value: premiumTickets, kind: 'roll' })
  }

  // Three balances fit in one compact row on a phone. When a premium balance is
  // present, a slightly wider minimum keeps the four balances in a legible 2×2
  // grid until there is room for all four across.
  const minimumCellWidth = premiumTickets > 0 ? '7.5rem' : '5rem'

  return (
    <section aria-label="Wallet balances" className="ds-panel w-full p-2">
      <ul
        aria-label="Available balances"
        className="grid gap-2"
        style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(${minimumCellWidth}, 100%), 1fr))` }}
      >
        {balances.map(balance => (
          <BalanceCell key={balance.label} {...balance} />
        ))}
      </ul>
      {stale && (
        <span role="status" aria-live="polite" className="mt-1.5 block text-xs text-theme-text-muted">
          Balances may be stale
        </span>
      )}
    </section>
  )
})

interface Balance {
  label: string
  compactLabel?: string
  value: number
  kind: CurrencyKind
}

function BalanceCell({ label, compactLabel = label, value, kind }: Balance) {
  const formattedValue = value.toLocaleString()

  return (
    <li
      data-testid={`wallet-${label.toLowerCase().replace(/\s+/g, '-')}`}
      aria-label={`${label}: ${formattedValue}`}
      className="ds-inset grid min-w-0 gap-1 p-1.5 text-xs"
    >
      <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-theme-text-secondary">
        <CurrencyGlyph kind={kind} size={14} />
        {compactLabel}
      </span>
      <strong className="text-sm tabular-nums">{formattedValue}</strong>
    </li>
  )
}
