import type { DicePresentationMetadata } from '../lib/multiplayerMessages'
import type { DiceShape } from './diceShape'

export interface TableDieSummary extends DicePresentationMetadata {
  id: string
  type: DiceShape
  ownerName?: string
}
