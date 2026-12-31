import type { DiceEntry, RollToken, SavedRoll } from '../types/savedRolls'
import type { DiceShape } from '../types/diceShape'
import type { TableDieSummary } from '../types/tableDice'
import type { DicePresentationMetadata } from './multiplayerMessages'
import { derivePercentilePairs } from './percentileRolls'
import { formulaError } from './rollFormula'
import {
  collapseRollSources, createAnonymousRollSource, createSpecificDieRollSource, expandDiceEntrySources, withRollSources,
} from './rollSources'
import { canScoreWithout, createSavedRollPlan, getPlanDiceIds, type PlannedDieGroup, type SavedRollPlan } from './savedRollPlan'
import { STANDARD_DICE_SETS } from './themeDicePresentation'

export function toTableDie(die: { id: string; diceType: DiceShape; presentation?: DicePresentationMetadata }): TableDieSummary {
  return { id: die.id, type: die.diceType, ...die.presentation }
}

interface TableTerm {
  entry: DiceEntry
  groups: PlannedDieGroup[]
}

/** Physical IDs are stable within a table snapshot. Names and face values are not identity. */
function termsOnTable(dice: TableDieSummary[]): TableTerm[] {
  const pairs = derivePercentilePairs(dice.map(die => ({ diceId: die.id, presentation: die })))
  const tensFor = new Map(pairs.map(pair => [pair.onesDieId, pair.tensDieId]))
  const tens = new Set(tensFor.values())
  const terms = new Map<string, TableTerm>()
  for (const die of dice) {
    if (tens.has(die.id)) continue
    const tensId = tensFor.get(die.id)
    const standardThemeId = die.inventoryDieId ? undefined : die.basic ? 'default'
      : die.setId ? STANDARD_DICE_SETS.find(set => set.setId === die.setId)?.themeId : undefined
    const key = die.inventoryDieId ? `owned:${die.id}` : `${tensId ? 'd100' : die.type}:${standardThemeId ?? ''}`
    const term = terms.get(key)
    const groups = [...(term?.groups ?? []), tensId ? { memberIds: [tensId, die.id], percentile: true } : { memberIds: [die.id] }]
    terms.set(key, {
      groups,
      entry: withRollSources({
        id: term?.entry.id ?? die.id,
        type: die.type,
        quantity: groups.length,
        perDieBonus: 0,
        standardThemeId,
        ...(tensId ? { percentile: true } : {}),
      }, [die.inventoryDieId ? createSpecificDieRollSource(die.inventoryDieId) : createAnonymousRollSource(groups.length)]),
    })
  }
  return [...terms.values()]
}

export function createEntriesFromTableDice(dice: TableDieSummary[]): DiceEntry[] {
  return termsOnTable(dice).map(term => term.entry)
}

export function tableRoll(dice: TableDieSummary[]): SavedRoll {
  return { id: '', name: '', createdAt: 0, dice: createEntriesFromTableDice(dice), flatBonus: 0 }
}

/**
 * A loaded roll as it now lies on the table. Dice dropped in by hand follow it
 * as extra terms and dice thrown out leave their group. The recipe keeps its
 * identity when nothing changed. Null means the leftovers no longer score as
 * this roll.
 */
export function rollOnTable(recipe: SavedRoll, plan: SavedRollPlan, dice: TableDieSummary[]): { recipe: SavedRoll; plan: SavedRollPlan } | null {
  const onTable = new Set(dice.map(die => die.id))
  if (!canScoreWithout(plan, id => !onTable.has(id))) return null
  const planned = new Set(getPlanDiceIds(plan))
  const added = termsOnTable(dice.filter(die => !planned.has(die.id)))
  let changed = added.length > 0

  const kept = recipe.dice.flatMap((entry, index) => {
    const planEntry = plan.entries[index]
    const sources = expandDiceEntrySources(entry)
    const left = planEntry.groups.flatMap((group, i) => {
      const memberIds = group.memberIds.filter(id => onTable.has(id))
      // A group emptied by a failed reroll was never the player's edit.
      return memberIds.length || !group.memberIds.length ? [{ source: sources[i], group: { ...group, memberIds } }] : []
    })
    const next = { ...planEntry, groups: left.map(item => item.group) }
    if (left.length === planEntry.groups.length) return [{ entry, planEntry: next }]
    changed = true
    return left.length ? [{ entry: withRollSources(entry, collapseRollSources(left.map(item => item.source))), planEntry: next }] : []
  })
  if (!changed) return { recipe, plan: { ...plan, entries: kept.map(item => item.planEntry) } }

  const extra = added.map(term => term.entry)
  const next: SavedRoll = {
    ...recipe,
    dice: [...kept.map(item => item.entry), ...extra],
    formula: recipe.formula && [...recipe.formula, ...extra.flatMap((entry): RollToken[] => ['+', { entryId: entry.id }])],
  }
  if (formulaError(next)) return null
  const extraPlan = createSavedRollPlan({ ...next, dice: extra }).entries.map((entry, i) => ({ ...entry, groups: added[i].groups }))
  return { recipe: next, plan: { ...plan, formula: next.formula, entries: [...kept.map(item => item.planEntry), ...extraPlan] } }
}

export function sameRevision(a: SavedRoll, b: SavedRoll) {
  return a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt
}

function sameRecipe(a: SavedRoll, b: SavedRoll) {
  return JSON.stringify([a.dice, a.formula, a.flatBonus]) === JSON.stringify([b.dice, b.formula, b.flatBonus])
}

/**
 * Whether the player has changed `thrown` since loading it. Saving what is on
 * the table settles it. A later change to the saved copy alone does not count.
 */
export function differsFromSaved(thrown: SavedRoll, now: SavedRoll, saved: SavedRoll | undefined): boolean {
  if (saved && sameRecipe(saved, now)) return false
  return now !== thrown || Boolean(saved && sameRevision(saved, thrown))
}
