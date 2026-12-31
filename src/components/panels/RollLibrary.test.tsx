import { beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { SavedRollsPanel } from './SavedRollsPanel'
import { useAuthStore } from '../../store/useAuthStore'
import { useRollLibraryStore } from '../../store/useRollLibraryStore'
import { useSavedRollsStore } from '../../store/useSavedRollsStore'
import { buildCreatureKit, buildCreatureKitV2 } from '../../lib/monsterManual/creatureKit'
import { catalog } from '../../lib/monsterManual/catalog'
import legacyPriest from '../../test/fixtures/legacyPriestKit.json'
import { executeAdmittedRoll } from '../../lib/monsterManual/execution'
vi.mock('./BottomSheet',()=>({BottomSheet:({children,isOpen,title,onBack}:{children:React.ReactNode;isOpen:boolean;title:string;onBack?:()=>void})=>isOpen?<div><h2>{title}</h2>{onBack&&<button aria-label="Back" onClick={onBack}/>}{children}</div>:null}))
vi.mock('../../contexts/DiceBackendContext',()=>({useDiceBackend:()=>({})}))
vi.mock('../../lib/monsterManual/execution',()=>({quickActionState:()=> 'ready',executeAdmittedRoll:vi.fn()}))
beforeEach(()=>{localStorage.clear();useAuthStore.setState({status:'loading',user:null});useAuthStore.setState({status:'guest'});useSavedRollsStore.setState({savedRolls:[],deletedRolls:{}});vi.clearAllMocks();HTMLElement.prototype.scrollIntoView=vi.fn();vi.spyOn(window,'confirm').mockReturnValue(true)})
const monster = (id: string) => catalog.find(creature => creature.source.sourceId === id)!
const saved = () => useRollLibraryStore.getState().data.instances
/** Puts a library on disk and signs in to it again, as a returning visitor would. */
function restore(instances: unknown[]) {
  const data = { version: 1, groups: [], memberships: {}, ungroupedCollapsed: false, instances }
  localStorage.setItem(useRollLibraryStore.getState().scope!, JSON.stringify(data))
  act(() => { useAuthStore.setState({ status: 'loading' }); useAuthStore.setState({ status: 'guest' }) })
  return data
}
async function openMonsters(onClose = () => {}) {
  const view = render(<SavedRollsPanel isOpen onClose={onClose} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Monster rolls' }))
  await screen.findByRole('button', { name: 'Monster manual' })
  return view
}
function search(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Monster manual' }))
  fireEvent.change(screen.getByLabelText('Search monsters'), { target: { value: text } })
}
/** A row's own button, not its star. */
const row = (name: string) => screen.getByText(name, { selector: 'strong' }).closest('button')!
const lastRoll = () => vi.mocked(executeAdmittedRoll).mock.calls.at(-1)!

it('saves a whole monster with its star, keeps it under Monster rolls, and can undo a removal', async () => {
  await openMonsters()
  search('goblin')
  fireEvent.click(screen.getByRole('button', { name: 'Save Goblin' }))
  expect(saved().map(entry => entry.displayName)).toEqual(['Goblin'])
  expect(screen.getByRole('button', { name: 'Remove Goblin' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove Goblin' }))
  expect(saved()).toEqual([])
  expect(screen.getByText('No saved monsters yet.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(saved().map(entry => entry.displayName)).toEqual(['Goblin'])
  expect(executeAdmittedRoll).not.toHaveBeenCalled()
})

it('finds monsters by name, type and challenge rating', async () => {
  await openMonsters()
  search('dragon red')
  expect(screen.getByRole('status')).toHaveTextContent('5 monsters')
  fireEvent.change(screen.getByLabelText('Challenge rating'), { target: { value: 'top' } })
  expect(screen.getByRole('status')).toHaveTextContent('2 monsters')
  fireEvent.change(screen.getByLabelText('Game'), { target: { value: 'pf2e' } })
  expect(screen.getByRole('status')).toHaveTextContent('0 monsters')
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(screen.getByRole('status')).toHaveTextContent('339 monsters')
})

it('rolls from a monster nobody saved, and comes back to the same page', async () => {
  const onClose = vi.fn()
  const view = await openMonsters(onClose)
  search('giant spider')
  fireEvent.click(row('Giant Spider'))
  fireEvent.click(screen.getByRole('radio', { name: 'Advantage' }))
  fireEvent.click(screen.getByRole('button', { name: /^Roll Giant Spider · Bite attack/ }))
  await waitFor(() => expect(executeAdmittedRoll).toHaveBeenCalledOnce())
  expect(lastRoll()[0]).toMatchObject({ name: 'Giant Spider · Bite attack', flatBonus: 5, dice: [{ type: 'd20', rollCount: 2, keepMode: 'highest' }] })
  view.rerender(<SavedRollsPanel isOpen={false} onClose={onClose} />)
  view.rerender(<SavedRollsPanel isOpen onClose={onClose} />)
  expect(screen.getByRole('radio', { name: 'Advantage' })).toBeChecked()
  fireEvent.click(await screen.findByRole('button', { name: /^Roll Giant Spider · Bite poison damage/ }))
  await waitFor(() => expect(executeAdmittedRoll).toHaveBeenCalledTimes(2))
  expect(lastRoll()[0]).toMatchObject({ flatBonus: 0, dice: [{ type: 'd8', quantity: 2 }] })
  expect(saved()).toEqual([])
})

it('starts each monster on a normal roll', async () => {
  await openMonsters()
  search('ogre')
  fireEvent.click(row('Ogre'))
  fireEvent.click(screen.getByRole('radio', { name: 'Disadvantage' }))
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(row('Ogre Zombie'))
  expect(screen.getByRole('radio', { name: 'Normal' })).toBeChecked()
})

it('group search/move/remove keeps personal identity/formula/revision and duplicate/favorite available',()=>{
 const roll={id:'personal',createdAt:1,updatedAt:4,name:'Lucky',flatBonus:3,dice:[{id:'d',type:'d6' as const,quantity:2,perDieBonus:0}]}
 useSavedRollsStore.setState({savedRolls:[roll]});render(<SavedRollsPanel isOpen onClose={()=>{}}/>)
 fireEvent.click(screen.getByRole('button',{name:'New group'}));fireEvent.change(screen.getByLabelText('Group name'),{target:{value:'Combat'}});fireEvent.click(screen.getByRole('button',{name:'Save'}))
 fireEvent.click(screen.getByRole('button',{name:'More actions for Lucky'}));fireEvent.click(screen.getByRole('button',{name:'Move to group'}));const group=useRollLibraryStore.getState().data.groups[0]
 fireEvent.change(screen.getByLabelText('Destination group'),{target:{value:group.id}});fireEvent.click(screen.getByRole('button',{name:'Apply'}))
 expect(within(screen.getByRole('region',{name:'Combat group'})).getByRole('button',{name:'Roll Lucky'})).toBeInTheDocument()
 fireEvent.click(screen.getByText('Remove group'));expect(useSavedRollsStore.getState().savedRolls).toEqual([roll]);expect(useRollLibraryStore.getState().data.memberships.personal).toBeUndefined()
 expect(executeAdmittedRoll).not.toHaveBeenCalled()
})
it('says so when a monster cannot be saved, and forgets the screen when the account changes', async () => {
  await openMonsters()
  search('priest')
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  fireEvent.click(screen.getByRole('button', { name: 'Save Priest' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save library on this device.')
  expect(screen.queryByText(/saved to Monster rolls/)).toBeNull()
  expect(saved()).toEqual([])
  storage.mockRestore()
  act(() => { useAuthStore.setState({ status: 'loading' }); useAuthStore.setState({ status: 'guest' }) })
  expect(await screen.findByRole('button', { name: 'Monster manual' })).toBeInTheDocument()
  expect(screen.queryByLabelText('Search monsters')).toBeNull()
})

it('late base acknowledgement cannot close or mark a new account library', async()=>{
 const roll={id:'shared-id',name:'Before switch',createdAt:1,flatBonus:0,dice:[{id:'d',type:'d20' as const,quantity:1,perDieBonus:0}]}
 useSavedRollsStore.setState({savedRolls:[roll]})
 let acknowledge!:()=>void;let finish!:()=>void
 vi.mocked(executeAdmittedRoll).mockImplementationOnce(async(_roll,_backend,onBase)=>{acknowledge=onBase;await new Promise<void>(resolve=>{finish=resolve})})
 const onClose=vi.fn();render(<SavedRollsPanel isOpen onClose={onClose}/>);fireEvent.click(screen.getByRole('button',{name:'Roll Before switch'}))
 act(()=>{useAuthStore.setState({status:'loading'});useAuthStore.setState({status:'guest'})})
 await act(async()=>{acknowledge();finish()})
 expect(onClose).not.toHaveBeenCalled();expect(useSavedRollsStore.getState().savedRolls[0].lastUsed).toBeUndefined()
})

it('gives a monster saved long ago its current rolls without touching what is stored', async () => {
  const data = restore([{ id: 'legacy-priest', displayName: 'Sister Mira', collapsed: false, createdAt: 1, kit: legacyPriest }])
  await openMonsters()
  fireEvent.click(row('Sister Mira'))
  expect(screen.getByRole('heading', { name: 'Sister Mira' })).toBeInTheDocument()
  const cure = within(screen.getByRole('region', { name: 'Spellbook' })).getByText('Cure Wounds', { selector: 'summary' })
  fireEvent.click(cure)
  fireEvent.change(screen.getByLabelText('Cure Wounds Healing Spell slot'), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Roll Cure Wounds · Healing · 3d8 + 3' }))
  await waitFor(() => expect(executeAdmittedRoll).toHaveBeenCalledOnce())
  expect(lastRoll()[0]).toMatchObject({ name: 'Sister Mira · Cure Wounds · Healing', flatBonus: 3, dice: [{ type: 'd8', quantity: 3 }] })
  // One entry with its slot choices, not a second copy fixed at the lowest slot.
  expect(screen.getAllByText('Divine Eminence')).toHaveLength(1)
  expect(screen.getByRole('link', { name: 'Attribution' })).toHaveAttribute('href', '/licenses/monster-manual/5e-attribution.txt')
  expect(useRollLibraryStore.getState().data).toEqual(data)
})

it('renames a saved monster and uses that name on its rolls', async () => {
  useRollLibraryStore.getState().addCreature(useRollLibraryStore.getState().token!, buildCreatureKitV2(monster('goblin')))
  await openMonsters()
  fireEvent.click(row('Goblin'))
  fireEvent.click(screen.getByRole('button', { name: 'Rename Goblin' }))
  fireEvent.change(screen.getByLabelText('Monster name'), { target: { value: 'Snik' } })
  fireEvent.submit(screen.getByLabelText('Monster name').closest('form')!)
  expect(screen.getByRole('heading', { name: 'Snik' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^Roll Snik · Scimitar attack/ }))
  await waitFor(() => expect(lastRoll()[0].name).toBe('Snik · Scimitar attack'))
})

it('never removes anything from a button that says Save', async () => {
  const kit = buildCreatureKitV2(monster('goblin'))
  restore(['Boss', 'Minion'].map((displayName, index) => ({ id: displayName, displayName, collapsed: false, createdAt: index, kit })))
  await openMonsters()
  fireEvent.click(row('Minion'))
  const star = () => screen.getByRole('button', { name: /^Saved?$/ })
  fireEvent.click(star())
  expect(saved().map(entry => entry.displayName)).toEqual(['Boss'])
  expect(star()).toHaveTextContent('Save')
  fireEvent.click(star())
  expect(saved().map(entry => entry.displayName)).toEqual(['Boss', 'Minion'])
  expect(star()).toHaveTextContent('Saved')
  expect(screen.getByRole('button', { name: 'Rename Minion' })).toBeInTheDocument()

  fireEvent.click(star())
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(saved().map(entry => entry.displayName)).toEqual(['Boss', 'Minion'])
  expect(star()).toHaveTextContent('Saved')
  expect(window.confirm).not.toHaveBeenCalled()
})

it('shows the new name at once when a monster is saved and renamed in the manual', async () => {
  await openMonsters()
  search('goblin')
  fireEvent.click(row('Goblin'))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  fireEvent.click(screen.getByRole('button', { name: 'Rename Goblin' }))
  fireEvent.change(screen.getByLabelText('Monster name'), { target: { value: 'Snik' } })
  fireEvent.submit(screen.getByLabelText('Monster name').closest('form')!)
  expect(screen.getByRole('heading', { name: 'Snik' })).toBeInTheDocument()
  expect(saved().map(entry => entry.displayName)).toEqual(['Snik'])
})

it('puts a failed save where the last message was, and an undo is all or nothing', async () => {
  const kit = buildCreatureKitV2(monster('goblin'))
  restore(Array.from({ length: 50 }, (_, index) => ({ id: `g${index}`, displayName: `Goblin ${index}`, collapsed: false, createdAt: 1, kit })))
  await openMonsters()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Goblin 7' }))
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(saved()).toHaveLength(49)
  storage.mockRestore()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(saved().filter(entry => entry.displayName === 'Goblin 7')).toHaveLength(1)

  search('ogre')
  fireEvent.click(screen.getByRole('button', { name: 'Save Ogre' }))
  expect(screen.getByRole('alert')).toHaveTextContent('You can save up to 50 monsters. Remove one to save another.')
  expect(screen.getByRole('alert')).toHaveClass('monster-notice')
  expect(screen.queryByText(/saved to Monster rolls/)).toBeNull()
})

it('keeps an Undo with its own message, and says the name a copy was really given', async () => {
  const kit = buildCreatureKitV2(monster('goblin'))
  restore(['Goblin', 'Snik'].map(displayName => ({ id: displayName, displayName, collapsed: false, createdAt: 1, kit })))
  await openMonsters()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Snik' }))
  fireEvent.click(row('Goblin'))
  vi.mocked(executeAdmittedRoll).mockRejectedValueOnce(new Error('Table is full'))
  fireEvent.click(screen.getByRole('button', { name: /^Roll Goblin · Scimitar attack/ }))
  expect(await screen.findByText('Table is full')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Saved' }))
  act(() => { useRollLibraryStore.getState().addCreature(useRollLibraryStore.getState().token!, kit) })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByText('Goblin 2 saved to Monster rolls.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Goblin 2' })).toBeInTheDocument()
})

it('removes several copies in one write, or none', async () => {
  const kit = buildCreatureKitV2(monster('goblin'))
  restore(['a', 'b'].map(id => ({ id, displayName: `Goblin ${id}`, collapsed: false, createdAt: 1, kit })))
  await openMonsters()
  search('goblin')
  vi.mocked(window.confirm).mockReturnValueOnce(true)
  const storage = vi.spyOn(Storage.prototype, 'setItem')
  fireEvent.click(screen.getByRole('button', { name: 'Remove Goblin' }))
  expect(storage).toHaveBeenCalledOnce()
  storage.mockRestore()
  expect(saved()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(saved().map(entry => entry.id)).toEqual(['a', 'b'])
})

it('names each grip of a two-handed weapon in the roll', async () => {
  await openMonsters()
  search('guard')
  fireEvent.change(screen.getByLabelText('Game'), { target: { value: '5e' } })
  fireEvent.click(row('Guard'))
  fireEvent.click(screen.getByRole('button', { name: /^Roll Guard · Spear piercing damage, two hands/ }))
  await waitFor(() => expect(lastRoll()[0]).toMatchObject({ name: 'Guard · Spear piercing damage, two hands', dice: [{ type: 'd8' }] }))
})

it('asks before the manual removes several saved copies of one monster', async () => {
  const kit = buildCreatureKitV2(monster('goblin'))
  restore(['a', 'b'].map(id => ({ id, displayName: `Goblin ${id}`, collapsed: false, createdAt: 1, kit })))
  await openMonsters()
  search('goblin')
  vi.mocked(window.confirm).mockReturnValueOnce(false)
  fireEvent.click(screen.getByRole('button', { name: 'Remove Goblin' }))
  expect(saved()).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove Goblin a' }))
  expect(saved().map(entry => entry.id)).toEqual(['b'])
})

it('rolls a saved monster from its own copy when the manual no longer has it', async () => {
  const kit = structuredClone(buildCreatureKit(monster('goblin')))
  kit.provenance.key = '5e:gone'
  restore([{ id: 'gone', displayName: 'Old Goblin', collapsed: false, createdAt: 1, kit }])
  await openMonsters()
  fireEvent.click(row('Old Goblin'))
  fireEvent.click(screen.getByRole('button', { name: /Scimitar · slashing/ }))
  await waitFor(() => expect(lastRoll()[0]).toMatchObject({ flatBonus: 2, dice: [{ type: 'd6', quantity: 1 }] }))
})

it('reads a zero on a d10 as ten for monsters', async () => {
  await openMonsters()
  search('young red dragon')
  fireEvent.click(row('Young Red Dragon'))
  fireEvent.click(screen.getByRole('button', { name: /^Roll Young Red Dragon · Bite piercing damage/ }))
  await waitFor(() => expect(lastRoll()[3]).toEqual({ d10ZeroIsTen: true }))
  expect(lastRoll()[0]).toMatchObject({ flatBonus: 6, dice: [{ type: 'd10', quantity: 2 }] })
})
