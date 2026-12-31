import templates from '../../generated/monsterFeatures.json'
import type { SavedRoll } from '../../types/savedRolls'
import { validateKit, type CreatureKit, type KitCard } from '../rollLibrary'
import { findCreature } from './catalog'
import { creatureNotes, creatureText } from './creatureCopy'
import { freshFeatureRoll, resolveFeatureVariant, validateStoredKit, type CreatureKitV2, type FeatureDefinition, type FeatureRoll, type Selection } from './features'
import { compileIntent, compileRecipe } from './rollIntent'
import { pfStrikeBonus } from './rules/pf2e'
import type { Creature, Intent, Recipe } from './types'

interface Template extends Omit<FeatureDefinition, 'rolls'> { rolls: (Omit<FeatureRoll,'variants'> & {variants: {id:string;label:string;selection:Selection;recipe:Recipe}[]})[] }
const featureTemplates = templates as unknown as Record<string, Template[]>
export function getCreatureFeatures(creature: Creature): readonly FeatureDefinition[] {
  if (findCreature(creature.key) !== creature) throw new Error('Unreviewed creature revision')
  return structuredClone(featureTemplates[creature.key] ?? []).map(feature => ({...feature, rolls: feature.rolls.map(roll => ({...roll,variants:roll.variants.map(variant=>{
    const recipe={...variant.recipe}
    if(roll.kind==='spell-attack' && creature.system==='pf2e')recipe.bonus=pfStrikeBonus(recipe.bonus,[],Number(variant.selection.ordinal))
    const mode=creature.system==='5e'&&(roll.kind==='spell-attack'||roll.kind==='check')?variant.selection.mode:undefined
    return {id:variant.id,label:variant.label,selection:{...variant.selection},roll:compileRecipe(creature,recipe,`${feature.name} · ${roll.label}`,roll.damageType??variant.selection.damageType,mode)}
  })}))}))
}
export function compileFeatureIntent(creature: Creature, featureId: string, rollId: string, selection: Selection): SavedRoll {
  const feature=getCreatureFeatures(creature).find(f=>f.id===featureId)
  const roll=feature?.rolls.find(r=>r.id===rollId)
  if(!roll)throw new Error('Unknown creature feature roll')
  return freshFeatureRoll(resolveFeatureVariant(roll,selection).roll)
}
export function buildCreatureKitV2(creature: Creature): CreatureKitV2 {
  return validateStoredKit({...buildCreatureKit(creature),version:2,features:getCreatureFeatures(creature)}) as CreatureKitV2
}
export function buildCreatureKit(c: Creature): CreatureKit {
  const cards: KitCard[] = []
  const constants: string[] = []
  function add(id: string, label: string, intent: Exclude<Intent, { role: 'recharge' }>, target?: string) {
    const modes = c.system === '5e' && intent.role !== 'damage' ? ['normal', 'advantage', 'disadvantage'] : []
    const variants = modes.length ? modes.map(mode => ({ id: mode, label: mode, roll: compileIntent(c, { ...intent, mode }) }))
      : c.system === 'pf2e' && intent.role === 'attack' ? [1, 2, 3].map(ordinal => ({ id: String(ordinal), label: `${ordinal === 3 ? '3rd+' : ordinal === 2 ? '2nd' : '1st'} attack`, roll: compileIntent(c, { ...intent, ordinal }) }))
        : [{ id: 'normal', label: 'Normal', roll: compileIntent(c, intent) }]
    cards.push({ id, label, role: intent.role, variants, ...(target ? {target: creatureText(target)} : {}) })
  }
  for (const a of c.actions) {
    if (a.attackBonus !== undefined) add(`attack:${a.id}`, a.name, { role: 'attack', actionId: a.id }, a.target)
    for (const d of a.damage) {
      const label = `${a.name} · ${d.type} · ${d.timing}${d.choice ? ` · ${d.choice}` : ''}`
      if (!d.recipe.count) constants.push(`${label}: ${d.recipe.bonus}`)
      else add(`damage:${a.id}:${d.id}`, label, { role: 'damage', actionId: a.id, componentId: d.id }, a.target)
    }
  }
  for (const s of c.saves) add(`save:${s.id}`, s.id === 'initiative' ? s.name : `${s.name} save`, { role: 'own-save', saveId: s.id })
  return validateKit({ version: 1, name: c.name, provenance: { id: c.id, key: c.key, system: c.system, edition: c.edition, provider: c.provider, source: { ...c.source } }, cards, constants,
    notes: creatureNotes([...c.notes, ...c.actions.flatMap(a => {
      const details = [a.target, a.note].filter((v): v is string => !!v)
      return details.length ? details.map(note => `${a.name}: ${note}`) : a.attackBonus === undefined && !a.damage.length ? [a.name] : []
    })]) })
}
