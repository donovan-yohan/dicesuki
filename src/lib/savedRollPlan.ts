/**
 * Saved Roll Plan
 *
 * The bridge between a saved roll's advanced mechanics and the *physical* dice
 * the room actually spawns.
 *
 * Real rolls are server-authoritative, so every mechanic has to be expressed as
 * "which physical dice do we spawn" plus "how do we read the faces the room
 * reports back". This module owns both halves:
 *
 * - a **plan** records which room dice belong to which entry, grouped into
 *   chains whose faces sum into one logical die result;
 * - **aggregation** turns the plan plus the settled faces into the displayed
 *   total, marking dropped dice so the HUD can dim them.
 *
 * The plan is client-side only. The room has no concept of a saved roll, and
 * `roll_complete.total` is a plain face sum (`server/core/src/room.rs`), so a
 * remote viewer cannot reproduce these totals — see `docs/guides/saved-rolls.md`.
 */

import type { DiceShape } from './geometries'
import { KEEP_MODE_DEFAULT, getEntryMax, hasKeepDrop } from './diceHelpers'
import { combinePercentile, isPercentileEntry } from './percentileRolls'
import { evaluateFormula } from './rollFormula'
import type {
  CompareMode,
  ExplodingConfig,
  KeepMode,
  RerollConfig,
  SavedRoll,
  SuccessCountingConfig,
} from '../types/savedRolls'

/**
 * Hard ceiling on how many times an exploding entry may chain.
 *
 * An exploding die is open-ended by definition, but every explosion costs a
 * physical room slot, and a runaway chain would both exhaust
 * `ROOM_DICE_CAPACITY` and keep the table busy for a long time. Three waves is
 * generous for real play (a d6 chaining three times is a 1-in-216 event) and
 * bounds the worst case at 4x the entry's dice.
 *
 * Recommended range: 1-5. Surfaced to players in the builder's Advanced
 * Options panel so the cap is never a silent surprise.
 */
export const MAX_EXPLOSION_WAVES = 3

/**
 * One logical die result, backed by one or more physical room dice.
 *
 * A plain die is a single member. An exploding die appends each explosion to
 * the same group so their faces sum, exactly like `4d6!` scoring a 6 then a 3
 * as a single 9. A rerolled die *replaces* its member: the original is removed
 * from the table, so only the replacement's face counts.
 */
export interface PlannedDieGroup {
  /** Room dice ids whose settled faces sum into this group's value. */
  memberIds: string[]
  /**
   * A percentile (d100) pair: `memberIds` is `[tensDieId, onesDieId]` and the
   * two faces COMBINE (`00 + 0` = 100) rather than summing. Scoring a pair as
   * a sum would read `00 + 0` as 0 and cap the die at 99.
   */
  percentile?: boolean
  /** Reroll is once-only; set as soon as this group has been replaced. */
  rerolled?: boolean
  /** Explosion waves this group has already produced. */
  explosionDepth?: number
}

/** Explicit rule-adapter reading; omitted preserves legacy raw d10 faces. */
export interface SavedRollScoring {
  d10ZeroIsTen?: true
}

/** A saved-roll entry projected onto the physical dice that represent it. */
export interface PlannedEntry {
  entryId: string
  type: DiceShape
  /** Standalone source d10 reads physical zero as ten, never a percentile half. */
  d10ZeroIsTen?: true
  perDieBonus: number
  /** How many groups to keep; `undefined` keeps them all. */
  keep?: number
  keepMode?: KeepMode
  minimum?: number
  maximum?: number
  reroll?: RerollConfig
  exploding?: ExplodingConfig
  countSuccesses?: SuccessCountingConfig
  groups: PlannedDieGroup[]
}

/** Everything the HUD needs to score a saved roll from settled faces alone. */
export interface SavedRollPlan {
  name: string
  flatBonus: number
  formula?: SavedRoll['formula']
  entries: PlannedEntry[]
}

