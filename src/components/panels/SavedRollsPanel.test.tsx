import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DiceBackendProvider } from '../../contexts/DiceBackendProvider'
import type { DiceBackendState } from '../../contexts/DiceBackendContext'
import { useInventoryStore } from '../../store/useInventoryStore'
import { useDiceStore } from '../../store/useDiceStore'
import { useMultiplayerStore, type MultiplayerDie } from '../../store/useMultiplayerStore'
import { useSavedRollsStore } from '../../store/useSavedRollsStore'
import type { SavedRoll } from '../../types/savedRolls'
import type { PercentilePresentationFields } from '../../lib/percentileRolls'
import { SavedRollsPanel } from './SavedRollsPanel'
import { useAuthStore } from '../../store/useAuthStore'
import { useRollLibraryStore as library } from '../../store/useRollLibraryStore'
import { buildCreatureKit } from '../../lib/monsterManual/creatureKit'
import { LIBRARY_LIMITS } from '../../lib/rollLibrary'
import { catalog } from '../../lib/monsterManual/catalog'

vi.mock('./BottomSheet', () => ({
  BottomSheet: ({ isOpen, children, title }: { isOpen: boolean; children: ReactNode; title: string }) => (
    isOpen ? <section aria-label={title}>{children}</section> : null
  ),
}))

const savedRoll: SavedRoll = {
  id: 'roll-1',
  name: 'Room fireball',
  flatBonus: 4,
  createdAt: 1,
  dice: [{
    id: 'entry-1',
    type: 'd6',
    quantity: 2,
    perDieBonus: 2,
    sources: [
      { kind: 'specific', dieId: 'inventory-d6' },
      { kind: 'anonymous', quantity: 1 },
    ],
  }],
}

function roomDie(id: string, ownerId = 'player-1'): MultiplayerDie {
  return {
    id,
    ownerId,
    diceType: 'd6',
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    targetPosition: [0, 0, 0],
    targetRotation: [0, 0, 0, 1],
    prevPosition: [0, 0, 0],
    prevRotation: [0, 0, 0, 1],
    isRolling: false,
    faceValue: null,
  }
}

/**
 * Record every base-wave spawn regardless of which backend method took it.
 *
 * A PLAIN entry source spawns owned-first through `addDie(type)` now, so a test
 * that only stubs `addGenericDie` would see nothing. Only the percentile TENS
 * half and follow-up wave dice still take the deliberately-generic path.
 */
function recordSpawns(
  spawn: (type: string, presentation?: PercentilePresentationFields) => string,
) {
  return {
    addDie: vi.fn((
      type: string,
      _inventoryDieId?: string,
      presentation?: PercentilePresentationFields,
    ) => spawn(type, presentation)),
    addGenericDie: vi.fn((type: string, presentation?: PercentilePresentationFields) =>
      spawn(type, presentation)),
  } as unknown as Partial<DiceBackendState>
}

function renderPanel(backendOverrides: Partial<DiceBackendState> = {}) {
  const onClose = vi.fn()
  const backend: DiceBackendState = {
    addStandardDie: vi.fn(() => 'spawn-standard'),
    mode: 'multiplayer',
    roll: vi.fn(),
    addDie: vi.fn(() => 'spawn-specific'),
    addGenericDie: vi.fn(() => 'spawn-generic'),
    removeDie: vi.fn(),
    clearAll: vi.fn(),
    rollHistory: [],
    clearHistory: vi.fn(),
    multiplayer: {
      players: new Map(),
      localPlayerId: 'player-1',
      roomId: 'solo',
      connectionStatus: 'connected',
    },
    ...backendOverrides,
  }

  render(
    <DiceBackendProvider value={backend}>
      <SavedRollsPanel isOpen onClose={onClose} />
    </DiceBackendProvider>,
  )

  return { backend, onClose }
}

