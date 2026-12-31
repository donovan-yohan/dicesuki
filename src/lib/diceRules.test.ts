import { describe, expect, it } from 'vitest'
import type { DiceEntry } from '../types/savedRolls'
import { formatDiceEntry } from './diceHelpers'
import { diceRules, setRule, type RuleId } from './diceRules'
import { getRollDiceCount, getSpecificDieIds, pinDieToEntry } from './rollSources'

const d20: DiceEntry = { id: 'a', type: 'd20', quantity: 1, perDieBonus: 0 }
const d6s: DiceEntry = { id: 'b', type: 'd6', quantity: 4, perDieBonus: 0 }
const rule = (entry: DiceEntry, id: RuleId) => diceRules(entry).find(item => item.id === id)!
const tap = (entry: DiceEntry, id: RuleId) => setRule(entry, id, rule(entry, id).value === null ? rule(entry, id).start : null)

describe('dice rules', () => {
  it.each<[RuleId, DiceEntry, string]>([
    ['best', d20, '2d20 kh1'],
    ['worst', d20, '2d20 kl1'],
    ['best', d6s, '4d6 kh3'],
    ['reroll', d6s, '4d6 r≤1'],
    ['explode', d6s, '4d6!'],
    ['success', d6s, '4d6 ≥5'],
  ])('turns on %s with one tap', (id, entry, formula) => {
    const on = tap(entry, id)
    expect(formatDiceEntry(on)).toBe(formula)
    expect(rule(on, id).value).toBe(rule(entry, id).start)
    expect(rule(tap(on, id), id).value).toBeNull()
  })

  it('switches between best and worst without rolling more dice', () => {
    const worst = setRule(setRule(d6s, 'best', 2), 'worst', 2)
    expect(formatDiceEntry(worst)).toBe('4d6 kl2')
    expect(getRollDiceCount([worst])).toBe(4)
    expect(rule(worst, 'best').value).toBeNull()
  })

  it('stores a lower explosion as a number and the top face as the top face', () => {
    expect(setRule(d6s, 'explode', 5).exploding?.on).toBe(5)
    expect(setRule(d6s, 'explode', 6).exploding?.on).toBe('max')
  })

  it('keeps the lowest and highest faces from crossing', () => {
    const entry = setRule(setRule(d20, 'minimum', 8), 'maximum', 12)
    expect(rule(entry, 'minimum').max).toBe(12)
    expect(rule(entry, 'maximum').min).toBe(8)
  })

  it('rules a d100 on its combined result and blocks what half a pair cannot do', () => {
    const d100: DiceEntry = { ...d20, type: 'd10', percentile: true }
    expect(diceRules(d100).filter(item => item.blocked).map(item => item.id)).toEqual(['reroll', 'explode'])
    expect(rule(d100, 'maximum').max).toBe(100)
    expect(formatDiceEntry(tap(d100, 'best'))).toBe('2d100 kh1')
  })

  it('keeps a chosen die when advantage adds a second one', () => {
    expect(getSpecificDieIds(tap(pinDieToEntry(d20, 'lucky'), 'best'))).toEqual(['lucky'])
  })
})
