import { describe, expect, it } from 'vitest'
import { validateStoredKit } from './features'
import { catalog, findCreature } from './catalog'
import { buildCreatureKitV2 } from './creatureKit'
import { compileIntent } from './rollIntent'
import type { Creature, CreatureAction } from './types'

const five = (index: string) => findCreature(`5e:srd-5.1-2014:dnd5eapi:${index}`)!
const action = (creature: Creature, name: string) => creature.actions.find(entry => entry.name.startsWith(name))!
const dice = (entry: CreatureAction) => entry.damage.map(({ recipe, type, choice, when }) =>
  [recipe.count ? `${recipe.count}d${recipe.sides}${recipe.bonus ? `+${recipe.bonus}` : ''}` : recipe.bonus, type, choice, when && `(${when})`].filter(Boolean).join(' '))

describe('monster catalog', () => {
  it('lists the whole open 5e set and the Pathfinder creatures once each', () => {
    expect(catalog.filter(creature => creature.system === '5e')).toHaveLength(334)
    expect(catalog.filter(creature => creature.system === 'pf2e')).toHaveLength(5)
    expect(new Set(catalog.map(creature => creature.key)).size).toBe(catalog.length)
  })

  it('still finds every monster people could save before the full list', () => {
    for (const index of ['guard', 'priest', 'giant-spider', 'young-red-dragon']) expect(five(index), index).toBeDefined()
    for (const id of ['Aktz95gNNzfAiTzk', 'h4gPulyY9uzkAbyo', 'BWm17BRQYGMLqtNe', 'Twvzy1yRo6m6dM8D', 'JFmFuoOzCwc3hA1H'])
      expect(findCreature(`pf2e:remaster:foundry-pf2e:${id}`), id).toBeDefined()
  })

  // Typed from the published stat blocks, not copied out of the import.
  it.each([
    ['goblin', 0.25, '15', '7', 2, 'Scimitar', 4, ['1d6+2 slashing']],
    ['owlbear', 3, '13', '59', 1, 'Beak', 7, ['1d10+5 piercing']],
    ['wyvern', 6, '13', '110', 0, 'Stinger', 7, ['2d6+4 piercing', '7d6 poison (failed Con save)']],
    ['giant-spider', 1, '14', '26', 3, 'Bite', 5, ['1d8+3 piercing', '2d8 poison (failed Con save)']],
    ['guard', 0.125, '16', '11', 1, 'Spear', 3, ['1d6+1 piercing one hand', '1d8+1 piercing two hands']],
    ['bugbear', 1, '16', '27', 2, 'Javelin', 4, ['2d6+2 piercing in melee', '1d6+2 piercing at range']],
    ['swarm-of-rats', 0.25, '10', '24', 0, 'Bites', 2, ['2d6 piercing normally', '1d6 piercing at half its hit points']],
    ['adult-red-dragon', 17, '19', '256', 0, 'Bite', 14, ['2d10+8 piercing', '2d6 fire']],
    ['azer', 2, '15', '39', 1, 'Warhammer', 5, ['1d8+3 bludgeoning one hand', '1d10+3 bludgeoning two hands', '1d6 fire']],
    ['dryad', 1, '11', '22', 1, 'Club with shillelagh', 6, ['1d8+4 bludgeoning']],
    ['bat', 0, '12', '1', 2, 'Bite', 0, ['1 piercing']],
  ])('matches the stat block of a %s', (index, cr, ac, hp, initiative, attack, bonus, damage) => {
    const creature = five(index)
    expect(creature.stats).toMatchObject({ cr, ac: expect.stringMatching(new RegExp(`^${ac}\\b`)), hp: expect.stringMatching(new RegExp(`^${hp} `)) })
    expect(creature.saves.find(save => save.id === 'initiative')!.bonus).toBe(initiative)
    expect(action(creature, attack).attackBonus).toBe(bonus)
    expect(dice(action(creature, attack))).toEqual(damage)
  })

  it('has dice for the breath weapons and healing the source data leaves out', () => {
    expect(dice(action(five('adult-gold-dragon'), 'Breath'))).toEqual(['12d10 fire (failed Dex save)'])
    expect(action(five('adult-gold-dragon'), 'Breath')).toMatchObject({ target: expect.stringContaining('Dexterity save DC 21'), usage: 'Recharge 5–6' })
    expect(dice(action(five('unicorn'), 'Healing Touch'))).toEqual(['2d8+2 healing'])
    expect(action(five('giant-spider'), 'Web').target).toBe('Strength check DC 12')
  })

  it('can roll everything it shows, and save it', () => {
    for (const creature of catalog) {
      const names: string[] = []
      for (const save of creature.saves) compileIntent(creature, { role: 'own-save', saveId: save.id })
      for (const entry of creature.actions) {
        if (entry.attackBonus !== undefined) expect(compileIntent(creature, { role: 'attack', actionId: entry.id }).flatBonus).toBe(entry.attackBonus)
        if (entry.usage?.startsWith('Recharge ')) expect(compileIntent(creature, { role: 'recharge', actionId: entry.id }).dice[0]).toMatchObject({ type: 'd6', quantity: 1 })
        for (const part of entry.damage) if (part.recipe.count) {
          const roll = compileIntent(creature, { role: 'damage', actionId: entry.id, componentId: part.id })
          expect(roll.dice[0]).toMatchObject({ type: `d${part.recipe.sides}`, quantity: part.recipe.count })
          expect(roll.flatBonus).toBe(part.recipe.bonus)
          names.push(roll.name)
        }
      }
      if (creature.system === '5e') expect(new Set(names).size, `${creature.name} has two rolls with one name`).toBe(names.length)
      const kit = buildCreatureKitV2(creature)
      expect(validateStoredKit(JSON.parse(JSON.stringify(kit))), creature.name).toEqual(kit)
    }
  })
})