describe('SavedRollsPanel room execution', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAuthStore.setState({status:'loading',user:null});useAuthStore.setState({status:'guest'})
    useDiceStore.getState().reset()
    useMultiplayerStore.getState().reset()
    useMultiplayerStore.setState({
      connectionStatus: 'connected',
      localPlayerId: 'player-1',
      roomId: 'solo',
      dice: new Map([['old-die', roomDie('old-die')]]),
    })
    useInventoryStore.getState().reset()
    const die = useInventoryStore.getState().addDie({
      type: 'd6', name: 'Fire', rarity: 'rare', setId: 'starter-devil',
      appearance: { baseColor: '#b91c1c', accentColor: '#ffffff', material: 'plastic' },
      vfx: {}, isFavorite: false, isLocked: false, tags: [], source: 'starter', assignedToRolls: [],
    })
    useInventoryStore.setState({ dice: [{ ...die, id: 'inventory-d6' }] })
    useSavedRollsStore.setState({ savedRolls: [savedRoll], currentlyEditing: null })
  })

  it.each([
    ['invalid JSON','{broken'],
    ['future version','{"version":2}'],
    ['oversized bytes',' '.repeat(LIBRARY_LIMITS.bytes+1)],
  ])('shows %s recovery without hiding personal rolls behind Loading',(_label,raw)=>{
    const scope=library.getState().scope!,old=library.getState().token!
    localStorage.setItem(scope,raw)
    useAuthStore.setState({status:'loading'});useAuthStore.setState({status:'guest'})
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
    try{
      renderPanel()
      expect(screen.queryByText('Loading library…')).not.toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(/could not be read/i)
      expect(screen.getByRole('button',{name:'Roll Room fireball'})).toBeEnabled()
      const reset=screen.getByRole('button',{name:'Reset this library'})
      fireEvent.click(reset);expect(localStorage.getItem(scope)).toBe(raw)
      confirm.mockReturnValue(true);fireEvent.click(reset)
      expect(confirm).toHaveBeenLastCalledWith(expect.stringMatching(/groups.*monsters.*your own rolls/i))
      expect(screen.queryByRole('button',{name:'Reset this library'})).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(library.getState().token).not.toBe(old)
      expect(library.getState().canWrite).toBe(true)
      expect(useSavedRollsStore.getState().savedRolls).toEqual([savedRoll])
    }finally{confirm.mockRestore()}
  })

  it('keeps valid recovered creature recipes executable through native room admission without rewriting rejected bytes',async()=>{
    const scope=library.getState().scope!,kit=buildCreatureKit(catalog.find(c=>c.source.sourceId==='guard')!)
    const raw=JSON.stringify({version:1,groups:[],memberships:{},ungroupedCollapsed:false,instances:[{id:'kept',displayName:'Recovered',createdAt:1,collapsed:false,kit},{id:'bad',kit:{}}]})
    localStorage.setItem(scope,raw);useAuthStore.setState({status:'loading'});useAuthStore.setState({status:'guest'})
    const roll=vi.fn(()=>useMultiplayerStore.setState(s=>({rollStartedSequence:s.rollStartedSequence+1,lastRollStartedDiceIds:['recovered-die']})))
    const {onClose}=renderPanel({
      clearAll:vi.fn(()=>useMultiplayerStore.setState({dice:new Map()})),
      addDie:vi.fn(()=>{useMultiplayerStore.setState({dice:new Map([['recovered-die',{...roomDie('recovered-die'),diceType:'d20'}]])});return 'recovered-die'}),roll,
    })
    expect(screen.queryByText('Loading library…')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/read.only/i)
    fireEvent.click(screen.getByRole('tab',{name:'Monster rolls'}))
    fireEvent.click((await screen.findByText('Recovered',{selector:'strong'})).closest('button')!)
    fireEvent.click(screen.getAllByRole('button',{name:/^Roll Recovered .*1d20/})[0])
    await waitFor(()=>expect(onClose).toHaveBeenCalledOnce())
    expect(roll).toHaveBeenCalledOnce();expect(useDiceStore.getState().activeSavedRoll?.name).toContain('Recovered')
    expect(localStorage.getItem(scope)).toBe(raw)
  })

  it.each([false, true])('keeps exact bonuses after out-of-order spawn acknowledgements (usage write blocked: %s)', async blocked => {
    const operations: string[] = []
    const clearAll = vi.fn(() => {
      operations.push('clear')
      useMultiplayerStore.setState({ dice: new Map() })
    })
    // Both sources of the entry take `addDie` now: the specific one by id, the
    // plain one owned-first (which falls back to a basic inside the real
    // backend). The id distinguishes them here.
    const addDie = vi.fn((_type: string, inventoryDieId?: string) => {
      const id = inventoryDieId ? 'spawn-specific' : 'spawn-generic'
      operations.push(id)
      if (id === 'spawn-generic') {
        setTimeout(() => {
          useMultiplayerStore.setState({
            dice: new Map([
              ['unrelated', roomDie('unrelated', 'other-player')],
              ['spawn-generic', roomDie('spawn-generic')],
              ['spawn-specific', roomDie('spawn-specific')],
            ]),
          })
        }, 0)
      }
      return id
    })
    const addGenericDie = vi.fn(() => 'never-used')
    const roll = vi.fn(() => {
      operations.push('roll')
      useMultiplayerStore.setState((state) => ({
        rollStartedSequence: state.rollStartedSequence + 1,
        lastRollStartedDiceIds: ['spawn-specific', 'spawn-generic'],
      }))
    })
    const { onClose } = renderPanel({ clearAll, addDie, addGenericDie, roll })

    const write = Storage.prototype.setItem
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (blocked && key === 'dicesuki-saved-rolls') throw new Error('quota')
      write.call(this, key, value)
    })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Roll Room fireball' }))
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
      expect(spy).toHaveBeenCalledWith('dicesuki-saved-rolls', expect.stringContaining('lastUsed'))
      expect(!!useSavedRollsStore.getState().savedRolls[0].lastUsed).toBe(!blocked)
    } finally { spy.mockRestore() }
    expect(operations).toEqual(['clear', 'spawn-specific', 'spawn-generic', 'roll'])
    // Last arg is the presentation-extras slot: `undefined` outside a percentile
    // pair. The plain source passes no inventory die id, which is what makes it
    // owned-first-then-basic rather than a named spawn.
    expect(addDie).toHaveBeenCalledWith('d6', 'inventory-d6', undefined)
    expect(addDie).toHaveBeenCalledWith('d6', undefined, undefined)
    expect(addGenericDie).not.toHaveBeenCalled()
    const active = useDiceStore.getState().activeSavedRoll
    expect(active?.name).toBe('Room fireball')
    expect(active?.flatBonus).toBe(4)
    expect(Array.from(active?.perDieBonuses.entries() ?? [])).toEqual([
      ['spawn-specific', 2],
      ['spawn-generic', 2],
    ])
  })

  it('surfaces a spawn failure and never rolls', async () => {
    const roll = vi.fn()
    const { onClose } = renderPanel({
      clearAll: vi.fn(() => useMultiplayerStore.setState({ dice: new Map() })),
      addDie: vi.fn(() => {
        useMultiplayerStore.setState({
          roomActionError: { code: 'DICE_LIMIT', message: 'Table is full (30/30 dice)' },
        })
        return null
      }),
      roll,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Room fireball' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Table is full')
    expect(roll).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(useDiceStore.getState().activeSavedRoll).toBeNull()
  })

  it('surfaces a roll rejection after acknowledged spawns', async () => {
    const roll = vi.fn(() => {
      useMultiplayerStore.setState({
        roomActionError: { code: 'ROLL_REJECTED', message: 'The room rejected this roll.' },
      })
    })
    renderPanel({
      clearAll: vi.fn(() => useMultiplayerStore.setState({ dice: new Map() })),
      addDie: vi.fn(() => {
        useMultiplayerStore.setState({ dice: new Map([['spawn-specific', roomDie('spawn-specific')]]) })
        return 'spawn-specific'
      }),
      addGenericDie: vi.fn(() => {
        useMultiplayerStore.setState((state) => ({
          dice: new Map([...state.dice, ['spawn-generic', roomDie('spawn-generic')]]),
        }))
        return 'spawn-generic'
      }),
      roll,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Room fireball' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('room rejected this roll')
    expect(roll).toHaveBeenCalledOnce()
    expect(useDiceStore.getState().activeSavedRoll).toBeNull()
  })

  it('budgets the capacity against dice clearAll will not remove', async () => {
    // Arrange — 25 foreign dice stay on the table; clearAll only clears our own,
    // so only 5 of the room's 30 slots will actually be free.
    const foreignDice = new Map(
      Array.from({ length: 25 }, (_, i) => [`foreign-${i}`, roomDie(`foreign-${i}`, 'player-2')] as const),
    )
    useMultiplayerStore.setState({
      dice: new Map([...foreignDice, ['old-die', roomDie('old-die')]]),
    })
    useSavedRollsStore.setState({
      savedRolls: [{
        ...savedRoll,
        name: 'Six dice',
        dice: [{
          id: 'entry-six',
          type: 'd6',
          quantity: 6,
          perDieBonus: 0,
          sources: [{ kind: 'anonymous', quantity: 6 }],
        }],
      }],
      currentlyEditing: null,
    })
    const clearAll = vi.fn()
    const roll = vi.fn()
    const { onClose } = renderPanel({ clearAll, roll })

    // Act — 6 dice fits the 30-die room but not the 5 free slots
    fireEvent.click(screen.getByRole('button', { name: 'Roll Six dice' }))

    // Assert
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Only 5 of the room's 30 dice are free",
    )
    expect(clearAll).not.toHaveBeenCalled()
    expect(roll).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('still executes a roll that fits the free capacity beside foreign dice', async () => {
    // Arrange — 24 foreign dice leave 6 free; the roll needs 2
    const foreignDice = new Map(
      Array.from({ length: 24 }, (_, i) => [`foreign-${i}`, roomDie(`foreign-${i}`, 'player-2')] as const),
    )
    useMultiplayerStore.setState({
      dice: new Map([...foreignDice, ['old-die', roomDie('old-die')]]),
    })
    const clearAll = vi.fn(() => {
      useMultiplayerStore.setState({ dice: new Map(foreignDice) })
    })
    const addDie = vi.fn((_type: string, inventoryDieId?: string) => {
      const id = inventoryDieId ? 'spawn-specific' : 'spawn-generic'
      useMultiplayerStore.setState((state) => ({
        dice: new Map([...state.dice, [id, roomDie(id)]]),
      }))
      return id
    })
    const addGenericDie = vi.fn(() => 'never-used')
    const roll = vi.fn(() => {
      useMultiplayerStore.setState((state) => ({
        rollStartedSequence: state.rollStartedSequence + 1,
        lastRollStartedDiceIds: ['spawn-specific', 'spawn-generic'],
      }))
    })
    const { onClose } = renderPanel({ clearAll, addDie, addGenericDie, roll })

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Roll Room fireball' }))

    // Assert
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(roll).toHaveBeenCalledOnce()
  })

  it('refuses an over-capacity legacy roll without clearing the table', async () => {
    // Arrange — a roll saved before the 30-dice cap existed
    useSavedRollsStore.setState({
      savedRolls: [{
        ...savedRoll,
        name: 'Legacy avalanche',
        dice: [{
          id: 'entry-huge',
          type: 'd6',
          quantity: 31,
          perDieBonus: 0,
          sources: [{ kind: 'anonymous', quantity: 31 }],
        }],
      }],
      currentlyEditing: null,
    })
    const clearAll = vi.fn()
    const roll = vi.fn()
    const { onClose } = renderPanel({ clearAll, roll })

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Roll Legacy avalanche' }))

    // Assert — guarded client-side, never reaching a server DICE_LIMIT
    expect(await screen.findByRole('alert')).toHaveTextContent('Rolls are limited to 30 dice')
    expect(screen.getByRole('alert')).toHaveTextContent('needs 31')
    expect(clearAll).not.toHaveBeenCalled()
    expect(roll).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('lets 15 percentile dice through — exactly the 30-dice cap', async () => {
    // A d100 is TWO physical dice, so 15 sources is the cap exactly, not 15.
    useSavedRollsStore.setState({
      savedRolls: [{
        ...savedRoll,
        name: 'Fifteen percentiles',
        dice: [{
          id: 'entry-15-d100',
          type: 'd10',
          quantity: 15,
          perDieBonus: 0,
          percentile: true,
          sources: [{ kind: 'anonymous', quantity: 15 }],
        }],
      }],
      currentlyEditing: null,
    })

    const spawnedIds: string[] = []
    const { onClose } = renderPanel({
      clearAll: vi.fn(() => useMultiplayerStore.setState({ dice: new Map() })),
      ...recordSpawns((type) => {
        const id = `${type}-${spawnedIds.length}`
        spawnedIds.push(id)
        useMultiplayerStore.setState((state) => ({
          dice: new Map([...state.dice, [id, roomDie(id)]]),
        }))
        return id
      }),
      roll: vi.fn(() => {
        useMultiplayerStore.setState((state) => ({
          rollStartedSequence: state.rollStartedSequence + 1,
          lastRollStartedDiceIds: [...spawnedIds],
        }))
      }),
    })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Fifteen percentiles' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(spawnedIds).toHaveLength(30)
  })

  it('caps 16 percentile dice with the roll-capacity message (32 > 30)', async () => {
    useSavedRollsStore.setState({
      savedRolls: [{
        ...savedRoll,
        name: 'Sixteen percentiles',
        dice: [{
          id: 'entry-16-d100',
          type: 'd10',
          quantity: 16,
          perDieBonus: 0,
          percentile: true,
          sources: [{ kind: 'anonymous', quantity: 16 }],
        }],
      }],
      currentlyEditing: null,
    })
    const clearAll = vi.fn()
    const roll = vi.fn()
    const { onClose } = renderPanel({ clearAll, roll })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Sixteen percentiles' }))

    // The guard must count PHYSICAL dice: 16 sources are 32 dice, not 16.
    expect(await screen.findByRole('alert')).toHaveTextContent('Rolls are limited to 30 dice')
    expect(screen.getByRole('alert')).toHaveTextContent('needs 32')
    expect(clearAll).not.toHaveBeenCalled()
    expect(roll).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('spawns a d10tens + d10 pair per percentile die and records the pairing', async () => {
    useSavedRollsStore.setState({
      savedRolls: [{
        id: 'roll-d100',
        name: 'Percentile check',
        flatBonus: 0,
        createdAt: 1,
        dice: [{
          id: 'entry-d100',
          type: 'd10',
          quantity: 2,
          perDieBonus: 3,
          percentile: true,
          sources: [{ kind: 'anonymous', quantity: 2 }],
        }],
      }],
      currentlyEditing: null,
    })

    const spawned: Array<{ type: string; presentation?: PercentilePresentationFields }> = []
    const roll = vi.fn(() => {
      useMultiplayerStore.setState((state) => ({
        rollStartedSequence: state.rollStartedSequence + 1,
        lastRollStartedDiceIds: ['d10tens-0', 'd10-1', 'd10tens-2', 'd10-3'],
      }))
    })
    const { onClose } = renderPanel({
      clearAll: vi.fn(() => useMultiplayerStore.setState({ dice: new Map() })),
      ...recordSpawns((type, presentation) => {
        const id = `${type}-${spawned.length}`
        spawned.push({ type, presentation })
        useMultiplayerStore.setState((state) => ({
          dice: new Map([...state.dice, [id, roomDie(id)]]),
        }))
        return id
      }),
      roll,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Percentile check' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    // Tens die first, then its ones half — twice, one pair per percentile die.
    expect(spawned.map((die) => die.type)).toEqual(['d10tens', 'd10', 'd10tens', 'd10'])

    // The pairing is stamped onto the DICE (presentation), never into local roll
    // state: that is what makes it survive table edits, reach remote players and
    // outlive a refresh. Each pair shares one id with opposite roles, and the two
    // pairs must not share an id.
    const [tensA, onesA, tensB, onesB] = spawned
    expect(tensA.presentation?.percentileRole).toBe('tens')
    expect(onesA.presentation?.percentileRole).toBe('ones')
    expect(tensA.presentation?.percentilePairId).toBe(onesA.presentation?.percentilePairId)
    expect(tensB.presentation?.percentileRole).toBe('tens')
    expect(onesB.presentation?.percentileRole).toBe('ones')
    expect(tensB.presentation?.percentilePairId).toBe(onesB.presentation?.percentilePairId)
    expect(tensA.presentation?.percentilePairId).not.toBe(tensB.presentation?.percentilePairId)

    const active = useDiceStore.getState().activeSavedRoll
    expect(active).not.toBeNull()
    expect('percentilePairs' in (active ?? {})).toBe(false)
    // The per-die bonus lands ONCE per pair, on the ones half (it applies to the
    // combined 1-100 value, not to each physical die).
    expect(Array.from(active?.perDieBonuses.entries() ?? [])).toEqual([
      ['d10-1', 3],
      ['d10-3', 3],
    ])
  })

  it('does not pair dice for an ordinary d10 entry', async () => {
    useSavedRollsStore.setState({
      savedRolls: [{
        id: 'roll-d10',
        name: 'Plain d10',
        flatBonus: 0,
        createdAt: 1,
        dice: [{
          id: 'entry-d10',
          type: 'd10',
          quantity: 1,
          perDieBonus: 0,
          sources: [{ kind: 'anonymous', quantity: 1 }],
        }],
      }],
      currentlyEditing: null,
    })

    const spawned: Array<{ type: string; presentation?: PercentilePresentationFields }> = []
    const { onClose } = renderPanel({
      clearAll: vi.fn(() => useMultiplayerStore.setState({ dice: new Map() })),
      ...recordSpawns((type, presentation) => {
        spawned.push({ type, presentation })
        useMultiplayerStore.setState((state) => ({
          dice: new Map([...state.dice, ['plain-d10', roomDie('plain-d10')]]),
        }))
        return 'plain-d10'
      }),
      roll: vi.fn(() => {
        useMultiplayerStore.setState((state) => ({
          rollStartedSequence: state.rollStartedSequence + 1,
          lastRollStartedDiceIds: ['plain-d10'],
        }))
      }),
    })

    fireEvent.click(screen.getByRole('button', { name: 'Roll Plain d10' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(spawned.map((die) => die.type)).toEqual(['d10'])
    // No percentile extras: an ordinary d10 is never half of a pair. (What it
    // looks like — owned die or basic — is the backend's call, not the
    // executor's; see `useMultiplayerDiceBackend.test.tsx`.)
    expect(spawned[0].presentation).toBeUndefined()
  })
  it('keeps prior signed context when a personal roll cannot fit beside foreign dice', async()=>{
    const dice=new Map<string,MultiplayerDie>(Array.from({length:29},(_,i)=>[`foreign-${i}`,roomDie(`foreign-${i}`,'player-2')] as const))
    dice.set('old-die',{...roomDie('old-die'),diceType:'d20',faceValue:10})
    useMultiplayerStore.setState({dice})
    const previous={name:'Previous result',flatBonus:3,perDieBonuses:new Map([['old-die',0]])}
    useDiceStore.setState({activeSavedRoll:previous,settledDice:new Map([['old-die',{diceId:'old-die',type:'d20',value:10,settledAt:1}]])})
    const clearAll=vi.fn();const roll=vi.fn();renderPanel({clearAll,roll})
    fireEvent.click(screen.getByRole('button',{name:'Roll Room fireball'}))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only 1')
    expect(clearAll).not.toHaveBeenCalled();expect(roll).not.toHaveBeenCalled();expect(useMultiplayerStore.getState().dice).toBe(dice)
    expect(useDiceStore.getState().activeSavedRoll).toBe(previous);expect(10+useDiceStore.getState().activeSavedRoll!.flatBonus).toBe(13)
  })

})