/** Per-die view of the aggregate, keyed by room die id. */
export interface AggregatedDie {
  entryId: string
  /** False for a die dropped by keep/drop — the HUD dims these. */
  kept: boolean
  /**
   * True for the one member of its group that carries the per-die bonus chip.
   * An explosion member is part of the same logical die and must not show (or
   * add) the bonus a second time; for a percentile pair this is the ones die.
   */
  isGroupRoot: boolean
  /** Per-die bonus attributable to this die (0 unless it is a group root). */
  bonus: number
  /** What the whole group adds to its entry: clamped sum plus bonus, or its successes. On a kept, settled root only. */
  score?: number
}

export interface SavedRollAggregate {
  /** Displayed total: kept sum + per-die bonuses + flat bonus, or successes. */
  total: number
  isSuccessCounting: boolean
  dice: Map<string, AggregatedDie>
  /** Groups excluded by keep/drop. Drives the "N dropped" HUD hint. */
  droppedCount: number
}

/**
 * Project a settled-dice record onto the `id -> face` map aggregation wants.
 * Accepts anything with a `value`, so both `useDiceStore.settledDice` and a
 * `roll_complete` result list can be scored without copying their shapes here.
 */
export function facesFromSettled(
  settled: Iterable<[string, { value: number }]>,
): Map<string, number> {
  const faces = new Map<string, number>()
  for (const [id, die] of settled) faces.set(id, die.value)
  return faces
}

/** A group selected for a follow-up wave. */
export interface WaveTarget {
  entryId: string
  groupIndex: number
  type: DiceShape
  /** Members to physically remove (reroll only; empty for explosions). */
  memberIds: string[]
}

function compare(value: number, condition: CompareMode, target: number): boolean {
  switch (condition) {
    case 'equals':
      return value === target
    case 'lessThan':
      return value < target
    case 'lessOrEqual':
      return value <= target
    case 'greaterThan':
      return value > target
    case 'greaterOrEqual':
      return value >= target
    default:
      return false
  }
}

/** Resolve `exploding.on` to a concrete face for this die type. */
export function getExplodeFace(entry: Pick<PlannedEntry, 'type' | 'd10ZeroIsTen'>, exploding: ExplodingConfig): number {
  return exploding.on === 'max' ? getEntryMax(entry) : exploding.on
}

/**
 * Start a plan for a saved roll. Groups are empty until the executor spawns
 * dice and calls {@link addGroup}.
 */
export function createSavedRollPlan(roll: SavedRoll, scoring: SavedRollScoring = {}): SavedRollPlan {
  return {
    name: roll.name,
    flatBonus: roll.flatBonus,
    formula: roll.formula,
    entries: roll.dice.map((entry) => {
      // Reroll and exploding replace or add PHYSICAL dice, which a percentile
      // pair cannot express — you cannot reroll or explode half a d100. The
      // builder hides both, but a legacy or hand-edited `saved_rolls` row can
      // still carry them, so they are dropped here rather than left to be
      // half-honoured downstream. Keep/drop is fine: it keeps whole pairs.
      const supportsPhysicalWaves = !isPercentileEntry(entry)

      return {
        entryId: entry.id,
        type: entry.type,
        ...((scoring.d10ZeroIsTen || entry.d10ZeroIsTen) && entry.type === 'd10' && !isPercentileEntry(entry) ? { d10ZeroIsTen: true as const } : {}),
        perDieBonus: entry.perDieBonus,
        keep: hasKeepDrop(entry) ? entry.quantity : undefined,
        // Resolved once, here, so nothing downstream has to guess.
        keepMode: hasKeepDrop(entry) ? entry.keepMode ?? KEEP_MODE_DEFAULT : entry.keepMode,
        minimum: entry.minimum,
        maximum: entry.maximum,
        reroll: supportsPhysicalWaves ? entry.reroll : undefined,
        exploding: supportsPhysicalWaves ? entry.exploding : undefined,
        countSuccesses: entry.countSuccesses,
        groups: [],
      }
    }),
  }
}

/** Deep-enough copy so a published plan cannot be mutated by a later wave. */
export function cloneSavedRollPlan(plan: SavedRollPlan): SavedRollPlan {
  return {
    ...plan,
    entries: plan.entries.map((entry) => ({
      ...entry,
      groups: entry.groups.map((group) => ({ ...group, memberIds: [...group.memberIds] })),
    })),
  }
}

