/**
 * Saved Roll Execution
 *
 * Runs a saved roll as *physical* dice through the existing room protocol.
 * There is no server-side notion of a saved roll: keep/drop, reroll and
 * exploding are all orchestrated here as successive spawn waves, and the room
 * only ever sees `remove_dice` / `spawn_dice` / `roll`.
 *
 * ## Waves
 *
 * 1. **Base** — clear our dice, spawn `rollCount` dice per entry, `roll`, wait
 *    for every one to settle. This is the only wave that sends `roll`:
 *    `roll_player_dice` applies an impulse to *all* of the player's dice
 *    (`server/core/src/room.rs`), so a second `roll` would re-roll the dice
 *    that already landed. A spawned die drops from `SPAWN_HEIGHT` and settles
 *    on its own, so for follow-up waves the spawn IS the roll.
 * 2. **Reroll** — dice matching the reroll condition are removed and replaced.
 *    Once only: the replacement's face is final.
 * 3. **Explosions** — every die showing the trigger face spawns one more die
 *    whose face adds to it, repeating while dice keep exploding, bounded by
 *    {@link MAX_EXPLOSION_WAVES} and by the room's dice capacity.
 *
 * The panel closes as soon as the base wave starts rolling, so failures split
 * in two: anything before that throws and renders as the panel's inline error;
 * anything after sets `useDiceStore.rollNotice`, which the result HUD shows.
 * The HUD may roll again at any time. Each attempt owns an abortable observer:
 * a new tap retires the old observer and resumes the current physical plan,
 * rather than letting stale async waves mutate the next attempt.
 */

import { nanoid } from 'nanoid'

import type { DiceBackendState } from '../contexts/DiceBackendContext'
import { ROLL_DICE_CAPACITY_MESSAGE, ROOM_DICE_CAPACITY } from '../config/roomCapacity'
import { useDiceStore } from '../store/useDiceStore'
import { useInventoryStore } from '../store/useInventoryStore'
import { useMultiplayerStore, type MultiplayerDie } from '../store/useMultiplayerStore'
import type { DiceShape } from './geometries'
import type { DicePresentationMetadata } from './multiplayerMessages'
import type { DiceEntry, SavedRoll } from '../types/savedRolls'
import {
  isPercentileEntry,
  percentileOnesPresentation,
  percentileTensPresentation,
  PERCENTILE_TENS_SHAPE,
} from './percentileRolls'
import {
  expandDiceEntrySpawns,
  getRollDiceCount,
  getSpecificDieIds,
  type RollSpawn,
} from './rollSources'
import { isBasicDiePresentation } from './basicDice'
import { formulaError } from './rollFormula'
import {
  type SavedRollScoring,
  MAX_EXPLOSION_WAVES,
  addGroup,
  addPercentileGroup,
  attachGroupMember,
  cloneSavedRollPlan,
  createSavedRollPlan,
  facesFromSettled,
  getExplosionDiceIds,
  getPlanDiceIds,
  getPlanPerDieBonuses,
  markGroupRerolled,
  replaceGroupMembers,
  selectExplosionTargets,
  selectRerollTargets,
  withFreshWaves,
  type SavedRollPlan,
} from './savedRollPlan'
import { rollOnTable, toTableDie } from './tableRoll'

/** Protocol acknowledgements (clear, spawn, roll start) are near-instant. */
const ROOM_ACK_TIMEOUT_MS = 5_000

type MultiplayerState = ReturnType<typeof useMultiplayerStore.getState>
type DiceState = ReturnType<typeof useDiceStore.getState>

type RollActions = Pick<
  DiceBackendState,
  'addDie' | 'addGenericDie' | 'removeDie' | 'clearAll' | 'roll'
>

export type SavedRollBackend = RollActions & {
  /** Use the same physical operations without treating recipe waves as user edits. */
  forSavedRoll?: RollActions
}

export interface SavedRollExecutionOptions {
  /** Source rules may opt into conventional standalone d10 reading. */
  scoring?: SavedRollScoring
  backend: SavedRollBackend
  ownerId: string
  /**
   * Fired once the base wave is rolling. The panel closes here so the player
   * watches the dice instead of the sheet; follow-up waves run behind it.
   */
  onBaseWaveStarted?: () => void
}

function sameIdSet(actual: string[], expected: string[]): boolean {
  return actual.length === expected.length && expected.every((id) => actual.includes(id))
}

