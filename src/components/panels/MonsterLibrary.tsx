import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { BookOpen, ChevronRight, Search, Star } from 'lucide-react'
import { formatSavedRoll } from '../../lib/diceHelpers'
import { catalog, findCreature } from '../../lib/monsterManual/catalog'
import { buildCreatureKitV2 } from '../../lib/monsterManual/creatureKit'
import type { StoredKit } from '../../lib/monsterManual/features'
import { formatCr, systemLabels } from '../../lib/monsterManual/labels'
import type { Creature } from '../../lib/monsterManual/types'
import type { LibraryData } from '../../store/useRollLibraryStore'
import type { SavedRoll } from '../../types/savedRolls'
import { MonsterPage, type MonsterPageState } from './MonsterPage'

export type MonsterView =
  | { screen: 'home' | 'manual' }
  | { screen: 'monster'; key: string; name: string; from: 'home' | 'manual'; instanceId?: string }
export interface MonsterSession extends MonsterPageState { query: string; system: string; cr: string; type: string }
export type SavedMonster = LibraryData['instances'][number]
interface Props {
  view: MonsterView
  onView: (view: MonsterView) => void
  monsters: readonly SavedMonster[]
  session: MonsterSession
  onSession: Dispatch<SetStateAction<MonsterSession>>
  disabled: boolean
  status: string
  onSave: (kit: StoredKit, page?: { name: string }) => void
  onRemove: (monsters: readonly SavedMonster[]) => void
  onRename: (monster: SavedMonster) => void
  onRoll: (roll: SavedRoll) => void
}

const ratings: Record<string, [string, number, number]> = {
  low: ['0 to 1/2', 0, 0.5], easy: ['1 to 4', 1, 4], mid: ['5 to 10', 5, 10], high: ['11 to 16', 11, 16], top: ['17 and up', 17, 99],
}
const types = [...new Set(catalog.flatMap(creature => creature.stats?.type ?? []))].sort()

function describe(creature: Creature | undefined, system: string): string {
  const stats = creature?.stats
  return stats ? `CR ${formatCr(stats.cr)} · ${stats.size} ${stats.type}` : system
}

/** Name matches first, and the start of a name before the middle of one. */
function search({ query, system, cr, type }: MonsterSession): Creature[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const range = ratings[cr]
  const found = catalog.filter(({ name, system: from, stats }) =>
    (system === 'all' || from === system)
    && (!range || (stats && stats.cr >= range[1] && stats.cr <= range[2]))
    && (type === 'all' || stats?.type === type)
    && words.every(word => `${name} ${stats?.type ?? ''} ${stats?.subtype ?? ''}`.toLocaleLowerCase().includes(word)))
  if (!words.length) return found
  const rank = ({ name }: Creature) => {
    const text = name.toLocaleLowerCase()
    return text.startsWith(words[0]) ? 0 : text.includes(words[0]) ? 1 : 2
  }
  return found.sort((a, b) => rank(a) - rank(b))
}

