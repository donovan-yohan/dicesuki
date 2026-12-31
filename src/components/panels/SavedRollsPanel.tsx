import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { BottomSheet } from './BottomSheet'
import { SavedRollCard } from './saved-rolls/SavedRollCard'
import { Bookmark, FolderPlus, Plus, Search } from 'lucide-react'
import { RollBuilder, type RollChanges } from './saved-rolls/RollBuilder'
import type { MonsterSession, MonsterView, SavedMonster } from './MonsterLibrary'
import { diceIssue } from '../../lib/rollDiceLabels'
import { useInventoryStore } from '../../store/useInventoryStore'
import type { StoredKit } from '../../lib/monsterManual/features'
import { useDiceBackend } from '../../contexts/DiceBackendContext'
import type { TableDieSummary } from '../../types/tableDice'
import type { SavedRoll } from '../../types/savedRolls'
import { useSavedRollsStore } from '../../store/useSavedRollsStore'
import { useRollLibraryStore, currentLibraryScope } from '../../store/useRollLibraryStore'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { useDiceStore } from '../../store/useDiceStore'
import { createClientId } from '../../lib/clientId'
import type { SavedRollScoring } from '../../lib/savedRollPlan'
import { executeAdmittedRoll, quickActionState } from '../../lib/monsterManual/execution'
import { sameRevision } from '../../lib/tableRoll'

const button = 'ds-button text-sm'
const primary = 'ds-button ds-primary text-sm'
const field = 'ds-field'

// The full monster list is large, so it downloads the first time someone opens it.
const MonsterLibrary = lazy(() => import('./MonsterLibrary').catch(() => ({
  default: () => <p role="alert">Couldn’t load the monsters. Reload the page and try again.</p>,
})))

type Tab = 'personal' | 'creatures'
interface Session { token: string | null; query: string; tag: string; monsters: MonsterSession; scroll: Record<string, number> }
interface Props { isOpen: boolean; onClose: () => void; tableDice?: TableDieSummary[]; result?: SavedRoll | 'new' }
export function SavedRollsPanel({ isOpen, onClose, result, tableDice=[] }: Props) {
  const token=useRollLibraryStore(s=>s.token)
  const [tab,setTab]=useState<Tab>('personal')
  const [view,setView]=useState<MonsterView>({screen:'home'})
  const session=useMemo<Session>(()=>({token,query:'',tag:'',scroll:{},
    monsters:{query:'',system:'all',cr:'all',type:'all',mode:'normal',ordinal:'1',features:{choices:{},queries:{},expanded:{}}}}),[token])
  useEffect(()=>setView({screen:'home'}),[token])
  if (!isOpen) return null
  return <OpenLibrary isOpen onClose={onClose} result={result} tableDice={tableDice} tab={tab} setTab={setTab} view={view} setView={setView} session={session} />
}

/** The list row a monster page was opened from. Saving on the page must not change it. */
const rowOf = (view: Extract<MonsterView, { screen: 'monster' }>) => view.from === 'home' ? view.instanceId ?? view.key : view.key

function OpenLibrary(props: ViewProps) {
  const [openedFor] = useState(props.session.token)
  return <LibraryView {...props} key={props.session.token ?? 'loading'} result={openedFor === props.session.token ? props.result : undefined} />
}

interface Editor {
  initial?: SavedRoll
  target?: SavedRoll
  fromTable?: boolean
}

