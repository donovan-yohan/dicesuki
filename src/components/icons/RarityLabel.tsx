import type { DieRarity } from '../../types/inventory'

/** Rarity as readable text with its color beside it, since no fixed set of colors reads on every theme. */
export function RarityLabel({ rarity, color }: { rarity: DieRarity; color: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 capitalize">
      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      {rarity}
    </span>
  )
}
