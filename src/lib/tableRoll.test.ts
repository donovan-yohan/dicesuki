import { describe, expect, it } from 'vitest'
import { createEntriesFromTableDice, differsFromSaved, rollOnTable } from './tableRoll'
import { getSpecificDieIds } from './rollSources'
import { formatSavedRoll } from './diceHelpers'
import { addGroup, addPercentileGroup, aggregateSavedRollPlan, createSavedRollPlan, markGroupRerolled } from './savedRollPlan'
import type { DiceEntry, SavedRoll } from '../types/savedRolls'
import type { TableDieSummary } from '../types/tableDice'

it('combines only matching standard dice and keeps the physical identity of a named die', () => {
  const entries = createEntriesFromTableDice([
    { id: '1', type: 'd20', setId: 'woodland-sculpted-set' },
    { id: '2', type: 'd20', basic: true },
    { id: '3', type: 'd20', setId: 'woodland-sculpted-set' },
    { id: '4', type: 'd20', inventoryDieId: 'lucky' },
  ])
  expect(entries).toMatchObject([
    { type: 'd20', quantity: 2, standardThemeId: 'sunlit-glade-cel' },
    { type: 'd20', quantity: 1, standardThemeId: 'default' },
    { type: 'd20', quantity: 1 },
  ])
  expect(getSpecificDieIds(entries[2])).toEqual(['lucky'])
})

