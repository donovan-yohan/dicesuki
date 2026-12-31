import { describe, expect, it } from 'vitest'
import type { DiceEntry, SavedRoll } from '../types/savedRolls'
import type { DiceShape } from '../types/diceShape'
import { calculateSavedRollRange, formatSavedRoll } from './diceHelpers'
import { setRule } from './diceRules'
import { formulaError } from './rollFormula'
import { getRollDiceCount, getSpecificDieIds, pinDieToEntry } from './rollSources'
import {
  draftFor, isDie, padFor, pick, pressBackspace, pressClose, pressDie, pressOpen, pressOperator, putDie, putDigits, removeToken, rollFields,
  type Draft, type Pad,
} from './rollDraft'

let next = 0
const die = (type: DiceShape, extra: Partial<DiceEntry> = {}): DiceEntry => ({ id: `n${next++}`, type, quantity: 1, perDieBonus: 0, ...extra })
const sword: DiceEntry = { id: 's', type: 'd20', quantity: 1, perDieBonus: 0 }
const ward: DiceEntry = { id: 'w', type: 'd6', quantity: 1, perDieBonus: 0, standardThemeId: 'monster-dungeon' }
const saved: SavedRoll = { id: '1', name: 'Counter', createdAt: 0, dice: [sword], flatBonus: 0 }
const roll = (draft: Draft): SavedRoll => ({ ...saved, ...rollFields(draft) })
const text = (draft: Draft) => formatSavedRoll(roll(draft))

/** Press keys the way they are read: `2 ( d20 + 1 )`. A number is typed in one go. */
function type(keys: string, start: Pad = padFor([])): Pad {
  return keys.split(' ').reduce((state, key) => {
    const { pad, typed } = state
    if (/^\d+$/.test(key)) return { pad: putDigits(pad, key), typed: true }
    const next = key === '(' ? pressOpen(pad, typed) : key === ')' ? pressClose(pad)
      : key === '<' ? pressBackspace(pad)
      : key === 'x' ? pressOperator(pad, '*') : key === '+' || key === '-' ? pressOperator(pad, key)
      : pressDie(pad, die(key as DiceShape), typed)
    return { pad: next, typed: false }
  }, { pad: start, typed: false }).pad
}

describe('typing a roll', () => {
  it.each([
    ['d20 + 5', '1d20 + 5', 6, 25],
    ['4 d6', '4d6', 4, 24],
    ['d6 d6 d6', '3d6', 3, 18],
    ['d20 d6', '1d20 + 1d6', 2, 26],
    ['2 ( d20 + 1 )', '2(d20+1)', 4, 42],
    ['2 ( d20 - 1 )', '2(d20-1)', 0, 38],
    ['2 x ( d20 + 1 )', '2 × (1d20 + 1)', 4, 42],
    ['2 ( d20 + d6 + 3 )', '2(1d20 + 1d6 + 3)', 10, 58],
    ['3 ( 2 d6 + 1 )', '3(2d6 + 1)', 9, 39],
    ['2 ( 3 ( d4 + 1 ) + 5 )', '2(3(1d4 + 1) + 5)', 22, 40],
    ['d20 - 2 ( d4 + d6 )', '1d20 - 2(1d4 + 1d6)', -19, 16],
    ['2 ( 3 x d6 + 1 )', '2(3 × 1d6 + 1)', 8, 38],
  ])('reads %s as %s', (keys, formula, min, max) => {
    const { draft } = type(keys)
    expect(formulaError(roll(draft))).toBeNull()
    expect(text(draft)).toBe(formula)
    expect(calculateSavedRollRange(roll(draft))).toEqual({ min, max })
  })

  it('rolls fresh dice for a repeat but not for a multiplier', () => {
    expect(getRollDiceCount(rollFields(type('2 ( d20 + d6 )').draft).dice)).toBe(4)
    expect(getRollDiceCount(rollFields(type('2 x ( d20 + d6 )').draft).dice)).toBe(2)
  })

  it('stores a repeated bonus as the bonus per die that saved rolls already use', () => {
    const fields = rollFields(type('2 ( d20 + 1 )').draft)
    expect(fields).toMatchObject({ formula: undefined, flatBonus: 0, dice: [{ type: 'd20', quantity: 2, perDieBonus: 1 }] })
  })

  it('keeps a saved bonus separate from the die tapped next', () => {
    const opened = padFor(draftFor({ ...saved, flatBonus: 4 }))
    expect(text(type('d6', opened).draft)).toBe('1d20 + 4 + 1d6')
    expect(text(type('( d6 )', opened).draft)).toBe('1d20 + 4 + (1d6)')
  })
})