/** Every room die id the plan currently references, in spawn order. */
export function getPlanDiceIds(plan: SavedRollPlan): string[] {
  return plan.entries.flatMap((entry) => entry.groups.flatMap((group) => group.memberIds))
}

/** Dice that explosions added. The first die of each chain is the one the roll asked for. */
export function getExplosionDiceIds(plan: SavedRollPlan): string[] {
  return plan.entries.flatMap((entry) => entry.groups.flatMap((group) => group.percentile ? [] : group.memberIds.slice(1)))
}

/** The same dice, free to reroll and explode as if they had never been thrown. */
export function withFreshWaves(plan: SavedRollPlan): SavedRollPlan {
  const fresh = cloneSavedRollPlan(plan)
  for (const group of fresh.entries.flatMap((entry) => entry.groups)) {
    // A group its reroll left empty has no die to throw again.
    if (!group.memberIds.length) continue
    delete group.rerolled
    delete group.explosionDepth
  }
  return fresh
}

/**
 * Whether the dice left behind still score as this roll. A formula needs every
 * term and a d100 both halves. A plain sum carries on with whatever is left.
 */
export function canScoreWithout(plan: SavedRollPlan, gone: (id: string) => boolean): boolean {
  const left = plan.entries.map((entry) => entry.groups.filter((group) => !group.memberIds.every(gone)))
  const paired = left.flat().every((group) => !group.percentile || !group.memberIds.some(gone))
  return paired && (plan.formula ? left.every((groups) => groups.length > 0) : left.some((groups) => groups.length > 0))
}

/**
 * The one member of a group that carries the per-die bonus.
 *
 * A bonus applies once per LOGICAL die, so an explosion member never repeats
 * its root's bonus. For a percentile pair it is the ONES die: the tens half is
 * anonymous engine scaffolding that can never be an owned die, and the rest of
 * the app already treats the ones die as the pair's real die.
 */
function bonusMemberId(group: PlannedDieGroup): string | undefined {
  return group.percentile ? group.memberIds[1] : group.memberIds[0]
}

/**
 * Per-die bonus map for `ActiveSavedRoll`, keyed by room die id.
 * Only one member per group appears — see {@link bonusMemberId}.
 */
export function getPlanPerDieBonuses(plan: SavedRollPlan): Map<string, number> {
  const bonuses = new Map<string, number>()
  for (const entry of plan.entries) {
    if (entry.perDieBonus === 0) continue
    for (const group of entry.groups) {
      const id = bonusMemberId(group)
      if (id !== undefined) bonuses.set(id, entry.perDieBonus)
    }
  }
  return bonuses
}

/** Append a physical die to an entry as a new logical die result. */
export function addGroup(plan: SavedRollPlan, entryId: string, diceId: string): void {
  const entry = plan.entries.find((candidate) => candidate.entryId === entryId)
  if (!entry) return
  entry.groups.push({ memberIds: [diceId] })
}

/**
 * Record a d100 as ONE logical die backed by its two physical halves.
 *
 * Order matters: `memberIds` is always `[tens, ones]`, which is how
 * `resolveGroups` knows which face is which. The per-die bonus rides on the
 * ONES die (see {@link bonusMemberId}) — the tens half is anonymous engine
 * scaffolding that can never be an owned die.
 */
export function addPercentileGroup(
  plan: SavedRollPlan,
  entryId: string,
  tensDiceId: string,
  onesDiceId: string,
): void {
  const entry = plan.entries.find((candidate) => candidate.entryId === entryId)
  if (!entry) return
  entry.groups.push({ memberIds: [tensDiceId, onesDiceId], percentile: true })
}

/** Append an explosion result to an existing group and bank the wave. */
export function attachGroupMember(
  plan: SavedRollPlan,
  entryId: string,
  groupIndex: number,
  diceId: string,
): void {
  const group = plan.entries.find((entry) => entry.entryId === entryId)?.groups[groupIndex]
  if (!group) return
  group.memberIds.push(diceId)
  group.explosionDepth = (group.explosionDepth ?? 0) + 1
}

