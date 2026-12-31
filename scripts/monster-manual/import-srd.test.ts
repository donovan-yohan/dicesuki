import { describe, expect, it } from 'vitest'
// @ts-expect-error The importer is a plain Node script without types.
import { readDamage, readTarget } from './import-srd.mjs'

interface Amount { type: string; when?: string; choice?: string; recipe: { count: number; sides: number; bonus: number } }
const read = (text: string) => (readDamage(text) as Amount[]).map(({ type, when, choice, recipe }) =>
  [recipe.count ? `${recipe.count}d${recipe.sides}${recipe.bonus ? (recipe.bonus > 0 ? '+' : '') + recipe.bonus : ''}` : recipe.bonus, type, choice, when && `(${when})`].filter(Boolean).join(' '))

describe('reading dice from a stat block', () => {
  it('separates what a hit deals from what a failed save adds', () => {
    expect(read('Melee Weapon Attack: +5 to hit. Hit: 7 (1d8 + 3) piercing damage, and the target must make a DC 11 Constitution saving throw, taking 9 (2d8) poison damage on a failed save.'))
      .toEqual(['1d8+3 piercing', '2d8 poison (failed Con save)'])
    expect(read('Hit: 17 (2d10 + 6) piercing damage plus 3 (1d6) fire damage.')).toEqual(['2d10+6 piercing', '1d6 fire'])
  })

  it('names both sides of a choice', () => {
    expect(read('Hit: 4 (1d6 + 1) piercing damage, or 5 (1d8 + 1) piercing damage if used with two hands to make a melee attack.'))
      .toEqual(['1d6+1 piercing one hand', '1d8+1 piercing two hands'])
    expect(read('Hit: 9 (2d6 + 2) piercing damage in melee or 5 (1d6 + 2) piercing damage at range.'))
      .toEqual(['2d6+2 piercing in melee', '1d6+2 piercing at range'])
    expect(read('Hit: 3 (1d6) bludgeoning damage, 4 (1d8) bludgeoning damage if wielded with two hands, or 6 (1d8 + 2) bludgeoning damage with shillelagh.'))
      .toEqual(['1d6 bludgeoning one hand', '1d8 bludgeoning two hands', '1d8+2 bludgeoning with shillelagh'])
  })

  it('reads flat damage only where it is dealt', () => {
    expect(read('Hit: 1 piercing damage.')).toEqual(['1 piercing'])
    expect(read('If the kraken takes 50 damage or more on a single turn, it must succeed on a DC 25 Constitution saving throw.')).toEqual([])
  })

  it('reads healing, negative bonuses and damage with no type', () => {
    expect(read('The target magically regains 11 (2d8 + 2) hit points.')).toEqual(['2d8+2 healing'])
    expect(read('Hit: 1 (1d4 - 1) slashing damage.')).toEqual(['1d4-1 slashing'])
    expect(read('The target takes an extra 7 (2d6) damage.')).toEqual(['2d6 extra'])
  })

  it('keeps damage dealt together under one condition', () => {
    const burst = 'Each creature must make a DC 23 Dexterity saving throw, taking 14 (4d6) fire damage plus 14 (4d6) radiant damage on a failed save, or half as much damage on a successful one.'
    expect(read(burst)).toEqual(['4d6 fire (failed Dex save)', '4d6 radiant (failed Dex save)'])
    expect(readTarget(burst)).toBe('Dexterity save DC 23 · half on success')
    const leap = "Each of those creatures must succeed on a DC 16 Strength or Dexterity saving throw (target's choice) or be knocked prone and take 14 (3d6 + 4) bludgeoning damage plus 14 (3d6 + 4) slashing damage. On a successful save, the creature takes only half the damage."
    expect(read(leap)).toEqual(['3d6+4 bludgeoning (failed save)', '3d6+4 slashing (failed save)'])
    expect(readTarget(leap)).toBe('Strength or Dexterity save DC 16 · half on success')
  })

  it('never shows the monster its own save as the target’s', () => {
    const swallow = 'The target is swallowed, and it takes 21 (6d6) acid damage at the start of each of the behir\'s turns.\nIf the behir takes 30 damage or more on a single turn, the behir must succeed on a DC 14 Constitution saving throw at the end of that turn or regurgitate the creature.'
    expect(read(swallow)).toEqual(['6d6 acid (each turn)'])
    expect(readTarget(swallow)).toBe('')
    expect(readTarget('The giant can, with a successful DC 10 Dexterity saving throw, catch the missile.')).toBe('')
    expect(readTarget('If the target is thrown at another creature, that creature must succeed on a DC 18 Dexterity saving throw or take the same damage.')).toBe('')
  })

  it('shows the save that decides the damage when there are several', () => {
    expect(readTarget('First Roar. Each creature that fails a DC 18 Wisdom saving throw is frightened. Third Roar. Each creature makes a DC 18 Constitution saving throw. On a failed save, a creature takes 44 (8d10) thunder damage. On a successful save, the creature takes half as much damage.'))
      .toBe('Constitution save DC 18 · half on success')
  })

  it('lists both saves when each decides some damage', () => {
    const wall = 'The creature then makes a DC 17 Dexterity saving throw, taking 35 (10d6) cold damage on a failed save. Later, the creature must make a DC 17 Constitution saving throw, taking 17 (5d6) cold damage on a failed save.'
    expect(readTarget(wall)).toBe('Dexterity save DC 17 · Constitution save DC 17')
  })

  it('separates a repeated daily save from the first one', () => {
    expect(read('Hit: 5 (1d6 + 2) piercing damage. It must succeed on a DC 12 Constitution saving throw or become poisoned. Every 24 hours that elapse, the creature must repeat the saving throw, reducing its hit point maximum by 5 (1d10) on a failure.'))
      .toEqual(['1d6+2 piercing', '1d10 hit point maximum loss (failed daily save)'])
  })

  it('offers lost hit points, and leaves out damage the attack already includes', () => {
    expect(read('Hit: 5 (1d4 + 3) piercing damage. At the start of each of its turns, the target loses 5 (1d4 + 3) hit points due to blood loss.'))
      .toEqual(['1d4+3 piercing', '1d4+3 hit point loss (each turn)'])
    expect(read('Hit: 10 (2d6 + 3) bludgeoning damage. Its hit point maximum decreases by 10 (3d6) for every 24 hours that elapse.'))
      .toEqual(['2d6+3 bludgeoning', '3d6 hit point maximum loss (each day)'])
    expect(read('It deals an extra 3 (1d6) fire damage (included in the attack).')).toEqual([])
  })

  it('refuses more dice than the table holds', () => {
    expect(() => read('Hit: 140 (40d6) fire damage.')).toThrow(/table/)
  })
})