export default function MonsterLibrary({ view, onView, monsters, session, onSession, disabled, status, onSave, onRemove, onRename, onRoll }: Props) {
  const results = useMemo(() => search(session), [session])
  const copies = (key: string) => monsters.filter(monster => monster.kit.provenance.key === key)
  const filtered = session.query || session.system !== 'all' || session.cr !== 'all' || session.type !== 'all'

  function toggle(creature: Creature) {
    const mine = copies(creature.key)
    if (mine.length) onRemove(mine)
    else onSave(buildCreatureKitV2(creature))
  }
  function row(id: string, name: string, detail: string, saved: boolean, open: () => void, star: () => void) {
    return <li key={id} className="monster-row ds-inset">
      <button type="button" id={`monster-${id}`} className="field-focus-ring" onClick={open}>
        <span><strong>{name}</strong><small>{detail}</small></span><ChevronRight size={18} aria-hidden="true" />
      </button>
      <button type="button" className="ds-button ds-quiet" aria-pressed={saved} aria-label={`${saved ? 'Remove' : 'Save'} ${name}`} onClick={star}>
        <Star size={20} fill={saved ? 'currentColor' : 'none'} />
      </button>
    </li>
  }

  if (view.screen === 'monster') {
    const creature = findCreature(view.key)
    // Opened from the list, this is the monster itself. Opened from Monster rolls, or once saved here, it is that saved copy.
    const saved = monsters.find(monster => monster.id === view.instanceId)
    const mine = view.instanceId ? saved ? [saved] : [] : copies(view.key)
    const name = saved?.displayName ?? view.name
    if (creature) return <MonsterPage creature={creature} name={name} saved={mine.length > 0} disabled={disabled} status={status}
      ui={session} onUiChange={change => onSession(previous => ({ ...previous, ...change(previous) }))}
      onToggleSaved={() => { if (mine.length) onRemove(mine); else onSave(buildCreatureKitV2(creature), { name }) }}
      onRename={saved && (() => onRename(saved))} onRoll={onRoll} />
    // A saved monster the manual no longer lists still rolls from its own copy.
    return <div className="monster-page">{saved ? <div className="monster-entries">{saved.kit.cards.map(card =>
      <button key={card.id} type="button" className="ds-button monster-key" disabled={disabled}
        onClick={() => onRoll({ ...card.variants[0].roll, name: `${name} · ${card.label}` })}>
        <strong>{formatSavedRoll(card.variants[0].roll)}</strong><span>{card.label}</span>
      </button>)}</div> : <p>This monster is no longer saved.</p>}</div>
  }

  if (view.screen === 'home') {
    return <>
      <button type="button" id="open-manual" className="ds-button ds-primary w-full" onClick={() => onView({ screen: 'manual' })}><BookOpen size={20} />Monster manual</button>
      {monsters.length ? <ul className="monster-list">{[...monsters].sort((a, b) => a.displayName.localeCompare(b.displayName, 'en', { numeric: true })).map(monster => {
        const creature = findCreature(monster.kit.provenance.key)
        const detail = describe(creature, systemLabels[monster.kit.provenance.system])
        return row(monster.id, monster.displayName, monster.displayName.startsWith(monster.kit.name) ? detail : `${monster.kit.name} · ${detail}`, true,
          () => onView({ screen: 'monster', key: monster.kit.provenance.key, name: monster.displayName, from: 'home', instanceId: monster.id }), () => onRemove([monster]))
      })}</ul> : <div className="library-empty"><Star size={36} /><p>No saved monsters yet.</p></div>}
    </>
  }

  return <div className="space-y-3" data-testid="monster-manual">
    <label className="library-search ds-inset"><Search size={18} />
      <input id="monster-search" type="search" aria-label="Search monsters" placeholder="Search by name or type" maxLength={120} value={session.query}
        onChange={event => { const query = event.target.value; onSession(previous => ({ ...previous, query })) }} />
    </label>
    <div className="monster-filters">
      {([
        ['system', 'Game', [['all', 'All games'], ...Object.entries(systemLabels)]],
        ['cr', 'Challenge rating', [['all', 'Any CR'], ...Object.entries(ratings).map(([id, [label]]) => [id, `CR ${label}`])]],
        ['type', 'Type', [['all', 'Any type'], ...types.map(type => [type, type.charAt(0).toUpperCase() + type.slice(1)])]],
      ] as const).map(([field, label, options]) => <select key={field} className="ds-field" aria-label={label} value={session[field]}
        onChange={event => { const value = event.target.value; onSession(previous => ({ ...previous, [field]: value })) }}>
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>)}
    </div>
    <div className="flex min-h-[44px] items-center justify-between">
      <p role="status" className="text-sm text-theme-text-secondary">{results.length} {results.length === 1 ? 'monster' : 'monsters'}</p>
      {filtered && <button type="button" className="ds-button ds-quiet" onClick={() => onSession(previous => ({ ...previous, query: '', system: 'all', cr: 'all', type: 'all' }))}>Clear</button>}
    </div>
    <ul className="monster-list">{results.map(creature => row(creature.key, creature.name, describe(creature, systemLabels[creature.system]), copies(creature.key).length > 0,
      () => onView({ screen: 'monster', key: creature.key, name: creature.name, from: 'manual' }), () => toggle(creature)))}</ul>
  </div>
}