/** Swap a group's dice for its reroll replacement. The original is gone. */
export function replaceGroupMembers(
  plan: SavedRollPlan,
  entryId: string,
  groupIndex: number,
  diceId: string,
): void {
  const group = plan.entries.find((entry) => entry.entryId === entryId)?.groups[groupIndex]
  if (!group) return
  group.memberIds = [diceId]
  group.rerolled = true
}

/**
 * Retire a group whose reroll replacement could not be spawned.
 *
 * The original die was already removed from the table, so the group has no
 * dice left and never will: it is emptied as well as marked spent, otherwise
 * it would keep pointing at a die that can never settle and the HUD and the
 * history row would disagree about which dice the roll owns.
 */
export function markGroupRerolled(plan: SavedRollPlan, entryId: string, groupIndex: number): void {
  const group = plan.entries.find((entry) => entry.entryId === entryId)?.groups[groupIndex]
  if (!group) return
  group.rerolled = true
  group.memberIds = []
}

function clampFace(value: number, entry: PlannedEntry): number {
  let clamped = value
  if (entry.minimum !== undefined) clamped = Math.max(clamped, entry.minimum)
  if (entry.maximum !== undefined) clamped = Math.min(clamped, entry.maximum)
  return clamped
}

interface ResolvedGroup {
  index: number
  memberIds: string[]
  /** Sum of settled member faces, clamped, plus the per-die bonus. */
  value: number
}

/**
 * Groups with at least one settled member, scored.
 *
 * A group whose dice have not settled yet (or were removed mid-wave) is left
 * out entirely rather than counted as zero, so a partially settled table shows
 * a running total instead of a wrong one.
 */
function scoringFace(entry: PlannedEntry, face: number): number {
  return entry.d10ZeroIsTen && entry.type === 'd10' && face === 0 ? 10 : face
}

function resolveGroups(entry: PlannedEntry, faces: Map<string, number>): ResolvedGroup[] {
  const resolved: ResolvedGroup[] = []

  entry.groups.forEach((group, index) => {
    if (group.percentile) {
      // Both halves or nothing: a d100 showing only its tens die is not a
      // partial result, it is no result at all.
      const [tensId, onesId] = group.memberIds
      const tens = faces.get(tensId)
      const ones = faces.get(onesId)
      if (tens === undefined || ones === undefined) return

      resolved.push({
        index,
        memberIds: group.memberIds,
        value: clampFace(combinePercentile(tens, ones), entry) + entry.perDieBonus,
      })
      return
    }

    let sum = 0
    let settledMembers = 0
    for (const memberId of group.memberIds) {
      const face = faces.get(memberId)
      if (face === undefined) continue
      sum += scoringFace(entry, face)
      settledMembers += 1
    }
    if (settledMembers === 0) return

    resolved.push({
      index,
      memberIds: group.memberIds,
      value: clampFace(sum, entry) + entry.perDieBonus,
    })
  })

  return resolved
}

function selectKept(entry: PlannedEntry, resolved: ResolvedGroup[]): ResolvedGroup[] {
  if (entry.keep === undefined || entry.keep >= resolved.length) return resolved

  const ordered = [...resolved].sort((a, b) => (
    entry.keepMode === 'lowest' ? a.value - b.value : b.value - a.value
  ))
  return ordered.slice(0, Math.max(0, entry.keep))
}

function countSuccesses(config: SuccessCountingConfig, values: number[]): number {
  let successes = 0
  for (const value of values) {
    if (compare(value, 'greaterOrEqual', config.targetNumber)) {
      successes += config.criticalOn !== undefined && value === config.criticalOn ? 2 : 1
    }
    if (config.botchOn !== undefined && value === config.botchOn) successes -= 1
  }
  return successes
}

/**
 * Score a plan against the faces the room reported.
 *
 * Clamp the die total, add the per-die bonus, keep/drop on the resulting values,
 * then either sum or count successes. A roll with any success-counting entry
 * ignores the flat bonus (see `SavedRoll.flatBonus`).
 */
