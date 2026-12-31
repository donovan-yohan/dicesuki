import type { ReactNode } from 'react'
import { Pencil, Star } from 'lucide-react'
import { CreatureFeatures, type FeatureUiState } from './CreatureFeatures'
import { formatSavedRoll } from '../../lib/diceHelpers'
import { creatureNotes, creatureText } from '../../lib/monsterManual/creatureCopy'
import { compileFeatureIntent, getCreatureFeatures } from '../../lib/monsterManual/creatureKit'
import { formatCr } from '../../lib/monsterManual/labels'
import { compileIntent, recipeLabel } from '../../lib/monsterManual/rollIntent'
import type { Creature, CreatureAction, Intent } from '../../lib/monsterManual/types'
import type { SavedRoll } from '../../types/savedRolls'

export interface MonsterPageState { mode: string; ordinal: string; features: FeatureUiState }
interface Props {
  creature: Creature
  /** What the player calls this one. */
  name: string
  saved: boolean
  disabled: boolean
  status: string
  ui: MonsterPageState
  onUiChange: (change: (previous: MonsterPageState) => MonsterPageState) => void
  onToggleSaved: () => void
  onRename?: () => void
  onRoll: (roll: SavedRoll) => void
}

const modes = [['normal', 'Normal'], ['advantage', 'Advantage'], ['disadvantage', 'Disadvantage']] as const
const ordinals = [['1', '1st attack'], ['2', '2nd attack'], ['3', '3rd or later']] as const
const sections = [['action', 'Actions'], ['legendary', 'Legendary actions'], ['reaction', 'Reactions'], ['ability', 'Traits']] as const
const shortSave: Record<string, string> = { initiative: 'Init', fortitude: 'Fort', reflex: 'Reflex', will: 'Will' }

