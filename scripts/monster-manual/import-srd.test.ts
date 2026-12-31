import { describe, expect, it } from 'vitest'
// @ts-expect-error The importer is a plain Node script without types.
import { readDamage } from './import-srd.mjs'

interface Amount { type: string; timing: string; choice?: string; recipe: { count: number; sides: number; bonus: number } }
const read = (text: string) => (readDamage(text) as Amount[]).map(({ type, timing, choice, recipe }) =>
  [recipe.count ? `${recipe.count}d${recipe.sides}${recipe.bonus ? (recipe.bonus > 0 ? '+' : '') + recipe.bonus : ''}` : recipe.bonus, type, timing, choice].filter(Boolean).join(' '))

describe('reading dice from a stat block', () => {
  it('separates what a hit deals from what a failed save adds', () => {
    expect(read('Melee Weapon Attack: +5 to hit. Hit: 7 (1d8 + 3) piercing damage, and the target must make a DC 11 Constitution saving throw, taking 9 (2d8) poison damage on a failed save.'))
      .toEqual(['1d8+3 piercing immediate', '2d8 poison conditional'])
    expect(read('Hit: 17 (2d10 + 6) piercing damage plus 3 (1d6) fire damage.')).toEqual(['2d10+6 piercing immediate', '1d6 fire immediate'])
  })

  it('names both sides of a choice', () => {
    expect(read('Hit: 4 (1d6 + 1) piercing damage, or 5 (1d8 + 1) piercing damage if used with two hands to make a melee attack.'))
      .toEqual(['1d6+1 piercing immediate one hand', '1d8+1 piercing immediate two hands'])
    expect(read('Hit: 9 (2d6 + 2) piercing damage in melee or 5 (1d6 + 2) piercing damage at range.'))
      .toEqual(['2d6+2 piercing immediate in melee', '1d6+2 piercing immediate at range'])
    expect(read('Hit: 3 (1d6) bludgeoning damage, 4 (1d8) bludgeoning damage if wielded with two hands, or 6 (1d8 + 2) bludgeoning damage with shillelagh.'))
      .toEqual(['1d6 bludgeoning immediate one hand', '1d8 bludgeoning immediate two hands', '1d8+2 bludgeoning immediate with shillelagh'])
  })

  it('reads flat damage only where it is dealt', () => {
    expect(read('Hit: 1 piercing damage.')).toEqual(['1 piercing immediate'])
    expect(read('If the kraken takes 50 damage or more on a single turn, it must succeed on a DC 25 Constitution saving throw.')).toEqual([])
  })

  it('reads healing, negative bonuses and damage with no type', () => {
    expect(read('The target magically regains 11 (2d8 + 2) hit points.')).toEqual(['2d8+2 healing immediate'])
    expect(read('Hit: 1 (1d4 - 1) slashing damage.')).toEqual(['1d4-1 slashing immediate'])
    expect(read('The target takes an extra 7 (2d6) damage.')).toEqual(['2d6 extra immediate'])
  })

  it('refuses more dice than the table holds', () => {
    expect(() => read('Hit: 140 (40d6) fire damage.')).toThrow(/table/)
  })
})