describe('opening a saved roll', () => {
  const pool: SavedRoll = { ...saved, dice: [{ ...ward, quantity: 4, perDieBonus: -1 }, sword], flatBonus: 2 }
  it.each<[string, SavedRoll]>([
    ['a bonus per die', pool],
    ['a bonus per die inside a formula', { ...pool, formula: ['(', { entryId: 'w' }, '+', { entryId: 's' }, ')', '*', 2] }],
    ['keep best with a bonus per die', { ...saved, dice: [{ ...sword, quantity: 1, rollCount: 2, keepMode: 'highest', perDieBonus: 3 }] }],
    ['counting successes with a bonus per die', { ...saved, dice: [{ ...ward, quantity: 5, perDieBonus: 1, countSuccesses: { targetNumber: 5 } }] }],
  ])('gives %s back unchanged', (_, original) => {
    const { dice, formula, flatBonus } = roll(draftFor(original))
    const { dice: before, formula: tokens, flatBonus: flat } = original
    expect({ dice, formula, flatBonus }).toEqual({ dice: before, formula: tokens, flatBonus: flat })
  })

  it('opens a bonus per die as brackets that can be edited', () => {
    const draft = draftFor({ ...saved, dice: [{ ...sword, quantity: 2, perDieBonus: 1 }] })
    expect(draft.map(term => isDie(term) ? term.type : term)).toEqual([2, '(', 'd20', '+', 1, ')'])
    expect(text(putDigits(pick(padFor(draft), 4), '5').draft)).toBe('2(d20+5)')
    expect(text(putDigits(pick(padFor(draft), 0), '3').draft)).toBe('3(d20+1)')
  })
})

describe('changing what is there', () => {
  it('passes through 1 on the way to 12 without giving up chosen dice', () => {
    const three = ['a', 'b', 'c'].reduce(pinDieToEntry, { ...sword, quantity: 3 })
    const pad = pick(padFor([three]), 0)
    expect(getSpecificDieIds(rollFields(putDigits(pad, '1').draft).dice[0])).toEqual(['a'])
    const [twelve] = rollFields(putDigits(pad, '12').draft).dice
    expect(twelve.quantity).toBe(12)
    expect(getSpecificDieIds(twelve)).toEqual(['a', 'b', 'c'])
  })

  it('makes a repeated die a quantity but keeps an explicit second term separate', () => {
    const twice = type('d20', padFor([pinDieToEntry(sword, 'named')]))
    expect(text(twice.draft)).toBe('2d20 [1 specific]')
    expect(text(type('+ d20', twice).draft)).toBe('2d20 [1 specific] + 1d20')
  })

  it('puts new keys after the picked term, and a bracket in front of it', () => {
    const pad = padFor([sword, '+', 4])
    expect(text(type('d6', pick(pad, 0)).draft)).toBe('1d20 + 1d6 + 4')
    expect(text(type('x 2', pick(pad, 0)).draft)).toBe('1d20 × 2 + 4')
    expect(text(type('( ) x 2', pick(pad, 0)).draft)).toBe('(1d20 + 4) × 2')
    expect(text(type('-', pick(pad, 1)).draft)).toBe('1d20 - 4')
  })

  it('backs out one key at a time and re-opens a bracket', () => {
    const pad = type('2 ( d20 + 12 )')
    expect(type('<', pad).draft.at(-1)).toBe(12)
    expect(type('< <', pad).draft.at(-1)).toBe(1)
    expect(text(type('< < )', pad).draft)).toBe('2(d20+1)')
    expect(type('< < < < < < <', pad).draft).toEqual([])
  })

  it('returns dice to one repeat when the bracket or its number goes', () => {
    const { draft } = type('3 ( 2 d6 + d8 )')
    expect(text(removeToken(draft, 1))).toBe('2d6 + 1d8')
    expect(text(removeToken(draft, 0))).toBe('(2d6 + 1d8)')
  })

  it('removes a whole picked term, keeping valid neighbours and the original intact', () => {
    const before: Draft = [sword, '-', '(', ward, '+', 2, ')']
    expect(text(removeToken(before, 3))).toBe('1d20 - (2)')
    expect(text(removeToken(before, 0))).toBe('(1d6 + 2)')
    expect(text(removeToken([sword, '-', '(', ward, ')'], 3))).toBe('1d20')
    expect(text(removeToken([sword, '+', 2, '(', ward, ')'], 4))).toBe('1d20')
    expect(text(before)).toBe('1d20 - (1d6 + 2)')
  })
})

describe('rules on a repeated die', () => {
  it('counts the bonus on each die before keeping the best', () => {
    const { draft } = type('4 ( d6 + 1 )')
    const target = draft.find(isDie)!
    const kept = putDie(draft, setRule(target, 'best', 3))
    expect(rollFields(kept)).toMatchObject({ formula: undefined, dice: [{ quantity: 3, rollCount: 4, keepMode: 'highest', perDieBonus: 1 }] })
  })

  it('says why it cannot keep some dice of a larger repeated group', () => {
    const { draft } = type('2 ( d20 + d6 )')
    expect(formulaError(roll(putDie(draft, setRule(draft.find(isDie)!, 'best', 1))))).toMatch(/out of the repeated bracket/)
    expect(formulaError(roll(type('2 ( d20 x d6 )').draft))).toMatch(/multiply dice by dice/)
  })
})