const signed = (value: number) => `${value < 0 ? '−' : '+'}${Math.abs(value)}`
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export function MonsterPage({ creature, name, saved, disabled, status, ui, onUiChange, onToggleSaved, onRename, onRoll }: Props) {
  const { stats } = creature
  const five = creature.system === '5e'
  const features = getCreatureFeatures(creature)
  const damaging = new Set(creature.actions.filter(action => action.damage.length).map(action => action.name))
  // An ability with its own choices, such as a spell slot, replaces the plain entry of the same name.
  const chosen = new Set(features.filter(feature => feature.rolls.some(roll => roll.selectors.length)).map(feature => feature.name))
  const extras = features.filter(feature => feature.kind === 'spell' || (feature.kind === 'ability' && (chosen.has(feature.name) || !damaging.has(feature.name))))
  const facts = stats && ([
    ['Skills', stats.skills], ['Vulnerable to', stats.vulnerable], ['Resists', stats.resistant], ['Immune to', stats.immune],
    ['Senses', stats.senses], ['Languages', stats.languages],
    ['Scores', Object.entries(stats.scores).map(([id, score]) => `${capital(id)} ${score}`).join(', ')],
  ] as const).filter(([, value]) => value)

  function rename(roll: SavedRoll): SavedRoll {
    return { ...roll, name: `${name}${roll.name.slice(creature.name.length)}` }
  }
  function rollKey(id: string, intent: Intent, value: ReactNode, detail?: string, className = '') {
    const roll = rename(compileIntent(creature, intent))
    return <button key={id} type="button" className={`ds-button monster-key ${className}`} disabled={disabled}
      aria-label={`Roll ${roll.name}${detail && intent.role === 'damage' ? `, ${detail}` : ''}: ${formatSavedRoll(roll)}`} onClick={() => onRoll(roll)}>
      <strong>{value}</strong>{detail && <span>{detail}</span>}
    </button>
  }
  const attackChoice = five ? { mode: ui.mode } : { ordinal: Number(ui.ordinal) }

  function entry(action: CreatureAction) {
    const text = creatureText(action.note)
    const target = action.target && creatureText(action.target).replace(/^Target: /, '')
    const attack = action.attackBonus === undefined ? undefined
      : compileIntent(creature, { role: 'attack', actionId: action.id, ...attackChoice }).flatBonus
    const rolls = attack !== undefined || action.damage.length > 0 || action.usage?.startsWith('Recharge ')
    return <article key={action.id} className="monster-entry ds-inset" aria-label={action.name}>
      <header>
        <h4>{action.name}</h4>
        {action.usage && <span className="ds-chip">{action.usage}</span>}
      </header>
      {rolls && <div className="monster-keys">
        {attack !== undefined && rollKey('attack', { role: 'attack', actionId: action.id, ...attackChoice }, signed(attack), 'to hit', 'ds-primary')}
        {action.damage.map(part => {
          const timing = part.timing === 'conditional' ? 'if it applies' : part.timing === 'immediate' ? undefined : part.timing
          const detail = [part.type, part.choice, timing].filter(Boolean).join(', ')
          return part.recipe.count
            ? rollKey(part.id, { role: 'damage', actionId: action.id, componentId: part.id }, recipeLabel(part.recipe), detail)
            : <p key={part.id} className="monster-flat"><strong>{part.recipe.bonus}</strong><span>{detail}</span></p>
        })}
        {action.usage?.startsWith('Recharge ') && rollKey('recharge', { role: 'recharge', actionId: action.id }, '1d6', 'recharge')}
      </div>}
      {target && <p className="monster-target">{target}</p>}
      {text && (rolls
        ? <details><summary className="field-focus-ring">Full text</summary><p>{text}</p></details>
        : <p>{text}</p>)}
    </article>
  }

  return <div className="monster-page" data-testid="monster-page">
    <div className="monster-summary">
      <p>{stats ? `${stats.size} ${stats.type}${stats.subtype ? ` (${stats.subtype})` : ''}, ${stats.alignment}` : `Pathfinder 2e ${creature.kind === 'npc' ? 'NPC' : 'monster'}`}
        {name !== creature.name && <> · {creature.name}</>}</p>
      <div className="flex flex-none">
        {onRename && <button type="button" className="ds-button ds-quiet" aria-label={`Rename ${name}`} onClick={onRename}><Pencil size={18} /></button>}
        <button type="button" className="ds-button" aria-pressed={saved} onClick={onToggleSaved}>
          <Star size={18} fill={saved ? 'currentColor' : 'none'} />{saved ? 'Saved' : 'Save'}
        </button>
      </div>
    </div>
    {stats && <dl className="monster-stats">
      {([['CR', formatCr(stats.cr)], ['AC', stats.ac], ['HP', stats.hp], ['Speed', stats.speed]] as const).map(([label, value]) => {
        const [main, ...rest] = value.split(/ (?=\()|(?<=\d(?: ft\.)?), /)
        return <div key={label}><dt>{label}</dt><dd>{main}{!!rest.length && <small>{rest.join(', ').replace(/^\((.*)\)$/, '$1')}</small>}</dd></div>
      })}
    </dl>}
    <div className="monster-mode" role="radiogroup" aria-label={five ? 'Roll mode' : 'Attack this turn'}>
      {(five ? modes : ordinals).map(([id, label]) => {
        const chosen = (five ? ui.mode : ui.ordinal) === id
        return <button key={id} type="button" role="radio" aria-checked={chosen} className="ds-button"
          onClick={() => onUiChange(previous => ({ ...previous, [five ? 'mode' : 'ordinal']: id }))}>{label}</button>
      })}
    </div>
    {status && <p role="status" className="text-sm text-theme-text-secondary">{status}</p>}
    <section aria-label="Saves">
      <h3>{five ? 'Saves and initiative' : 'Saves'}</h3>
      <div className="monster-saves">
        {creature.saves.map(save => rollKey(save.id, { role: 'own-save', saveId: save.id, ...(five ? { mode: ui.mode } : {}) },
          signed(save.bonus), shortSave[save.id] ?? capital(save.id)))}
      </div>
    </section>
    {sections.map(([group, title]) => {
      const actions = creature.actions.filter(action => (action.group ?? 'action') === group && !chosen.has(action.name))
      return actions.length > 0 && <section key={group} aria-label={title}>
        <h3>{title}</h3>
        <div className="monster-entries">{actions.map(entry)}</div>
      </section>
    })}
    {extras.length > 0 && <CreatureFeatures features={extras} disabled={disabled} state={ui.features} prefix={`${creature.key}:`}
      onStateChange={change => onUiChange(previous => ({ ...previous, features: typeof change === 'function' ? change(previous.features) : change }))}
      onRoll={(feature, roll, selection) => onRoll(rename(compileFeatureIntent(creature, feature, roll, selection)))} />}
    {creatureNotes(creature.notes).map(note => <p key={note} className="text-sm text-theme-text-secondary">{note}</p>)}
    {!!facts?.length && <dl className="monster-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    <footer className="monster-legal" aria-label="Source">
      {creature.source.publication} · <a className="field-focus-ring" href={creature.source.licenseUrl} target="_blank" rel="noopener noreferrer">{creature.source.license}</a> · <a className="field-focus-ring" href={creature.source.noticeUrl} target="_blank" rel="noopener noreferrer">Attribution</a>
    </footer>
  </div>
}
