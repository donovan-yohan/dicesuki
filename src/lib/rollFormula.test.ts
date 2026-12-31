import { describe, expect, it } from 'vitest'
import { calculateSavedRollRange, formatSavedRoll } from './diceHelpers'
import { formulaError, formulaFields, tokensForRoll } from './rollFormula'
import { addGroup, addPercentileGroup, aggregateSavedRollPlan, createSavedRollPlan } from './savedRollPlan'
import { normalizePersistedSavedRoll } from './rollSources'
import type { RollToken, SavedRoll } from '../types/savedRolls'

const a = { entryId: 'a' }
const b = { entryId: 'b' }
const roll: SavedRoll = {
  id: 'roll', name: 'Witch bolt', createdAt: 1, flatBonus: 0,
  dice: [
    { id: 'a', type: 'd6', quantity: 2, perDieBonus: 0 },
    { id: 'b', type: 'd4', quantity: 1, perDieBonus: 0 },
  ],
}

function score(formula: RollToken[]) {
  const plan = createSavedRollPlan({ ...roll, formula })
  addGroup(plan, 'a', 'one')
  addGroup(plan, 'a', 'two')
  addGroup(plan, 'b', 'three')
  return aggregateSavedRollPlan(plan, new Map([['one', 5], ['two', 4], ['three', 3]])).total
}

describe('editable roll math', () => {
  it('respects precedence, nested parentheses and the sign of the second group', () => {
    expect(score([a, '-', b, '*', 2])).toBe(3)
    expect(score(['(', a, '-', b, ')', '*', 2])).toBe(12)
    expect(score([7, '-', '(', '(', a, '+', 2, ')', '-', b, ')'])).toBe(-1)
    expect(score([a, '-', b, '-', 2])).toBe(4)
  })

  it('shows the scored terms in formula order, not in the order the dice landed', () => {
    const plan = createSavedRollPlan({ ...roll, formula: [b, '-', '(', a, '+', 2, ')'], flatBonus: 1 })
    addGroup(plan, 'a', 'one')
    addGroup(plan, 'a', 'two')
    addGroup(plan, 'b', 'three')
    const result = aggregateSavedRollPlan(plan, new Map([['one', 5], ['three', 3], ['two', 4]]))
    expect(result.total).toBe(-7)
  })

  it('uses the same calculation for a persisted preview and the min/max bounds', () => {
    const saved = normalizePersistedSavedRoll({ ...roll, formula: ['(', b, '-', a, ')', '*', 2], flatBonus: 1 })!
    expect(formatSavedRoll(saved)).toBe('(1d4 - 2d6) × 2 + 1')
    expect(calculateSavedRollRange(saved)).toEqual({ min: -21, max: 5 })
    expect(calculateSavedRollRange({ ...roll, formula: ['(', b, '-', 3, ')', '*', '(', a, '-', 4, ')'] }))
      .toEqual({ min: -16, max: 8 })
  })

  it('adds a repeated number once per repeat and never throws away the odd die out', () => {
    // 2(1d6 + 3) - 1d4: the a dice already hold both throws.
    expect(score([2, '(', a, '+', 3, ')', '-', b])).toBe(12)
    expect(score([2, '*', '(', a, '+', 3, ')', '-', b])).toBe(21)
    expect(formulaError({ ...roll, formula: [2, '(', a, '+', b, ')'] })).toBeTruthy()
    expect(formulaError({ ...roll, formula: [0, '(', a, ')', '+', b] })).toBeTruthy()
  })

  it('uses physical d10 faces unless the source treats zero as ten', () => {
    const die = { ...roll.dice[0], type: 'd10' as const, quantity: 1 }
    const raw = { ...roll, dice: [die], formula: [a, '-' as const, 2] }
    expect(calculateSavedRollRange(raw)).toMatchObject({ min: -2, max: 7 })
    expect(calculateSavedRollRange({ ...raw, dice: [{ ...die, d10ZeroIsTen: true }] })).toMatchObject({ min: -1, max: 8 })
  })

  it('reads a percentile pair as one entry before doing the math', () => {
    const plan = createSavedRollPlan({ ...roll, dice: [{ id: 'a', type: 'd10', percentile: true, quantity: 1, perDieBonus: 0 }], formula: [a, '-', 6] })
    addPercentileGroup(plan, 'a', 'tens', 'ones')
    expect(aggregateSavedRollPlan(plan, new Map([['tens', 0], ['ones', 0]])).total).toBe(94)
  })

  it('keeps simple rolls compatible, including a final flat bonus and clearing a saved formula', () => {
    const legacy = { ...roll, flatBonus: -5 }
    expect(tokensForRoll(legacy)).toEqual([a, '+', b, '-', 5])
    expect(formulaFields(legacy.dice, tokensForRoll(legacy))).toStrictEqual({ formula: undefined, flatBonus: -5 })
    const grouped: RollToken[] = ['(', a, '-', b, ')', '*', 2]
    expect(tokensForRoll({ ...roll, ...formulaFields(roll.dice, grouped) })).toEqual(grouped)
  })

  it.each<{ formula: unknown }>([
    { formula: [] }, { formula: [a, b] }, { formula: [a, '+', 4] }, { formula: [b, '*', b] },
    { formula: [a, '+', '(', b] }, { formula: [a, '+', b, ')'] }, { formula: [a, '-', b, '*'] },
    { formula: [a, '+', b, '+', 0.1] }, { formula: [a, '*', b, '*', 9999, '*', 9999, '*', 9999, '*', 9999] },
    { formula: [a, '+', null] }, { formula: null }, { formula: '2d6 + 1d4' }, { formula: Array(10000).fill('(') },
  ])('rejects damaged or unbounded formulas without breaking the library ($#)', ({ formula }) => {
    const saved = normalizePersistedSavedRoll({ ...roll, formula })!
    expect(formulaError(saved)).toBeTruthy()
    expect(() => formatSavedRoll(saved)).not.toThrow()
    expect(() => calculateSavedRollRange(saved)).not.toThrow()
  })

  it('does not silently ignore grouping or bonuses on a success-counting pool', () => {
    const dice = roll.dice.map(entry => ({ ...entry, countSuccesses: { targetNumber: 4 } }))
    expect(formulaError({ ...roll, dice })).toBeNull()
    expect(formulaError({ ...roll, dice, formula: [a, '-', b] })).toBeTruthy()
  })
})