it('treats a complete percentile pair as one d100, retaining the specific ones die', () => {
  const entries = createEntriesFromTableDice([
    { id: 't', type: 'd10tens', percentileRole: 'tens', percentilePairId: 'set' },
    { id: 'o', type: 'd10', percentileRole: 'ones', percentilePairId: 'set', inventoryDieId: 'ones' },
    { id: 'd', type: 'd10' },
  ])
  expect(entries).toMatchObject([{ type: 'd10', percentile: true }, { type: 'd10' }])
  expect(getSpecificDieIds(entries[0])).toEqual(['ones'])
})
describe('a loaded roll after the table changes', () => {
  const entry = (id: string, type: DiceEntry['type'], quantity: number, rules: Partial<DiceEntry> = {}): DiceEntry =>
    ({ id, type, quantity, perDieBonus: 0, ...rules })
  const roll = (dice: DiceEntry[], rules: Partial<SavedRoll> = {}): SavedRoll =>
    ({ id: 'saved', name: 'Fireball', createdAt: 1, dice, flatBonus: 0, ...rules })

  /** Lay a roll out with one physical die per group, named after its entry. */
  function lay(recipe: SavedRoll) {
    const plan = createSavedRollPlan(recipe)
    const table: TableDieSummary[] = []
    for (const { id, type, quantity, rollCount } of recipe.dice) {
      for (let i = 0; i < (rollCount ?? quantity); i++) {
        addGroup(plan, id, `${id}${i}`)
        table.push({ id: `${id}${i}`, type })
      }
    }
    return { plan, table }
  }
  const total = (now: ReturnType<typeof rollOnTable>, faces: Record<string, number>) =>
    aggregateSavedRollPlan(now!.plan, new Map(Object.entries(faces))).total

  it('hands back the same recipe while the table still matches it', () => {
    const recipe = roll([entry('a', 'd6', 2)], { flatBonus: 3 })
    const { plan, table } = lay(recipe)
    expect(rollOnTable(recipe, plan, table)!.recipe).toBe(recipe)
  })

  it('counts a die dropped in by hand and keeps the bonus', () => {
    const recipe = roll([entry('a', 'd6', 2)], { flatBonus: 3 })
    const { plan, table } = lay(recipe)
    const now = rollOnTable(recipe, plan, [...table, { id: 'bless', type: 'd4' }])
    expect(formatSavedRoll(now!.recipe)).toBe('2d6 + 1d4 + 3')
    expect(now!.recipe).toMatchObject({ id: 'saved', name: 'Fireball' })
    expect(total(now, { a0: 5, a1: 6, bless: 2 })).toBe(16)
  })

  it('adds the extra die after a formula instead of inside it', () => {
    const recipe = roll([entry('a', 'd20', 1), entry('b', 'd6', 1)], { formula: [{ entryId: 'a' }, '*', { entryId: 'b' }], flatBonus: -1 })
    const { plan, table } = lay(recipe)
    const now = rollOnTable(recipe, plan, [...table, { id: 'c', type: 'd4' }])
    expect(formatSavedRoll(now!.recipe)).toBe('1d20 × 1d6 + 1d4 - 1')
    expect(total(now, { a0: 7, b0: 3, c: 4 })).toBe(24)
  })

  it('adds beside advantage without joining the dice it chooses between', () => {
    const recipe = roll([entry('a', 'd20', 1, { rollCount: 2, keepMode: 'highest' })], { flatBonus: 5 })
    const { plan, table } = lay(recipe)
    const now = rollOnTable(recipe, plan, [...table, { id: 'c', type: 'd20' }])
    expect(total(now, { a0: 4, a1: 17, c: 2 })).toBe(24)
  })

  it('takes out the exact die that left, including one chosen by name', () => {
    const recipe = roll([entry('a', 'd6', 3, {
      sources: [{ kind: 'anonymous', quantity: 1 }, { kind: 'specific', dieId: 'lucky' }, { kind: 'anonymous', quantity: 1 }],
    })], { flatBonus: 3 })
    const { plan, table } = lay(recipe)
    const now = rollOnTable(recipe, plan, table.filter(die => die.id !== 'a1'))
    expect(formatSavedRoll(now!.recipe)).toBe('2d6 + 3')
    expect(getSpecificDieIds(now!.recipe.dice[0])).toEqual([])
    expect(total(now, { a0: 5, a2: 6 })).toBe(14)
  })

  it('gives up when a formula loses a term, a d100 loses half or nothing is left', () => {
    const product = roll([entry('a', 'd20', 1), entry('b', 'd6', 1)], { formula: [{ entryId: 'a' }, '*', { entryId: 'b' }] })
    const formula = lay(product)
    expect(rollOnTable(product, formula.plan, formula.table.slice(1))).toBeNull()

    const percent = roll([entry('p', 'd10', 1, { percentile: true })])
    const plan = createSavedRollPlan(percent)
    addPercentileGroup(plan, 'p', 'tens', 'ones')
    expect(rollOnTable(percent, plan, [{ id: 'ones', type: 'd10' }])).toBeNull()

    const plain = roll([entry('a', 'd6', 1)])
    expect(rollOnTable(plain, lay(plain).plan, [])).toBeNull()
  })

  it('does not blame the player for a reroll the room could not replace', () => {
    const recipe = roll([entry('a', 'd6', 2)])
    const { plan, table } = lay(recipe)
    markGroupRerolled(plan, 'a', 0)
    expect(rollOnTable(recipe, plan, table.slice(1))!.recipe).toBe(recipe)
  })

  it('is edited until the saved copy catches up', () => {
    const saved = roll([entry('a', 'd6', 2)], { flatBonus: 3 })
    const thrown = { ...saved, dice: [...saved.dice] }
    const { plan, table } = lay(thrown)
    const extra = rollOnTable(thrown, plan, [...table, { id: 'c', type: 'd4' }])!.recipe
    expect(differsFromSaved(thrown, thrown, saved)).toBe(false)
    expect(differsFromSaved(thrown, extra, saved)).toBe(true)
    expect(differsFromSaved(thrown, extra, { ...extra, updatedAt: 2 })).toBe(false)
    // A one-off change made in the calculator, then the saved copy changing later.
    const oneOff = { ...thrown, flatBonus: 9 }
    expect(differsFromSaved(oneOff, oneOff, saved)).toBe(true)
    expect(differsFromSaved(thrown, thrown, { ...saved, flatBonus: 4, updatedAt: 2 })).toBe(false)
    // Creature rolls have no copy in the library.
    expect(differsFromSaved(thrown, thrown, undefined)).toBe(false)
    expect(differsFromSaved(thrown, extra, undefined)).toBe(true)
  })
})