/**
 * Resolve when `predicate` holds, reject on a room error or timeout.
 * Checks immediately so an already-satisfied condition costs no round trip.
 */
function waitForStore<S>(
  store: {
    getState: () => S
    subscribe: (listener: (state: S) => void) => () => void
  },
  description: string,
  predicate: (state: S) => boolean,
  timeoutMs: number | undefined,
  signal: AbortSignal,
): Promise<void> {
  // Any room error present during a wait aborts it. Scoping is done by the
  // CALLER clearing `roomActionError` before each wave (see `beginWave`), not
  // by filtering here: an action and the error it raises are synchronous, so a
  // wait must be able to see the error its own trigger just produced.
  const evaluate = (state: S) => {
    const roomError = useMultiplayerStore.getState().roomActionError
    if (roomError) throw new Error(roomError.message)
    return predicate(state)
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let unsubscribe = () => {}
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      unsubscribe()
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = () => finish(new Error('Saved roll superseded.'))
    const check = (state: S) => {
      try {
        if (evaluate(state)) finish()
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const timeout = timeoutMs === undefined ? undefined : setTimeout(
      () => finish(new Error(`Timed out waiting for the room to ${description}.`)),
      timeoutMs,
    )
    unsubscribe = store.subscribe(check)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    else check(store.getState())
  })
}

function waitForRoom(
  description: string,
  predicate: (state: MultiplayerState) => boolean,
  signal: AbortSignal,
  timeoutMs = ROOM_ACK_TIMEOUT_MS,
): Promise<void> {
  return waitForStore(useMultiplayerStore, description, predicate, timeoutMs, signal)
}

function waitForSpawns(ids: string[], ownerId: string, signal: AbortSignal): Promise<void> {
  return waitForRoom('spawn every saved-roll die', (state) => ids.every((id) => {
    const die = state.dice.get(id)
    return die !== undefined && die.ownerId === ownerId
  }), signal)
}

function waitForRemovals(ids: string[], signal: AbortSignal): Promise<void> {
  return waitForRoom('clear the rerolled dice', (state) => ids.every((id) => !state.dice.has(id)), signal)
}

/**
 * Wait for a wave's dice to come to rest.
 *
 * `dice_knocked` invalidates the recorded face. Every plan member must be
 * settled together; a remembered face from before resumed motion is not a
 * completed result.
 */
async function waitForSettle(ids: string[], signal: AbortSignal): Promise<void> {
  const settled = (state: DiceState) => ids.every((id) => (
    state.settledDice.has(id) || !useMultiplayerStore.getState().dice.has(id)
  ))
  do {
    await waitForStore(
      {
        getState: useDiceStore.getState,
        subscribe: (listener) => {
          const unsubscribeDice = useDiceStore.subscribe(listener)
          const unsubscribeRoom = useMultiplayerStore.subscribe(() => listener(useDiceStore.getState()))
          return () => { unsubscribeDice(); unsubscribeRoom() }
        },
      },
      'settle the dice',
      settled,
      // Continued motion is not a failure or a partially completed roll.
      undefined,
      signal,
    )
    signal.throwIfAborted()
    // A resolved wait is only an observation: a knock can invalidate it before
    // this continuation runs. Re-arm instead of scoring the stale observation.
  } while (!settled(useDiceStore.getState()))
}

/** Free room slots, counting every player's dice — the cap is room-wide. */
function availableRoomCapacityNow(): number {
  return Math.max(0, ROOM_DICE_CAPACITY - useMultiplayerStore.getState().dice.size)
}

/** Publish the plan so the HUD, history and `roll_complete` all score alike. */
function publishPlan(plan: SavedRollPlan, roll: SavedRoll, replacingIds?: readonly string[]): void {
  useDiceStore.getState().setActiveSavedRoll({
    name: roll.name,
    recipe: {
      ...roll,
      dice: roll.dice.map((entry, index) => plan.entries[index]?.d10ZeroIsTen
        ? { ...entry, d10ZeroIsTen: true } : entry),
    },
    flatBonus: roll.flatBonus,
    perDieBonuses: getPlanPerDieBonuses(plan),
    plan: cloneSavedRollPlan(plan),
    replacingIds,
  })
}

/**
 * Who to credit for the wave row, matching what `roll_complete` would have
 * attributed. Undefined when the room has no player record for us.
 */
function localRollingPlayer() {
  const { players, localPlayerId } = useMultiplayerStore.getState()
  if (!localPlayerId) return undefined
  const player = players.get(localPlayerId)
  if (!player) return undefined
  return { id: localPlayerId, displayName: player.displayName, color: player.color }
}

/**
 * Open a wave.
 *
 * Follow-up waves run long after the panel closed, so a stale `roomActionError`
 * — a rejected manual spawn from before the roll, say — would otherwise abort a
 * wave that is doing nothing wrong. Clearing here means every error a wave's
 * waits can see was raised by that wave.
 */
function beginWave(): void {
  useMultiplayerStore.getState().clearRoomActionError()
}

function currentFaces(): Map<string, number> {
  return facesFromSettled(useDiceStore.getState().settledDice)
}

/** Does this roll need anything beyond the base wave? */
function needsFollowUpWaves(roll: SavedRoll): boolean {
  return roll.dice.some((entry) => entry.reroll !== undefined || entry.exploding !== undefined)
}

/**
 * Guard the roll against the room's dice cap.
 *
 * `clearAll` only removes our own dice, so another player's stay put and eat
 * capacity. Failing here keeps the table intact instead of clearing it and
 * then taking a server-side `DICE_LIMIT` rejection mid-spawn. Explosions are
 * deliberately NOT pre-counted — their worst case is unbounded, so they are
 * budgeted per wave against whatever is actually free at the time.
 */
function assertCapacity(roll: SavedRoll, ownerId: string): void {
  const room = useMultiplayerStore.getState()
  const ownedCount = Array.from(room.dice.values())
    .filter((die: MultiplayerDie) => die.ownerId === ownerId).length
  const foreignDiceCount = room.dice.size - ownedCount
  const availableCapacity = Math.max(0, ROOM_DICE_CAPACITY - foreignDiceCount)
  const requestedDiceCount = getRollDiceCount(roll.dice)

  if (requestedDiceCount > availableCapacity) {
    throw new Error(
      foreignDiceCount > 0
        ? `Only ${availableCapacity} of the room's ${ROOM_DICE_CAPACITY} dice are free — "${roll.name}" needs ${requestedDiceCount}.`
        : `${ROLL_DICE_CAPACITY_MESSAGE}. "${roll.name}" needs ${requestedDiceCount} — edit it to continue.`,
    )
  }
}

/**
 * How a wave target picks the physical die it puts on the table.
 *
 * - `named` — the roll pinned a specific owned die by id.
 * - `owned-first` — a plain entry: use any owned die of the type that is not
 *   already in play, and fall back to a basic once they run out.
 * - `generic` — deliberately never an owned die: the percentile TENS half (no
 *   player owns one) and follow-up wave dice, which are extra dice the entry did
 *   not ask for and must not silently consume the player's collection.
 */
type SpawnKind = 'named' | 'owned-first' | 'generic'

/**
 * Spawn one die for a wave target.
 * Returns the client request id, or throws with the room's own message.
 *
 * Inventory scarcity NEVER throws: `addDie` substitutes a basic die so the rest
 * of the roll still lands (see {@link describeMissingNamedDice} and
 * {@link describeBasicFill}). Only a ROOM refusal — disconnected, at capacity —
 * fails here.
 */
function spawnDie(
  backend: SavedRollBackend,
  kind: SpawnKind,
  type: DiceShape,
  inventoryDieId?: string,
  presentation?: DicePresentationMetadata,
  label?: string,
  standardThemeId?: string,
): string {
  const id = kind === 'generic'
    ? backend.addGenericDie(type, presentation, standardThemeId)
    : backend.addDie(type, inventoryDieId, presentation)

  if (!id) {
    const actionError = useMultiplayerStore.getState().roomActionError
    throw new Error(actionError?.message ?? `Could not spawn ${label ?? type.toUpperCase()}.`)
  }
  return id
}

/**
 * How many of `spawnIds` came back from the room as basic dice.
 *
 * Read from the room's own echo rather than predicted before the spawn, so the
 * notice is ground truth instead of a second copy of `addDie`'s fallback rules,
 * which could drift from it.
 */
function countBasicSpawns(spawnIds: readonly string[]): number {
  const { dice } = useMultiplayerStore.getState()
  return spawnIds.filter((id) => isBasicDiePresentation(dice.get(id)?.presentation)).length
}

function describeMissingNamedDice(count: number): string {
  return count === 1
    ? 'One die in this roll is no longer in your collection, so a basic die was rolled instead.'
    : `${count} dice in this roll are no longer in your collection, so basic dice were rolled instead.`
}

function describeBasicFill(count: number): string {
  return count === 1
    ? 'You ran out of owned dice, so 1 basic die filled in.'
    : `You ran out of owned dice, so ${count} basic dice filled in.`
}

/**
 * Add a line to the roll notice without dropping what is already there.
 *
 * Waves report at different times — a base-wave substitution, a reroll
 * substitution, a skipped explosion — and each is still true when the next one
 * lands, so they accumulate into the HUD's one line instead of overwriting.
 */
function appendRollNotice(line: string): void {
  const existing = useDiceStore.getState().rollNotice
  useDiceStore.getState().setRollNotice(existing ? `${existing} ${line}` : line)
}

/** Where each of an entry's base-wave dice came from, for the roll notice. */
interface EntrySpawnLedger {
  /** Dice the roll pinned by inventory id. A basic here means the die is gone. */
  named: string[]
  /**
   * Dice from PLAIN sources, recorded only when the player owns at least one die
   * of that type. A basic here means their owned dice ran short mid-roll, which
   * is worth saying. Owning none of a type is not "running short" — it is the
   * default state, so those spawns are deliberately not tracked and a player with
   * an empty collection is never nagged.
   */
  ownedFirst: string[]
}

/**
 * Spawn one entry's physical dice and record them in the plan.
 *
 * `expandDiceEntrySpawns` is the SAME expansion `getRollDiceCount` counts, so
 * the capacity guard and this loop can never disagree about how many dice a
 * roll puts on the table. A d100 is not one die: it is a TENS die (00-90) plus
 * its ones d10, spawned as a pair sharing a `percentilePairId` in each die's
 * `presentation` block, and recorded as ONE plan group so the halves combine
 * into a single 1-100 result instead of summing.
 *
 * A PLAIN source spawns owned-first: `addDie(type)` picks any owned die of the
 * type that is not already in play and falls back to a basic once they run out
 * (PO decision (d), 2026-07-28). "Already in play" includes dice spawned earlier
 * in THIS roll — `spawnDice` marks an inventory die pending the moment it is
 * sent, so the same owned die can never fill two slots of one roll, nor be
 * claimed twice by two entries of the same type.
 */
function spawnEntry(
  backend: SavedRollBackend,
  plan: SavedRollPlan,
  entry: DiceEntry,
  ledger: EntrySpawnLedger,
): void {
  const label = isPercentileEntry(entry) ? 'D100' : entry.type.toUpperCase()
  const pairIds = new Map<number, string>()
  const pendingTens = new Map<number, string>()
  // Sampled once per entry, before any of its dice are sent: whether the player
  // owns this type at all does not change mid-entry, only how many are free does.
  const ownsAnyOfType = useInventoryStore.getState().getDiceByType(entry.type).length > 0

  const kindOf = (source: RollSpawn['source']): SpawnKind =>
    source.kind === 'specific' ? 'named' : entry.standardThemeId ? 'generic' : 'owned-first'

  /** File the spawned die under the source that asked for it. */
  const track = (id: string, source: RollSpawn['source']): string => {
    if (source.kind === 'specific') ledger.named.push(id)
    else if (!entry.standardThemeId && ownsAnyOfType) ledger.ownedFirst.push(id)
    return id
  }

  for (const spawn of expandDiceEntrySpawns(entry)) {
    const pair = spawn.percentile

    if (!pair) {
      addGroup(plan, entry.id, track(spawnDie(
        backend,
        kindOf(spawn.source),
        entry.type,
        spawn.source.kind === 'specific' ? spawn.source.dieId : undefined,
        undefined,
        label,
        entry.standardThemeId,
      ), spawn.source))
      continue
    }

    let pairId = pairIds.get(pair.pairIndex)
    if (!pairId) {
      pairId = `pct_${nanoid(10)}`
      pairIds.set(pair.pairIndex, pairId)
    }

    if (pair.role === 'tens') {
      // The tens half is always a plain engine die and carries no bonus — a
      // per-die bonus applies once, to the COMBINED value. No player can own a
      // `d10tens`, so it is spawned generic rather than owned-first.
      pendingTens.set(pair.pairIndex, spawnDie(
        backend,
        'generic',
        PERCENTILE_TENS_SHAPE,
        undefined,
        percentileTensPresentation(pairId),
        label,
      ))
      continue
    }

    const onesId = track(spawnDie(
      backend,
      kindOf(spawn.source),
      entry.type,
      spawn.source.kind === 'specific' ? spawn.source.dieId : undefined,
      percentileOnesPresentation(pairId),
      label,
      entry.standardThemeId,
    ), spawn.source)
    const tensId = pendingTens.get(pair.pairIndex)
    /* c8 ignore next -- expandDiceEntrySpawns always emits tens before ones */
    if (tensId === undefined) continue
    addPercentileGroup(plan, entry.id, tensId, onesId)
  }
}

/**
 * Replace every die that met its entry's reroll condition.
 *
 * Removal is awaited before respawning: an owned die counts as "already on the
 * table" until the room confirms it is gone, and `addDie` refuses to spawn a
 * duplicate of it.
 */
async function runRerollWave(
  plan: SavedRollPlan,
  roll: SavedRoll,
  { backend, ownerId }: SavedRollExecutionOptions,
  signal: AbortSignal,
): Promise<boolean> {
  const targets = selectRerollTargets(plan, currentFaces())
  if (targets.length === 0) return false

  beginWave()

  const doomedIds = targets.flatMap((target) => target.memberIds)
  // Owned dice are re-spawned as themselves so a reroll keeps the die's look.
  const inventoryDieIds = targets.map((target) => (
    target.memberIds
      .map((id) => useMultiplayerStore.getState().dice.get(id)?.presentation?.inventoryDieId)
      .find((id): id is string => id !== undefined)
  ))

  // Register the exact targets before sending: local rooms may echo inline.
  publishPlan(plan, roll, doomedIds)
  for (const id of doomedIds) backend.removeDie(id)
  await waitForRemovals(doomedIds, signal)
  signal.throwIfAborted()

  const spawnedIds: string[] = []
  // Dice that were owned before the reroll but came back basic — the die left
  // the collection mid-roll (sold in another tab, a revoked server copy). Same
  // failure the base wave reports, so it gets the same sentence.
  const rerolledNamedIds: string[] = []
  try {
    targets.forEach((target, index) => {
      // A rerolled OWNED die comes back as itself; a rerolled plain die stays
      // plain rather than newly claiming an owned die the roll never asked for.
      const inventoryDieId = inventoryDieIds[index]
      const id = spawnDie(
        backend,
        inventoryDieId ? 'named' : 'generic',
        target.type,
        inventoryDieId,
        undefined,
        undefined,
        roll.dice.find(entry => entry.id === target.entryId)?.standardThemeId,
      )
      if (inventoryDieId) rerolledNamedIds.push(id)
      replaceGroupMembers(plan, target.entryId, target.groupIndex, id)
      spawnedIds.push(id)
    })
  } catch (error) {
    // The dice for the unspawned targets are already gone from the table.
    // Retire their groups so the plan stops referencing dice that will never
    // settle — otherwise the HUD and the history row disagree about which
    // dice this roll owns.
    for (const target of targets) {
      const group = plan.entries
        .find((entry) => entry.entryId === target.entryId)?.groups[target.groupIndex]
      if (group && !group.rerolled) markGroupRerolled(plan, target.entryId, target.groupIndex)
    }
    publishPlan(plan, roll)
    throw error
  }

  // Publish replacement IDs before the room can settle the new dice.
  publishPlan(plan, roll)
  await waitForSpawns(spawnedIds, ownerId, signal)
  signal.throwIfAborted()

  // The room has echoed the replacements, so a substitution is now visible.
  const substituted = countBasicSpawns(rerolledNamedIds)
  if (substituted > 0) appendRollNotice(describeMissingNamedDice(substituted))

  useDiceStore.getState().markDiceRolling(spawnedIds)
  await waitForSettle(getPlanDiceIds(plan), signal)
  signal.throwIfAborted()
  return true
}

/**
 * Run explosion waves until nothing explodes, the depth cap is reached, or the
 * table runs out of room.
 *
 * Returns how many explosions had to be skipped for want of capacity so the
 * caller can say so — silently dropping them would make the total look wrong.
 */
async function runExplosionWaves(
  plan: SavedRollPlan,
  roll: SavedRoll,
  { backend, ownerId }: SavedRollExecutionOptions,
  signal: AbortSignal,
): Promise<number> {
  let skipped = 0

  for (let wave = 0; wave < MAX_EXPLOSION_WAVES; wave++) {
    const targets = selectExplosionTargets(plan, currentFaces())
    if (targets.length === 0) break

    beginWave()

    const budget = availableRoomCapacityNow()
    const affordable = targets.slice(0, budget)
    skipped += targets.length - affordable.length

    if (affordable.length === 0) break

    const spawnedIds: string[] = []
    for (const target of affordable) {
      // An explosion is always a fresh basic die. It is a bonus die the entry
      // never asked for, so it must not silently consume an owned die the
      // player was saving — and the die that triggered it is still on the table
      // and cannot be spawned twice anyway.
      const id = spawnDie(backend, 'generic', target.type)
      attachGroupMember(plan, target.entryId, target.groupIndex, id)
      spawnedIds.push(id)
    }

    // Publish offspring before observing their settles.
    publishPlan(plan, roll)
    await waitForSpawns(spawnedIds, ownerId, signal)
    signal.throwIfAborted()
    useDiceStore.getState().markDiceRolling(spawnedIds)
    await waitForSettle(getPlanDiceIds(plan), signal)
    signal.throwIfAborted()

    if (affordable.length < targets.length) break
  }

  return skipped
}

function describeSkippedExplosions(skipped: number): string {
  return skipped === 1
    ? 'The table was full, so 1 explosion was skipped.'
    : `The table was full, so ${skipped} explosions were skipped.`
}

/**
 * Execute a saved roll on the table.
 *
 * Rejects only for failures that happen before the base wave starts rolling —
 * the caller renders those inline. Once `onBaseWaveStarted` has fired the
 * promise always resolves, and any later trouble is reported through
 * `useDiceStore.rollNotice`.
 */
export async function executePhysicalSavedRoll(
  roll: SavedRoll,
  options: SavedRollExecutionOptions,
): Promise<void> {
  const error = formulaError(roll)
  if (error) throw new Error(error)
  assertCapacity(roll, options.ownerId)
  useDiceStore.getState().cancelSavedRollExecution()
  const controller = new AbortController()
  useDiceStore.setState({ savedRollExecution: controller })
  try {
    const backend = options.backend.forSavedRoll ?? options.backend
    await executeSavedRoll(roll, { ...options, backend }, controller.signal)
  } catch (error) {
    if (controller.signal.aborted) return
    // A slow room may still throw these dice after we stop waiting. A plain roll
    // is already published and scores itself. One the room refused, or one with
    // follow-up waves, never finishes.
    const { savedRollExecution, activeSavedRoll } = useDiceStore.getState()
    const refused = useMultiplayerStore.getState().roomActionError !== null
    if (savedRollExecution === controller && (refused || !activeSavedRoll || needsFollowUpWaves(roll))) {
      useDiceStore.getState().cancelSavedRollExecution()
    }
    throw error
  } finally {
    if (useDiceStore.getState().savedRollExecution === controller) {
      useDiceStore.setState({ savedRollExecution: null })
    }
  }
}

/**
 * Take the dice that explosions added off the table, leaving the ones the roll
 * asked for where they lie. The next throw can reroll and explode them afresh.
 */
export function removeExplosionDice(): void {
  const { activeSavedRoll: active, savedRollExecution } = useDiceStore.getState()
  if (!active?.plan || savedRollExecution) return
  const { dice, removeDice, clearRoomActionError } = useMultiplayerStore.getState()
  // Go by what is on the table: a die thrown out by hand takes its place in the
  // recipe with it, and if it was the first of a chain the next one stands in.
  const planned = new Set(getPlanDiceIds(active.plan))
  const table = Array.from(dice.values()).filter((die) => planned.has(die.id)).map(toTableDie)
  const left = active.recipe && rollOnTable(active.recipe, active.plan, table)
  if (!left) return
  const extra = getExplosionDiceIds(left.plan)
  if (!extra.length) return
  // Keep the extras in the plan until the room confirms, or they would count as added by hand for a moment.
  clearRoomActionError()
  publishPlan(withFreshWaves(left.plan), left.recipe, extra)
  useDiceStore.setState({ rollNotice: null })
  removeDice(extra)
  if (useMultiplayerStore.getState().roomActionError) {
    // The extras are still there, so they still belong to the throw that made them.
    useDiceStore.setState({ activeSavedRoll: active, rollNotice: 'Couldn’t reset the dice. Try again.' })
  }
}

// The room already launched the dice. Never block scoring on a panel or storage observer.
async function notifyLaunch(onStart: () => void): Promise<void> {
  try {
    await onStart()
  } catch (error) {
    console.warn('Saved roll started, but its start callback failed.', error)
  }
}

async function executeSavedRoll(
  roll: SavedRoll,
  options: SavedRollExecutionOptions,
  signal: AbortSignal,
): Promise<void> {
  const { backend, ownerId, onBaseWaveStarted } = options
  const diceStore = useDiceStore.getState()

  const room = useMultiplayerStore.getState()
  const existingOwnedIds = Array.from(room.dice.values())
    .filter((die: MultiplayerDie) => die.ownerId === ownerId)
    .map((die) => die.id)

  room.clearRoomActionError()
  diceStore.applyDiceRemoval(existingOwnedIds)
  backend.clearAll()
  await waitForRoom('clear the current table', (state) => (
    existingOwnedIds.every((id) => !state.dice.has(id))
  ), signal)
  signal.throwIfAborted()

  // ── Base wave ───────────────────────────────────────────────────────────
  const plan = createSavedRollPlan(roll, options.scoring)
  const ledger: EntrySpawnLedger = { named: [], ownedFirst: [] }

  // Claim every die this roll pins BEFORE any of it spawns. Plain entries fill
  // owned-first from the same collection, so without this an entry listed before
  // a pinned one could take that exact die — an outcome that varied with entry
  // order and with `Math.random`, and that reported a still-owned die as gone.
  // Released as soon as the base wave is issued: later waves never pick
  // owned-first (rerolls respawn a named die, explosions are always basic).
  diceStore.reserveInventoryDice(roll.dice.flatMap(getSpecificDieIds))
  try {
    for (const entry of roll.dice) {
      spawnEntry(backend, plan, entry, ledger)
    }
  } finally {
    useDiceStore.getState().clearInventoryDiceReservations()
  }

  // The plan is the single record of which dice this roll owns; deriving the
  // wait set from it keeps a second parallel list from drifting out of sync.
  const baseIds = getPlanDiceIds(plan)

  if (baseIds.length === 0) {
    throw new Error('This saved roll has no dice to roll.')
  }

  await waitForSpawns(baseIds, ownerId, signal)
  signal.throwIfAborted()

  // Only now, with the room's echo in the store, is it known which dice actually
  // landed as basics. Published as a notice rather than an error: the roll is
  // complete and correct, some dice just look plain.
  const rollNotices = [
    countBasicSpawns(ledger.named),
    countBasicSpawns(ledger.ownedFirst),
  ] as const
  const spawnNotice = [
    rollNotices[0] > 0 ? describeMissingNamedDice(rollNotices[0]) : null,
    rollNotices[1] > 0 ? describeBasicFill(rollNotices[1]) : null,
  ].filter((line): line is string => line !== null).join(' ')

  const hasWaves = needsFollowUpWaves(roll)
  // Claim the roll cycle before `roll_started` lands, so the settle handler
  // already knows this is a multi-wave roll and holds the history row open.
  // Claiming the base wave's dice — not just raising the latch — is what lets
  // the `roll_complete` handler drop exactly this roll's message however late it
  // arrives, including when no reroll or explosion actually triggers and the
  // sequence is over before the room has spoken.
  if (hasWaves) useDiceStore.getState().beginSavedRollWaves(baseIds)

  try {
    publishPlan(plan, roll)
    useDiceStore.setState({
      restartSavedRollExecution: () => {
        const active = useDiceStore.getState().activeSavedRoll
        if (!active?.plan) return false
        const resumedPlan = cloneSavedRollPlan(active.plan)
        const recipe = active.recipe ?? roll
        useDiceStore.getState().savedRollExecution?.abort()
        const controller = new AbortController()
        const sequence = useMultiplayerStore.getState().rollStartedSequence
        // Dice already on their way off the table are not part of the next throw.
        const ids = Array.from(useMultiplayerStore.getState().dice.values())
          .filter((die) => die.ownerId === ownerId && !active.replacingIds?.includes(die.id)).map((die) => die.id)
        useDiceStore.setState({ savedRollExecution: controller, rollNotice: null })
        // Preserve the previous completion claim until the ordered room ack:
        // its late roll_complete may still arrive before the new roll starts.
        useDiceStore.getState().beginSavedRollWaves()
        // Clear old faces immediately: a click can arrive between settle and
        // the executor's next microtask, before the room echoes roll_started.
        useDiceStore.getState().markDiceRolling(ids)
        void (async () => {
          try {
            await waitForRoom('restart the saved roll', (state) => (
              state.rollStartedSequence > sequence
              && state.pendingLocalRolls.length === 0
              && state.lastRollStartedDiceIds.every((id) => state.dice.get(id)?.ownerId === ownerId)
            ), controller.signal)
            controller.signal.throwIfAborted()
            // roll_started claims its actual dice synchronously in the room
            // handler. Do not reread the global last-ack slot here: another
            // player's ack may have arrived before this continuation runs.
            // A reroll may interrupt a removal acknowledgement. Only dice
            // still on the table belong to this attempt; never respawn a
            // removed member on behalf of the superseded executor. Dice added
            // by hand were thrown too, so from here they are terms of the roll.
            const table = Array.from(useMultiplayerStore.getState().dice.values())
            const thrown = rollOnTable(recipe, resumedPlan, table.filter((die) => die.ownerId === ownerId).map(toTableDie))
            if (!thrown) {
              useDiceStore.getState().cancelSavedRollExecution()
              return
            }
            publishPlan(thrown.plan, thrown.recipe)
            await observeSavedRoll(thrown.plan, thrown.recipe, options, controller.signal)
          } catch (error) {
            if (!controller.signal.aborted) {
              // If the room answers after this, nobody is left to reroll or explode
              // its dice, so they must not score as the finished roll.
              if (needsFollowUpWaves(recipe)) useDiceStore.getState().cancelSavedRollExecution()
              useDiceStore.getState().setRollNotice(
                error instanceof Error ? error.message : 'Could not restart the saved roll.',
              )
              // No acknowledgement means no final result, even if an older
              // request settled while we waited. Release without snapshotting.
              useDiceStore.setState({
                savedRollWavesPending: false,
                currentRollCycleDice: new Set<string>(),
                suppressedRollDiceIds: null,
                orphanedCycle: null,
                provisionalRollRowId: null,
              })
            }
          } finally {
            if (useDiceStore.getState().savedRollExecution === controller) {
              useDiceStore.setState({ savedRollExecution: null })
            }
          }
        })()
        return true
      },
    })

    const rollSequence = useMultiplayerStore.getState().rollStartedSequence
    // The one place a roll is named (#244). Only the BASE wave sends `roll` at
    // all, so this is also the only place it can be named — follow-up waves are
    // spawns, and a plain HUD roll passes nothing. Display metadata only: the
    // room sanitizes and caps it, and it changes nothing about the roll.
    backend.roll(roll.name)
    await waitForRoom('start the saved roll', (state) => (
      state.rollStartedSequence > rollSequence
      && state.pendingLocalRolls.length === 0
      && sameIdSet(state.lastRollStartedDiceIds, baseIds)
    ), signal)
    signal.throwIfAborted()
  } catch (error) {
    // The base roll never started, so the wave sequence opened above will never
    // run and nothing else would ever close it. Leaving the flag set is a
    // session-wide lockout: every saved roll and the HUD's Roll button stay
    // disabled, `recordDieSettled` never closes a cycle, and `roll_complete`
    // stays suppressed until the page is reloaded. Reachable from an ack
    // timeout, a socket drop, a room rejection, or a spawn-id mismatch.
    signal.throwIfAborted()
    useDiceStore.getState().finishSavedRollWaves()
    throw error
  }

  if (onBaseWaveStarted) void notifyLaunch(onBaseWaveStarted)
  signal.throwIfAborted()

  if (spawnNotice.length > 0) {
    useDiceStore.getState().setRollNotice(spawnNotice)
  }

  if (!hasWaves) return

  await observeSavedRoll(plan, roll, options, signal)
}

async function observeSavedRoll(
  plan: SavedRollPlan,
  roll: SavedRoll,
  options: SavedRollExecutionOptions,
  signal: AbortSignal,
): Promise<void> {
  // Past this point the panel is gone, so nothing here may throw at the caller.
  try {
    await waitForSettle(getPlanDiceIds(plan), signal)
    signal.throwIfAborted()
    await runRerollWave(plan, roll, options, signal)
    signal.throwIfAborted()
    const skipped = await runExplosionWaves(plan, roll, options, signal)
    signal.throwIfAborted()
    if (skipped > 0) appendRollNotice(describeSkippedExplosions(skipped))
  } catch (error) {
    signal.throwIfAborted()
    useDiceStore.getState().setRollNotice(
      error instanceof Error
        ? `Follow-up dice stopped early: ${error.message}`
        : 'Follow-up dice stopped early.',
    )
  } finally {
    // Always closes the history row and releases the wave latch, so a failed
    // sequence cannot suppress the next roll's history entry. The attribution
    // mirrors the `roll_complete` row this path suppresses.
    if (!signal.aborted) useDiceStore.getState().finishSavedRollWaves(localRollingPlayer())
  }
}