interface ViewProps extends Props { tab: Tab; setTab: (tab: Tab) => void; view: MonsterView; setView: (view: MonsterView) => void; session: Session }
function LibraryView({isOpen,onClose,tableDice=[],result,tab,setTab,view,setView,session}:ViewProps) {
  const lib=useRollLibraryStore()
  const personal=useSavedRollsStore()
  const token=lib.token
  const ready=!!token && lib.scope===currentLibraryScope()
  const [query,setQuery]=useState(session.query)
  const [monsterSession,setMonsterSession]=useState(session.monsters)
  const [tag,setTag]=useState(session.tag)
  const [editor, setEditor] = useState<Editor | null>(() => result === 'new' ? { fromTable: true } : result ? {
    initial: result,
    target: personal.savedRolls.find(roll => sameRevision(roll, result)),
    fromTable: true,
  } : null)
  const [error,setError]=useState<string|null>(null)
  const [message,setMessage]=useState('')
  const [removed,setRemoved]=useState<readonly SavedMonster[]>([])
  const [starting,setStarting]=useState(false)
  const [form,setForm]=useState<{kind:'group'|'instance'|'move';id?:string;name:string}|null>(null)
  const executeLatch=useRef(false)
  const root=useRef<HTMLDivElement>(null)
  const openRef=useRef(isOpen)
  openRef.current=isOpen
  const focusFrames=useRef(new Set<number>())
  const formInput=useRef<HTMLInputElement>(null)
  const backFocus=useRef<HTMLElement|null>(null)
  // Each screen keeps its own place, so a roll and a return land where the player left.
  const inside=tab==='creatures'&&view.screen!=='home'
  const place=tab==='personal'?tab:view.screen==='monster'?`monster:${rowOf(view)}`:view.screen
  const backend=useDiceBackend()
  useMultiplayerStore(s=>s.dice); useMultiplayerStore(s=>s.connectionStatus); useMultiplayerStore(s=>s.localPlayerId)
  useMultiplayerStore(s=>s.pendingLocalRolls); useMultiplayerStore(s=>s.pendingInventoryDieIds);useMultiplayerStore(s=>s.pendingSpawnRollBarriers)
  useDiceStore(s=>s.savedRollExecution)
  const wavesPending=useDiceStore(s=>s.savedRollWavesPending)
  const state=quickActionState()
  const disabled=!ready||starting||state!=='ready'
  useEffect(()=>{session.query=query;session.tag=tag;session.monsters=monsterSession},[session,query,tag,monsterSession])
  useEffect(()=>{const scroller=root.current?.closest('[data-sheet-content]');if(!scroller || editor)return;const save=()=>{session.scroll[place]=scroller.scrollTop};scroller.scrollTop=session.scroll[place]??0;scroller.addEventListener('scroll',save);return()=>scroller.removeEventListener('scroll',save)},[session,place,editor])
  useEffect(()=>{if(form)(formInput.current??root.current?.querySelector<HTMLSelectElement>('select[aria-label="Destination group"]'))?.focus()},[form])
  function attempt(action:()=>void){setError(null);try{if(!ready||useRollLibraryStore.getState().token!==token||lib.scope!==currentLibraryScope())throw new Error('Library account changed. Try again.');action()}catch(e){setMessage('');setError(e instanceof Error?e.message:'Could not save library.')}}
  useEffect(() => {
    openRef.current = true
    const frames = focusFrames.current
    return () => {
      openRef.current = false
      frames.forEach(cancelAnimationFrame)
      frames.clear()
    }
  }, [])
  function scheduleFocus(callback:()=>void){const frame=requestAnimationFrame(()=>{focusFrames.current.delete(frame);if(openRef.current&&root.current?.isConnected&&useRollLibraryStore.getState().token===token)callback()});focusFrames.current.add(frame)}
  function focus(id: string) {
    scheduleFocus(() => {
      const target = document.getElementById(id)
      if (target) target.focus()
      else if (id === 'group-ungrouped') document.getElementById('new-roll')?.focus()
    })
  }
  function clearNotice() { setError(null);setMessage('');setRemoved([]) }
  function switchTab(next: Tab) {
    setTab(next);setForm(null);clearNotice()
  }
  function openView(next: MonsterView) {
    if (next.screen === 'monster') {
      session.scroll[`monster:${rowOf(next)}`] = 0
      setMonsterSession(previous => ({ ...previous, mode: 'normal', ordinal: '1' }))
    }
    setView(next);setForm(null);clearNotice()
    scheduleFocus(() => root.current?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[aria-label="Back"]')?.focus({ preventScroll: true }))
  }
  function goBack() {
    const row = view.screen === 'monster' ? `monster-${rowOf(view)}` : 'open-manual'
    setView({ screen: view.screen === 'monster' ? view.from : 'home' });setForm(null);clearNotice()
    scheduleFocus(() => (document.getElementById(row) ?? document.getElementById('open-manual'))?.focus({ preventScroll: true }))
  }
  function saveMonster(kit: StoredKit, page?: { name: string }) {
    attempt(() => {
      const instanceId = lib.addCreature(token!, kit, page?.name)
      setRemoved([])
      // A name already in use gets a number, so say the one it was given.
      const name = useRollLibraryStore.getState().data.instances.find(monster => monster.id === instanceId)!.displayName
      setMessage(`${name} saved to Monster rolls.`)
      // From here on the page is about the copy just saved, so it can be renamed.
      if (page && view.screen === 'monster') setView({ ...view, name, instanceId })
    })
  }
  function removeMonsters(monsters: readonly SavedMonster[]) {
    if (monsters.length > 1 && !confirm(`Remove all ${monsters.length} saved copies of ${monsters[0].kit.name}?`)) return
    attempt(() => {
      lib.removeInstances(token!, monsters.map(monster => monster.id))
      setRemoved(monsters)
      setMessage(`${monsters.length > 1 ? `${monsters.length} copies` : monsters[0].displayName} removed.`)
      // Keep the name on the page in case it is saved again.
      if (view.screen === 'monster' && view.instanceId) setView({ ...view, name: monsters[0].displayName })
    })
  }
  function restoreMonsters() {
    attempt(() => {
      lib.restoreInstances(token!, removed)
      setRemoved([])
      setMessage('')
    })
  }
  function openForm(value:NonNullable<typeof form>){backFocus.current=document.activeElement as HTMLElement;setForm(value)}
  function closeForm(){setForm(null);scheduleFocus(()=>backFocus.current?.focus())}
  async function execute(roll:SavedRoll,personalId?:string,scoring?:SavedRollScoring) {
    if(executeLatch.current||!ready||!token||useRollLibraryStore.getState().token!==token)return
    executeLatch.current=true;setStarting(true);clearNotice()
    try {
      const problem = diceIssue(roll.dice, useInventoryStore.getState().dice)
      if (problem) throw new Error(problem)
      await executeAdmittedRoll(roll, backend, () => {
        if (useRollLibraryStore.getState().token !== token || currentLibraryScope() !== lib.scope) return
        if (personalId) personal.markRollAsUsed(personalId, roll)
        const room = useMultiplayerStore.getState()
        if (room.localPlayerId && room.players.size > 1 && room.selectedPlayerId !== room.localPlayerId) {
          room.setSelectedPlayerId(room.localPlayerId)
        }
        if (openRef.current) onClose()
      }, scoring)
    }
    catch(e){setError(e instanceof Error?e.message:'Could not start roll.')}
    finally{executeLatch.current=false;setStarting(false)}
  }
  function saveForm(){if(!form||!token)return;attempt(()=>{
    if(form.kind==='group') {if(form.id){lib.editGroup(token,form.id,{name:form.name});focus(`group-${form.id}`)}else {const id=lib.addGroup(token,form.name);focus(`group-${id}`)}}
    if(form.kind==='instance'){lib.editInstance(token,form.id!,{displayName:form.name});scheduleFocus(()=>backFocus.current?.focus())}
    if(form.kind==='move'){lib.moveRoll(token,form.id!,form.name||null);focus(`group-${form.name||'ungrouped'}`);setMessage('Roll moved')}
    setForm(null)
  })}
  const filtered=personal.savedRolls.filter(r=> (!query||`${r.name} ${r.description??''} ${(r.tags??[]).join(' ')}`.toLowerCase().includes(query.toLowerCase()))&&(!tag||r.tags?.includes(tag)))
  const searching=!!(query||tag)
  function personalSection(id: string, label: string, collapsed: boolean) {
    const ungrouped = id === 'ungrouped'
    const rolls = filtered.filter(roll => (lib.data.memberships[roll.id] ?? 'ungrouped') === id)
      .sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite))
    if (!rolls.length && (searching || ungrouped)) return null
    const showGroup = !ungrouped || lib.data.groups.length > 0
    const expanded = !showGroup || searching || !collapsed
    function toggle() {
      if (ungrouped) lib.collapseUngrouped(token!, !collapsed)
      else lib.editGroup(token!, id, { collapsed: !collapsed })
    }
    function removeGroup() {
      if (!confirm('Remove this group? Its rolls will move to Ungrouped.')) return
      attempt(() => {
        lib.removeGroup(token!, id)
        focus('group-ungrouped')
      })
    }
    return (
      <section key={id} className="space-y-2" aria-label={`${label} group`}>
        {showGroup && <div className="flex items-start gap-1">
          <button id={`group-${id}`} className={`${button} flex-1 justify-start text-left break-words`}
            disabled={searching} aria-expanded={expanded} aria-controls={`group-content-${id}`} onClick={() => attempt(toggle)}>
            {expanded ? '▾' : '▸'} {label} · {rolls.length}
          </button>
          {!ungrouped && <details>
            <summary className={button} aria-label={`Group options for ${label}`}>⋯</summary>
            <div className="flex flex-col gap-1">
              <button className={button} onClick={() => openForm({ kind: 'group', id, name: label })}>Rename group</button>
              <button className={button} onClick={removeGroup}>Remove group</button>
            </div>
          </details>}
        </div>}
        <div id={`group-content-${id}`} hidden={!expanded}>
          {expanded && (rolls.length ? <div className="grid gap-3 md:grid-cols-2">
            {rolls.map(roll => <SavedRollCard key={roll.id} roll={roll}
              onRoll={recipe => void execute(recipe, recipe.id)} onEdit={openEditor}
              onDelete={recipe => { if (confirm(`Delete "${recipe.name}"?`)) attempt(() => personal.deleteRoll(recipe.id)) }}
              onToggleFavorite={recipe => attempt(() => personal.toggleFavorite(recipe.id))}
              onDuplicate={recipe => attempt(() => personal.duplicateRoll(recipe.id))}
              onMove={recipe => openForm({ kind: 'move', id: recipe.id, name: lib.data.memberships[recipe.id] ?? '' })}
              disabled={disabled} />)}
          </div> : <p className="text-sm text-theme-text-muted">No rolls in this group</p>)}
        </div>
      </section>
    )
  }
  function openEditor(roll?: SavedRoll) {
    backFocus.current = document.activeElement as HTMLElement
    setMessage('')
    setError(null)
    setForm(null)
    setEditor({ initial: roll, target: roll })
  }

  function closeEditor() {
    setError(null)
    if (editor?.fromTable) { onClose(); return }
    setEditor(null)
    const id = editor?.target?.id
    scheduleFocus(() => {
      const selector = id ? `article[data-roll-id="${CSS.escape(id)}"] [aria-label="Edit roll"]` : '#new-roll'
      root.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true })
    })
  }

  function saveRoll(changes: RollChanges, copy = false) {
    attempt(() => {
      const target = !copy && editor?.target
      const id = target ? target.id : createClientId('roll')
      if (target) {
        personal.updateRoll(target.id, changes, target)
      } else {
        personal.addRoll({ ...changes, id, createdAt: Date.now() })
      }
      setEditor(null)
      setTab('personal')
      setQuery('')
      setTag('')
      setMessage(`${target ? 'Updated' : 'Saved'} “${changes.name}”.`)
      scheduleFocus(() => {
        const saved = root.current?.querySelector<HTMLButtonElement>(`article[data-roll-id="${CSS.escape(id)}"] button[data-roll-action]`)
        saved?.focus({ preventScroll: true })
        saved?.scrollIntoView?.({ block: 'nearest' })
      })
    })
  }

  const returnToTable = () => document.querySelector<HTMLButtonElement>(
    result === 'new' ? '[data-nav-item="ROLL"]'
      : result ? '[data-testid="edit-table-roll"]' : 'button[aria-label="Saved rolls"]',
  )
  if (editor && ready) {
    return <RollBuilder initialRoll={editor.initial} tableDice={tableDice} updating={!!editor.target}
      returnFocus={returnToTable}
      onSave={saveRoll} onCancel={closeEditor} onClose={onClose} guest={lib.scope?.endsWith(':guest')}
      disabled={disabled} error={error} onRoll={roll => void execute(roll)} />
  }

  const opened = view.screen === 'monster' ? lib.data.instances.find(monster => monster.id === view.instanceId) : undefined
  const title = !inside ? 'Saved rolls' : view.screen === 'monster' ? opened?.displayName ?? view.name : 'Monster manual'
  const status = starting ? 'Starting roll…' : wavesPending ? 'Still rolling — waiting for the follow-up dice to land.' : state === 'rolling' ? 'Your dice are still rolling.' : state === 'disconnected' ? 'Room disconnected. Reconnect to roll.' : ''

  return <BottomSheet isOpen={isOpen} onClose={onClose} onBack={inside ? goBack : undefined} title={title} desktopClassName="roll-library lg:mx-auto lg:max-w-4xl"
    height="85dvh" handleOnlyDrag constrainToViewport returnFocus={returnToTable}>
  <div ref={root} className="space-y-4 min-w-0 text-theme-text" onKeyDown={e=>{
    if(e.key!=='Escape')return
    if(form){e.preventDefault();e.stopPropagation();closeForm();return}
    const details=(e.target as HTMLElement).closest('details[open]');if(details){e.preventDefault();e.stopPropagation();details.removeAttribute('open');details.querySelector('summary')?.focus();return}
    if(inside){e.preventDefault();e.stopPropagation();goBack()}
  }}>
    {!inside&&<div role="tablist" aria-label="Roll library" className="sticky top-0 z-10 grid grid-cols-2 gap-1 bg-theme-surface py-1">{(['personal','creatures'] as const).map((t,index)=><button key={t} id={`library-tab-${t}`} role="tab" aria-selected={tab===t} aria-controls={`library-panel-${t}`} tabIndex={tab===t?0:-1} className={button} onClick={()=>switchTab(t)} onKeyDown={e=>{const keys=['ArrowLeft','ArrowRight','Home','End'];if(keys.includes(e.key)){e.preventDefault();const next=e.key==='Home'?'personal':e.key==='End'?'creatures':index===0?'creatures':'personal';switchTab(next);focus(`library-tab-${next}`)}}}>{t==='personal'?'Your rolls':'Monster rolls'}</button>)}</div>}
    {!ready?<p role="status">Loading library…</p>:<>
      {(tab==='personal'?error||lib.notice:!error&&lib.notice)&&<p role="alert" className="ds-inset p-3 text-sm">{tab==='personal'&&error||lib.notice}</p>}
      {!lib.canWrite&&<button className={button} onClick={()=>{if(confirm('Reset groups and saved monsters on this device? Your own rolls will not be deleted.'))attempt(()=>lib.resetCurrentScope(token!))}}>Reset this library</button>}
      {message&&tab==='personal'&&<p role="status" className="text-sm">{message}</p>}
      {form&&<form className="ds-panel p-3 space-y-2" onSubmit={e=>{e.preventDefault();saveForm()}}>
        {form.kind==='move'?<label>Move roll to group<select aria-label="Destination group" className={field} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}><option value="">Ungrouped</option>{lib.data.groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>:<label>{form.kind==='instance'?'Monster name':'Group name'}<input ref={formInput} className={field} maxLength={80} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>}
        <div className="flex gap-2"><button className={primary} type="submit">{form.kind==='move'?'Apply':'Save'}</button><button className={button} type="button" onClick={closeForm}>Cancel</button></div>
      </form>}
      <div role={inside ? undefined : 'tabpanel'} id={`library-panel-${tab}`} aria-labelledby={inside ? undefined : `library-tab-${tab}`} className="space-y-4">
        {tab==='personal'?<>
          <button type="button" id="new-roll" className="ds-button ds-primary w-full" onClick={() => openEditor()}><Plus size={20} />New roll</button>
          {(personal.savedRolls.length > 5 || searching) && <label className="library-search ds-inset"><Search size={18} />
            <input aria-label="Search rolls" type="search" placeholder="Search rolls" value={query} maxLength={120} onChange={event => setQuery(event.target.value)} />
          </label>}
          {!!personal.getAllTags().length&&<label className="block text-sm">Filter tag<select className={field} value={tag} onChange={e=>setTag(e.target.value)}><option value="">All tags</option>{personal.getAllTags().map(t=><option key={t}>{t}</option>)}</select></label>}
          {searching&&<p role="status">Search results · {filtered.length} rolls</p>}
          {lib.data.groups.map(g=>personalSection(g.id,g.name,g.collapsed))}
          {personalSection('ungrouped','Ungrouped',lib.data.ungroupedCollapsed)}
          {!personal.savedRolls.length && <div className="library-empty"><Bookmark size={36} /><p>No saved rolls yet.</p></div>}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-sm text-theme-text-secondary">{lib.scope?.endsWith(':guest') ? 'Saved on this device' : 'Groups are saved on this device'}</p>
            <button type="button" className="ds-button ds-quiet" onClick={() => openForm({ kind: 'group', name: '' })}><FolderPlus size={18} />New group</button>
          </div>
        </>:<>
          <Suspense fallback={<p role="status">Loading monsters…</p>}>
            <MonsterLibrary view={view} onView={openView} monsters={lib.data.instances} session={monsterSession} onSession={setMonsterSession}
              disabled={disabled} status={status} onSave={saveMonster} onRemove={removeMonsters}
              onRename={monster => openForm({ kind: 'instance', id: monster.id, name: monster.displayName })}
              onRoll={roll => void execute(roll, undefined, { d10ZeroIsTen: true })} />
          </Suspense>
          {(error || message) && <div role={error ? 'alert' : 'status'} className="ds-notice monster-notice">
            <span>{error ?? message}</span>{removed.length > 0 && <button type="button" className="ds-button ds-compact" onClick={restoreMonsters}>Undo</button>}
          </div>}
        </>}
        {tab==='personal'&&<p role="status" className="text-sm text-theme-text-secondary" data-testid={wavesPending?'saved-roll-waves-pending':undefined}>{status}</p>}
      </div>
    </>}
  </div>
  </BottomSheet>
}