export function aggregateSavedRollPlan(
  plan: SavedRollPlan,
  faces: Map<string, number>,
): SavedRollAggregate {
  const dice = new Map<string, AggregatedDie>()
  const isSuccessCounting = plan.entries.some((entry) => entry.countSuccesses !== undefined)
  const scores = new Map<string, { min: number; max: number }>()
  let total = 0
  let droppedCount = 0

  for (const entry of plan.entries) {
    const resolved = resolveGroups(entry, faces)
    const kept = selectKept(entry, resolved)
    const keptScores = new Map(kept.map((group) => [group.index, entry.countSuccesses
      ? countSuccesses(entry.countSuccesses, [group.value]) : group.value]))

    entry.groups.forEach((group, index) => {
      const isKept = keptScores.has(index)
      const bonusId = bonusMemberId(group)
      group.memberIds.forEach((memberId) => {
        dice.set(memberId, {
          entryId: entry.entryId,
          kept: isKept,
          isGroupRoot: memberId === bonusId,
          bonus: memberId === bonusId ? entry.perDieBonus : 0,
          ...(memberId === bonusId && isKept && { score: keptScores.get(index) }),
        })
      })
    })

    droppedCount += resolved.length - kept.length

    const score = [...keptScores.values()].reduce((sum, value) => sum + value, 0)
    if (plan.formula) scores.set(entry.entryId, { min: score, max: score })
    else total += score
  }

  if (plan.formula) total = evaluateFormula(plan.formula, scores, plan.flatBonus).min
  else if (!isSuccessCounting) total += plan.flatBonus

  return { total, isSuccessCounting, dice, droppedCount }
}

/**
 * Groups that must be physically rerolled.
 *
 * Reroll is once per group. `maxRerolls` and `recursive` remain on persisted
 * legacy entries but are not honoured by the physical executor: a reroll costs
 * a spawn, the builder only offers "once", and this selector never revisits a
 * spent group.
 */
export function selectRerollTargets(plan: SavedRollPlan, faces: Map<string, number>): WaveTarget[] {
  const targets: WaveTarget[] = []

  for (const entry of plan.entries) {
    if (!entry.reroll) continue

    entry.groups.forEach((group, groupIndex) => {
      // A d100 cannot be physically rerolled or exploded as a unit — the
      // builder hides both for percentile entries, and a legacy roll that
      // carries them is ignored rather than half-applied.
      if (group.percentile) return
      if (group.rerolled) return
      const face = faces.get(group.memberIds[0])
      if (face === undefined) return
      if (!compare(scoringFace(entry, face), entry.reroll!.condition, entry.reroll!.value)) return

      targets.push({
        entryId: entry.entryId,
        groupIndex,
        type: entry.type,
        memberIds: [...group.memberIds],
      })
    })
  }

  return targets
}

/**
 * Groups whose newest die landed on the exploding face and may chain again.
 *
 * The check is against the raw face of the *last* member, not the group's
 * running total, so a chain continues only while it keeps hitting the trigger.
 */
export function selectExplosionTargets(
  plan: SavedRollPlan,
  faces: Map<string, number>,
): WaveTarget[] {
  const targets: WaveTarget[] = []

  for (const entry of plan.entries) {
    if (!entry.exploding) continue
    const explodeFace = getExplodeFace(entry, entry.exploding)
    const depthLimit = Math.min(entry.exploding.limit ?? MAX_EXPLOSION_WAVES, MAX_EXPLOSION_WAVES)

    entry.groups.forEach((group, groupIndex) => {
      if (group.percentile) return
      if ((group.explosionDepth ?? 0) >= depthLimit) return
      const newest = group.memberIds[group.memberIds.length - 1]
      const face = faces.get(newest)
      if (face === undefined || scoringFace(entry, face) !== explodeFace) return

      targets.push({ entryId: entry.entryId, groupIndex, type: entry.type, memberIds: [] })
    })
  }

  return targets
}
