import type { InventoryDie } from '../types/inventory'
import type { DiceEntry } from '../types/savedRolls'
import { getEntrySlotSummary, getSpecificDieIds } from './rollSources'
import { getBundledGltfDiceAsset } from './collectibleCatalog'
import { STANDARD_DICE_SETS } from './themeDicePresentation'

export function namedDieLabel(die: InventoryDie, dice: readonly InventoryDie[]): string {
  return dice.some(other => other.id !== die.id && other.name === die.name && other.type === die.type)
    ? `${die.name} · ${die.id.slice(-6)}` : die.name
}

export function diceLabel(entry: DiceEntry, owned: readonly InventoryDie[]): string {
  const specific = getSpecificDieIds(entry).map(id => {
    const die = owned.find(item => item.id === id && item.type === entry.type)
    return die ? namedDieLabel(die, owned) : `Unavailable · ${id.slice(-6)}`
  })
  const { auto } = getEntrySlotSummary(entry)
  if (auto && entry.standardThemeId) {
    const set = STANDARD_DICE_SETS.find(item => item.themeId === entry.standardThemeId)
    specific.push(`${auto > 1 ? `${auto} × ` : ''}${set?.name ?? 'Unavailable'} ${entry.type}`)
  } else if (auto && specific.length) specific.push(`${auto} auto`)
  return specific.join(', ')
}

export function diceThumbnail(entry: DiceEntry, owned: readonly InventoryDie[]): string | undefined {
  const [id] = getSpecificDieIds(entry)
  if (id) return owned.find(item => item.id === id && item.type === entry.type)?.customAsset?.thumbnailUrl
  const setId = STANDARD_DICE_SETS.find(item => item.themeId === entry.standardThemeId)?.setId
  return setId && getBundledGltfDiceAsset(`${setId}/${entry.type}`)?.thumbnailUrl
}

export function diceIssue(dice: readonly DiceEntry[], owned: readonly InventoryDie[]): string | null {
  const seen = new Set<string>()
  for (const entry of dice) {
    for (const id of getSpecificDieIds(entry)) {
      if (!owned.some(die => die.id === id && die.type === entry.type)) return `A ${entry.type} is unavailable. Choose another die.`
      if (seen.has(id)) return `This ${entry.type} is already in the roll. Choose another die.`
      seen.add(id)
    }
    if (entry.standardThemeId && getEntrySlotSummary(entry).auto && !STANDARD_DICE_SETS.some(set => set.themeId === entry.standardThemeId)) {
      return `This ${entry.type} set is unavailable. Choose another set.`
    }
  }
  return null
}
