export type SystemId = '5e' | 'pf2e'
export type ProviderId = 'dnd5eapi' | 'foundry-pf2e'
export interface Recipe { count: number; sides: 4 | 6 | 8 | 10 | 12 | 20; bonus: number }
export interface DamageComponent {
  id: string
  type: string
  timing: 'immediate' | 'conditional' | 'persistent' | 'splash'
  /** When conditional damage applies, such as "failed Con save" or "each turn". */
  when?: string
  recipe: Recipe
  choice?: string
  pointer: string
}
export interface CreatureAction {
  id: string
  name: string
  attackBonus?: number
  traits: string[]
  damage: DamageComponent[]
  target?: string
  note: string
  pointer: string
  /** Part of the stat block this sits in. Missing means an ordinary action. */
  group?: 'action' | 'ability' | 'legendary' | 'reaction'
  /** How often it can be used, such as "Recharge 5–6" or "3/day". */
  usage?: string
}
export interface CreatureStats {
  size: string; type: string; subtype?: string; alignment: string; cr: number; xp: number
  ac: string; hp: string; speed: string; scores: Record<string, number>
  skills: string; vulnerable: string; resistant: string; immune: string; senses: string; languages: string
}
export interface Creature {
  id: string
  key: string
  name: string
  system: SystemId
  edition: string
  provider: ProviderId
  kind: 'npc' | 'monster'
  source: {
    sourceId: string
    url: string
    revision: string
    sha256: string
    importedAt: string
    publication: string
    license: string
    licenseUrl: string
    noticeUrl: string
  }
  stats?: CreatureStats
  actions: CreatureAction[]
  saves: { id: string; name: string; bonus: number; pointer: string }[]
  notes: string[]
  overrides: { pointer: string; fragment: string }[]
}
export type Intent =
  | { role: 'recharge'; actionId: string; mode?: undefined; ordinal?: undefined }
  | { role: 'attack'; actionId: string; mode?: string; ordinal?: number }
  | { role: 'damage'; actionId: string; componentId: string; mode?: string; ordinal?: number }
  | { role: 'own-save'; saveId: string; mode?: string; ordinal?: number }
