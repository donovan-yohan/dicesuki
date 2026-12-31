import pathfinder from '../../generated/monsterManual.json'
import srd from '../../generated/monsterManual5e.json'
import type { Creature, CreatureAction, CreatureStats } from './types'

/* Every monster, over half a megabyte of it. Only the monster screens may import this
   file, and they load on demand, so it never slows down opening the app. */

type SrdAction = Pick<CreatureAction, 'id' | 'name' | 'group' | 'attackBonus' | 'target' | 'usage'> & {
  text: string
  damage: Omit<CreatureAction['damage'][number], 'pointer'>[]
}
type SrdCreature = CreatureStats & { index: string; name: string; saves: Record<string, number>; actions: SrdAction[] }

const saveNames: Record<string, string> = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }

function fromSrd({ index, name, saves, actions, ...stats }: SrdCreature): Creature {
  const pointer = `/${index}`
  // Monsters saved before the full list arrived are found again by this key.
  const key = `5e:srd-5.1-2014:dnd5eapi:${index}`
  return {
    id: `${key}:${srd.revision}`, key, name, system: '5e', edition: 'SRD 5.1 (2014)', provider: 'dnd5eapi',
    kind: stats.type === 'humanoid' ? 'npc' : 'monster', stats,
    source: {
      sourceId: index, url: srd.url, revision: srd.revision, sha256: srd.sha256, importedAt: '2026-12-31T00:00:00.000Z',
      publication: 'System Reference Document 5.1', license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', noticeUrl: '/licenses/monster-manual/5e-attribution.txt',
    },
    actions: actions.map(({ text, damage, ...action }) => ({
      ...action, traits: [], note: text, pointer: `${pointer}/${action.id}`,
      damage: damage.map(part => ({ ...part, pointer: `${pointer}/${action.id}/desc` })),
    })),
    saves: [
      ...Object.entries(saves).map(([id, bonus]) => ({ id, name: saveNames[id], bonus, pointer: `${pointer}/proficiencies` })),
      { id: 'initiative', name: 'Initiative', bonus: Math.floor((stats.scores.dex - 10) / 2), pointer: `${pointer}/dexterity` },
    ],
    notes: [], overrides: [],
  }
}

export const catalog: readonly Creature[] = [
  ...(srd.creatures as unknown as SrdCreature[]).map(fromSrd),
  ...(pathfinder as Creature[]).filter(creature => creature.system === 'pf2e'),
].sort((a, b) => a.name.localeCompare(b.name, 'en'))

const byKey = new Map(catalog.map(creature => [creature.key, creature]))
export const findCreature = (key: string): Creature | undefined => byKey.get(key)
