import type { DiceEntry } from '../types/savedRolls'
import { getEntryMax, getEntryMin, hasKeepDrop, KEEP_MODE_DEFAULT } from './diceHelpers'
import { isPercentileEntry } from './percentileRolls'
import { setCount } from './rollDraft'
import { getEntrySlotSummary } from './rollSources'

export type RuleId = 'best' | 'worst' | 'reroll' | 'explode' | 'minimum' | 'maximum' | 'success'

export interface DiceRule {
  id: RuleId
  label: string
  /** Null while the rule is off. */
  value: number | null
  min: number
  max: number
  /** What tapping the rule turns it on at. */
  start: number
  /** Half of a d100 pair can't reroll or explode. */
  blocked?: boolean
}

/** What a player can do to one group of dice that brackets can't say. */
export function diceRules(entry: DiceEntry): DiceRule[] {
  const [low, high] = [getEntryMin(entry), getEntryMax(entry)]
  const total = getEntrySlotSummary(entry).total
  const mode = hasKeepDrop(entry) ? entry.keepMode ?? KEEP_MODE_DEFAULT : null
  const keep = { min: 1, max: Math.max(1, total - 1), start: Math.max(1, total - 1) }
  const blocked = isPercentileEntry(entry)
  const explode = entry.exploding?.on === 'max' ? high : entry.exploding?.on
  return [
    { id: 'best', label: 'Keep best', value: mode === 'highest' ? entry.quantity : null, ...keep },
    { id: 'worst', label: 'Keep worst', value: mode === 'lowest' ? entry.quantity : null, ...keep },
    { id: 'reroll', label: 'Reroll ≤', value: blocked ? null : entry.reroll?.value ?? null, min: low, max: high - 1, start: 1, blocked },
    { id: 'explode', label: 'Explode on', value: blocked ? null : explode ?? null, min: low, max: high, start: high, blocked },
    { id: 'minimum', label: 'At least', value: entry.minimum ?? null, min: low, max: entry.maximum ?? high, start: Math.min(2, entry.maximum ?? high) },
    { id: 'maximum', label: 'At most', value: entry.maximum ?? null, min: entry.minimum ?? low, max: high, start: Math.max(high - 1, entry.minimum ?? low) },
    { id: 'success', label: 'Count successes ≥', value: entry.countSuccesses?.targetNumber ?? null, min: low, max: high, start: Math.max(2, high - 1) },
  ]
}

/** Set a rule, or turn it off with null. Keeping some of a single die rolls a second one, which is advantage. */
export function setRule(entry: DiceEntry, id: RuleId, value: number | null): DiceEntry {
  switch (id) {
    case 'best':
    case 'worst': {
      const total = getEntrySlotSummary(entry).total
      if (value === null) return { ...entry, quantity: total, rollCount: undefined, keepMode: undefined }
      const rolled = Math.max(2, total)
      const grown = setCount(entry, rolled)
      return { ...grown, rollCount: rolled, quantity: Math.min(value, rolled - 1), keepMode: id === 'best' ? 'highest' : 'lowest' }
    }
    case 'reroll': return { ...entry, reroll: value === null ? undefined : { condition: 'lessOrEqual', value, maxRerolls: 1 } }
    case 'explode': return { ...entry, exploding: value === null ? undefined : { ...entry.exploding, on: value === getEntryMax(entry) ? 'max' : value } }
    case 'minimum': return { ...entry, minimum: value ?? undefined }
    case 'maximum': return { ...entry, maximum: value ?? undefined }
    case 'success': return { ...entry, countSuccesses: value === null ? undefined : { ...entry.countSuccesses, targetNumber: value } }
  }
}
