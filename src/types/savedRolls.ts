/**
 * Saved Rolls Types
 *
 * Comprehensive type definitions for the dice roll builder system.
 * Supports D&D 5e, Shadowrun, World of Darkness, and custom systems.
 */

import { DiceShape } from '../lib/geometries'

export type KeepMode = 'highest' | 'lowest'
export type CompareMode = 'equals' | 'lessThan' | 'lessOrEqual' | 'greaterThan' | 'greaterOrEqual'

/**
 * Roll source metadata distinguishes generic dice from specific owned dice.
 * Anonymous sources preserve legacy expressions such as "8d6"; specific
 * sources point at stable InventoryDie ids such as "my lucky d20".
 */
export interface AnonymousRollSource {
  kind: 'anonymous'
  quantity: number
  skinId?: string
}

export interface SpecificDieRollSource {
  kind: 'specific'
  dieId: string
  skinId?: string
}

export type RollSource = AnonymousRollSource | SpecificDieRollSource

/**
 * Exploding dice configuration
 * Dice "explode" (roll additional dice) when certain values are rolled
 */
export interface ExplodingConfig {
  on: number | 'max'    // Explode when die shows this value (or 'max' for highest face)
  limit?: number        // Max explosions per die (undefined = infinite)
}

/**
 * Reroll configuration
 * Allows rerolling dice that meet certain conditions
 */
export interface RerollConfig {
  condition: CompareMode
  value: number
  maxRerolls?: number   // Legacy persisted field; physical execution always rerolls once
  recursive?: boolean   // Legacy persisted field; ignored by the physical executor
}

/**
 * Success counting configuration
 * Instead of summing dice, count how many meet a threshold
 */
export interface SuccessCountingConfig {
  targetNumber: number  // Success if die >= this (after modifiers)
  criticalOn?: number   // If die shows this, count as 2 successes
  botchOn?: number      // If die shows this, subtract 1 success
}

/**
 * Individual dice entry in a saved roll
 * Represents one group of dice with shared properties
 */
export interface DiceEntry {
  id: string
  type: DiceShape
  quantity: number        // How many dice to KEEP in final result
  perDieBonus: number     // Applied to each die individually (e.g., +1 in "d6+1")

  /** Use this free standard appearance for unpinned slots; omitted retains owned-first selection. */
  standardThemeId?: string
  /** Keep the source rule when a standalone d10 is copied from the Monster Manual. */
  d10ZeroIsTen?: true

  // Roll Sources
  sources?: RollSource[]  // Omitted legacy entries are treated as anonymous quantity/skinId

  // Keep/Drop Mechanics
  rollCount?: number      // Total dice to roll (if > quantity, drop some)
  keepMode?: KeepMode     // Which dice to keep when rollCount > quantity

  // Exploding Dice
  exploding?: ExplodingConfig

  // Reroll Mechanics
  reroll?: RerollConfig

  // Value Constraints
  minimum?: number        // Treat any die result below this as this value
  maximum?: number        // Treat any die result above this as this value (rare)

  // Success Counting (alternative mode)
  countSuccesses?: SuccessCountingConfig

  // Legacy/default specific dice skin/texture to use. Preserved for migration.
  skinId?: string

  /**
   * Percentile (d100) entry. When set, EACH die of this entry is rolled as a
   * PAIR — one `d10tens` (00–90) plus one `d10` (0–9) — and the two faces are
   * combined into a single 1–100 result (`00 + 0` = 100).
   *
   * `type` stays `'d10'` (the ones half) so every legacy consumer — persistence,
   * source normalization, per-die bonus, keep/drop — keeps working unchanged on
   * a real `DiceShape`; the flag is purely additive. Absent (the only value in
   * every roll saved before d100 shipped) means "an ordinary d10 entry", so no
   * store migration is required.
   *
   * See `src/lib/percentileRolls.ts`.
   */
  percentile?: true
}

/** A dice term references one physical group, never a second copy of its sources. */
export type RollToken = { entryId: string } | number | '+' | '-' | '*' | '(' | ')'

/**
 * Complete saved roll configuration
 * Represents a saved "favorite" roll with metadata
 */
export interface SavedRoll {
  id: string
  name: string
  dice: DiceEntry[]
  /** Absent means add every group. The flat bonus always follows this calculation. */
  formula?: RollToken[]
  flatBonus: number       // Added after all dice (ignored if all dice use countSuccesses)

  // Metadata
  createdAt: number
  /**
   * Last local mutation time, stamped by `useSavedRollsStore` on every change.
   *
   * This is the per-roll revision that cross-device sync uses to settle a
   * conflict on the SAME roll (`src/lib/savedRollsMerge.ts`). Absent on every
   * roll saved before sync merging shipped, which is why the merge falls back to
   * `createdAt` — two devices then compare equal instead of arbitrarily.
   */
  updatedAt?: number
  lastUsed?: number
  description?: string
  tags?: string[]         // For organization: ['combat', 'spell', 'damage']
  damageType?: string     // 'fire', 'cold', 'slashing', etc.
  isFavorite?: boolean    // Star favorite for quick access
}
