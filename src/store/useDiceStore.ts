import { create } from 'zustand'
import type { SavedRoll } from '../types/savedRolls'
import { persist, createJSONStorage } from 'zustand/middleware'
import { createClientId } from '../lib/clientId'
import { formatSavedRoll } from '../lib/diceHelpers'
import type { DicePresentationMetadata } from '../lib/multiplayerMessages'
import { percentileSumCorrection } from '../lib/percentileRolls'
import {
  aggregateSavedRollPlan,
  canScoreWithout,
  facesFromSettled,
  getPlanDiceIds,
  type SavedRollPlan,
} from '../lib/savedRollPlan'

/**
 * Represents a single die that has settled with a face value
 */
export interface DieSettledState {
  diceId: string
  value: number
  type: string
  settledAt: number
  presentation?: DicePresentationMetadata
}

/**
 * Represents a snapshot of a completed roll cycle for history
 */
export interface RollSnapshot {
  /**
   * Stable unique id for this row, minted by whichever writer records it.
   *
   * The history list is keyed on this. `timestamp` cannot serve: two rolls that
   * land in the same millisecond — a remote player's `roll_complete` arriving
   * alongside ours, or any burst — collide into duplicate React keys.
   */
  id: string
  dice: DieSettledState[]
  /**
   * Roll total. Percentile pairs are already combined here (`00 + 0` = 100), so
   * this can differ from a plain sum of `dice[].value` — see
   * `percentileSumCorrection`.
   */
  sum: number
  calculation?: { name: string; formula: string }
  timestamp: number
  /** Multiplayer-only: who rolled. Null/undefined in local mode. */
  player?: {
    id: string
    displayName: string
    color: string
  }
}

/**
 * Tracks the active saved roll context for bonus display.
 * This is transient state (not persisted) — do not add to partialize.
 * perDieBonuses uses Map which does not serialize to JSON.
 */
export interface ActiveSavedRoll {
  /** The roll as played, independent of future edits to the saved copy. */
  recipe?: SavedRoll
  name: string
  flatBonus: number
  perDieBonuses: Map<string, number> // dice instance ID → per-die bonus
  /** Maps the recipe's terms to physical dice, including follow-up waves. */
  plan?: SavedRollPlan
  /** Physical members the current reroll wave is replacing, not manual edits. */
  replacingIds?: readonly string[]
}

/** Save the expression as thrown, never a pointer into an editable library. */
export function snapshotCalculation(active: ActiveSavedRoll | null, dice: DieSettledState[]): RollSnapshot['calculation'] {
  if (!active?.recipe || !active.plan) return
  const members = new Set(getPlanDiceIds(active.plan))
  if (dice.length !== members.size || dice.some(die => !members.has(die.diceId))) return
  return { name: active.name, formula: formatSavedRoll(active.recipe, false) }
}

/**
 * Score the settled dice of a saved roll, mechanics included.
 *
 * Dice outside the plan (another player's, or ones the user dropped on the
 * table by hand) keep contributing their raw face, which is what the HUD has
 * always shown; the plan only changes how the roll's own dice are counted.
 */
function totalWithPlan(
  plan: SavedRollPlan,
  settled: Map<string, DieSettledState>,
  scope: Iterable<string>,
): number {
  const aggregate = aggregateSavedRollPlan(plan, facesFromSettled(settled))
  let total = aggregate.total

  const unplanned: DieSettledState[] = []
  for (const id of scope) {
    if (aggregate.dice.has(id)) continue
    const die = settled.get(id)
    if (!die) continue
    total += die.value
    unplanned.push(die)
  }

  // The plan combines its OWN percentile pairs (`combinePercentile`), so the
  // correction applies only to dice it does not own — a d100 the player dropped
  // on the table by hand, say. Applying it to planned dice would double-count.
  return total + percentileSumCorrection(unplanned)
}

/**
 * Zustand store for per-die roll state tracking
 *
 * Each die independently reports when it starts moving (markDiceRolling)
 * and when it settles (recordDieSettled). The UI sums all settled dice.
 *
 * Roll cycles track the LOCAL player's roll only (issue #221). Remote dice are
 * still marked rolling — the HUD has to stop showing their stale faces while
 * they tumble — but they never join the cycle, whose whole job is to say what
 * OUR roll consists of. A rival rolling mid-wave used to reset the cycle and
 * carry off our wave's dice with it.
 * - A cycle starts when the local player's `roll_started` finds no roll of ours
 *   in flight
 * - Every die our own rolls put in the air during the cycle accumulates in
 *   currentRollCycleDice
 * - When the cycle's OWN dice have all settled (or left the table), it closes
 *   and currentRollCycleDice is cleared
 *
 * History has exactly ONE writer per roll (issue #211):
 * - ordinary rolls (solo and multiplayer, local and remote): the `roll_complete`
 *   handler in `useMultiplayerStore` calls `recordRoomCompletedRoll`
 * - saved rolls with follow-up waves, where `roll_complete` is suppressed:
 *   `finishSavedRollWaves` snapshots the cycle
 * - a roll no completion is coming for: the orphan path below, whose row the
 *   room's `roll_complete` supersedes in place if one turns up after all
 * Closing a cycle otherwise never records one.
 */
interface DiceStore {
  settledDice: Map<string, DieSettledState>
  rollingDice: Set<string>
  currentRollCycleDice: Set<string>
  rollHistory: RollSnapshot[]
  activeSavedRoll: ActiveSavedRoll | null
  /**
   * True while a saved roll still has follow-up waves (reroll replacements or
   * explosions) to spawn. The whole sequence is ONE roll cycle, so history must
   * not snapshot at the end of the first wave — see `savedRollExecution.ts`.
   */
  savedRollWavesPending: boolean
  /** Ephemeral observer ownership, never persisted; reset aborts all waits. */
  savedRollExecution: AbortController | null
  /** Re-observe the current physical plan after a HUD roll, if one exists. */
  restartSavedRollExecution: (() => boolean) | null
  cancelSavedRollExecution: () => void
  /**
   * The dice of the ONE explicit roll whose `roll_complete` row a wave sequence
   * stands in for — a ticket naming the roll, not a "suppress the next one" flag.
   *
   * Identity, not timing. `savedRollWavesPending` says only that waves are in
   * flight RIGHT NOW, and a saved roll that configures reroll/exploding but
   * triggers neither finishes its waves in the same task the base dice settle
   * in — before `roll_complete` has crossed the socket. Keying suppression off
   * the latch therefore let that message arrive to a cleared latch and write a
   * second row (issue #211 again). Matching on the roll's dice-id set drops
   * exactly the spoken-for roll, whenever it lands.
   *
   * Tracks the room's `pending_roll`, so it SHRINKS when one of its dice is
   * removed and goes null once none are left (`applyDiceRemoval`, issue #226).
   * The room completes a shrunk roll naming only the survivors; a claim left at
   * full width would no longer match that message and the roll would be written
   * twice.
   *
   * One-shot: consumed on match, and dropped when a fresh cycle opens so a
   * later roll of an unchanged table can never inherit it. Note "fresh cycle"
   * excludes the waves themselves — `markDiceRolling` only resets while no
   * wave sequence is pending, which is exactly what lets the claim survive the
   * follow-up spawns it was taken out for.
   */
  suppressedRollDiceIds: readonly string[] | null
  /**
   * Set when a removal has taken dice out of the roll this cycle belongs to,
   * carrying whoever owned that roll.
   *
   * A mark, not a snapshot. The removal is decided once per `dice_removed`
   * message, but the row is written later, by the ordinary drain, from whatever
   * has settled BY THEN. Recording at removal time instead would take the total
   * at the wrong moment: a die removed before any of the roll had landed found
   * nothing settled and recorded nothing at all, and dice still in the air when
   * the message arrived — the normal case, since a removal races the physics —
   * were dropped from a roll the old settle-drain would have counted.
   *
   * The row it writes is PROVISIONAL. A current room completes a shrunk roll
   * from its survivors (issue #226), and that message lands a frame after the
   * table goes still; `recordRoomCompletedRoll` then supersedes this row rather
   * than adding a second one. The row stands as written only where no
   * completion is coming: a room old enough to still cancel the roll outright.
   */
  orphanedCycle: { player?: RollSnapshot['player'] } | null
  /**
   * The provisional row the orphan path wrote for the cycle now in hand, still
   * open to being replaced by the room's own `roll_complete`. Null once
   * superseded, and dropped whenever a fresh cycle opens or history is cleared.
   *
   * Transient (not persisted) and scoped to one cycle ON PURPOSE. A row left
   * claimable across rolls would be cannibalised by a later roll of the SAME
   * table, whose `roll_complete` carries the very same dice ids: that roll's
   * row would overwrite the older one instead of joining it in history.
   */
  provisionalRollRowId: string | null
  /**
   * Inventory dice a roll being spawned has PINNED by id but has not put on the
   * table yet.
   *
   * A plain entry fills owned-first, and it picks from the same collection a
   * `specific` source elsewhere in the SAME roll is waiting to claim. Without a
   * reservation the plain source can take that die first, and the pinned source
   * then finds it "already on the table" and degrades to a basic — a wrong
   * result that also reports a die as missing when the player still owns it, and
   * one that depends on entry order and on `Math.random`.
   *
   * Held only for the base-wave spawn loop (see `savedRollExecution.ts`), which
   * is the only window in which the two can race.
   */
  reservedInventoryDieIds: Set<string>
  /**
   * Transient, non-blocking notice about the roll currently on the table —
   * "the table filled up, 2 explosions were skipped". Follow-up waves run after
   * the saved-rolls panel has closed, so this is their only way to speak.
   */
  rollNotice: string | null

  /**
   * Mark dice as in flight.
   *
   * `ownRoll` (default true) says whether these dice belong to a roll of OURS,
   * which is what may open or extend the roll cycle. A remote player's dice are
   * marked rolling — so the HUD drops their stale faces — and nothing more
   * (issue #221).
   */
  markDiceRolling: (diceIds: string[], options?: { ownRoll?: boolean }) => void
  recordDieSettled: (diceId: string, value: number, type: string, presentation?: DicePresentationMetadata) => void
  /** Record a finished roll. The row's `id` is minted here, not by the caller. */
  addRollToHistory: (snapshot: Omit<RollSnapshot, 'id'>) => void
  /**
   * Record a roll the ROOM completed, superseding the provisional row the
   * orphan path may already have written for the same dice. The room is
   * authoritative: its results are the survivors, so its row replaces the
   * client's guess in place rather than joining it.
   */
  recordRoomCompletedRoll: (snapshot: Omit<RollSnapshot, 'id'>) => void
  /** Drop a single die. Does NOT decide roll cancellation — see `applyDiceRemoval`. */
  removeDieState: (diceId: string) => void
  /**
   * Apply one whole `dice_removed` message, attributing any row it produces to
   * `player` (the roll's owner, who may be a remote player). Must be called with
   * the message's ENTIRE id set — see the implementation.
   */
  applyDiceRemoval: (
    removedIds: readonly string[],
    player?: RollSnapshot['player'],
  ) => void
  clearAllDieStates: () => void
  setActiveSavedRoll: (roll: ActiveSavedRoll) => void
  clearActiveSavedRoll: () => void
  /** `rollDiceIds` claims that roll's `roll_complete`. See `suppressedRollDiceIds`. */
  beginSavedRollWaves: (rollDiceIds?: readonly string[]) => void
  finishSavedRollWaves: (player?: RollSnapshot['player']) => void
  /** Consume the suppression ticket (the spoken-for `roll_complete` arrived). */
  clearSuppressedRollComplete: () => void
  reserveInventoryDice: (dieIds: readonly string[]) => void
  clearInventoryDiceReservations: () => void
  setRollNotice: (notice: string | null) => void
  clearHistory: () => void
  reset: () => void
}

/** Mint a history row id. See `RollSnapshot.id`. */
function newRollSnapshotId(): string {
  return createClientId('roll')
}

/**
 * Build the history snapshot for a finished roll cycle.
 * Returns null when the cycle produced nothing worth recording.
 *
 * Only `finishSavedRollWaves` uses this. An ordinary roll's row is written by
 * the `roll_complete` handler instead — see `recordDieSettled`.
 */
function buildCycleSnapshot(
  settled: Map<string, DieSettledState>,
  cycleIds: Set<string>,
  activeSavedRoll: ActiveSavedRoll | null,
): RollSnapshot | null {
  const cycleDice: DieSettledState[] = []
  for (const cycleId of cycleIds) {
    const die = settled.get(cycleId)
    if (die) cycleDice.push(die)
  }
  if (cycleDice.length === 0) return null

  const plan = activeSavedRoll?.plan
  const sum = plan
    ? totalWithPlan(plan, settled, cycleIds)
    // `00 + 0` reads 100, so a plain face sum needs the percentile correction.
    // The pairing is read off the dice's own presentation blocks, so it holds
    // regardless of what happened to the active saved roll (the room's own
    // total stays a plain sum by design — see src/lib/percentileRolls.ts).
    : cycleDice.reduce((acc, d) => acc + d.value, 0) + percentileSumCorrection(cycleDice)

  return {
    id: newRollSnapshotId(), dice: cycleDice, sum, timestamp: Date.now(),
    calculation: snapshotCalculation(activeSavedRoll, cycleDice),
  }
}

/**
 * Close the roll cycle if OUR roll has gone still, and record it if the roll
 * was orphaned. Returns null when the roll is still running.
 *
 * Stillness is asked of the cycle's own dice, not of the table: a rival's dice
 * are in `rollingDice` too (the HUD needs them there) but say nothing about
 * whether our roll is over, and holding the cycle open for them left it
 * standing to be orphaned by a later tidy-up (issue #221). In solo, where every
 * die is ours, this is the same question as "is the table still".
 *
 * Stillness is reached two ways — the last die SETTLES, or the last die in the
 * air is REMOVED — so the settle path and the removal path both ask this. A
 * removal that empties the cycle is precisely the shrunk-roll case, and no
 * further settle would ever arrive to close it.
 *
 * `orphan` is passed rather than read off `state` because the removal path
 * decides it in the same update that applies the removal.
 */
/**
 * Is any die of the roll cycle still in the air? Rolling dice that are not part
 * of the cycle are someone else's roll and are none of the cycle's business
 * (issue #221).
 */
function hasCycleDiceInFlight(cycleDice: Set<string>, rolling: Set<string>): boolean {
  for (const id of cycleDice) {
    if (rolling.has(id)) return true
  }
  return false
}

function closeCycleIfStill(
  state: DiceStore,
  orphan: DiceStore['orphanedCycle'],
  newSettled: Map<string, DieSettledState>,
  newRolling: Set<string>,
  newCycleDice: Set<string>,
): Partial<DiceStore> | null {
  if (newCycleDice.size === 0) return null
  if (hasCycleDiceInFlight(newCycleDice, newRolling)) return null
  // A saved roll's waves keep the cycle open across the gaps between them;
  // `finishSavedRollWaves` closes and records it.
  if (state.savedRollWavesPending) return null

  if (!orphan) return { currentRollCycleDice: new Set<string>() }

  // The roll lost dice, so the row is written here from everything that made it
  // to the table. It is provisional: a current room completes the shrunk roll
  // from its survivors a frame later, and `recordRoomCompletedRoll` replaces
  // this row with that authoritative one (issue #226). Only where no completion
  // follows — an older room that cancels the roll outright — does it stand.
  const snapshot = buildCycleSnapshot(newSettled, newCycleDice, state.activeSavedRoll)
  return {
    currentRollCycleDice: new Set<string>(),
    orphanedCycle: null,
    provisionalRollRowId: snapshot?.id ?? null,
    rollHistory: snapshot
      ? [...state.rollHistory, orphan.player ? { ...snapshot, player: orphan.player } : snapshot]
      : state.rollHistory,
  }
}

/**
 * Does the room's completion cover the provisional row — i.e. is it the same
 * roll, spoken for authoritatively?
 *
 * The provisional row holds the survivors that had settled when the table went
 * still; the room's results are the survivors it still tracked. Those coincide,
 * but the containment check is one-directional on purpose: the room's word may
 * legitimately include a die that had not reached us yet, while a row naming a
 * die the room did not report is a different roll and must be left alone.
 */
function completionCoversRow(row: RollSnapshot, completion: Omit<RollSnapshot, 'id'>): boolean {
  if (row.player && completion.player && row.player.id !== completion.player.id) return false
  const completed = new Set(completion.dice.map((die) => die.diceId))
  return row.dice.every((die) => completed.has(die.diceId))
}

/** Whether losing these dice leaves a roll that is still in progress, or can no longer be scored. */
function breaksLoadedRoll(state: DiceStore, ids: readonly string[]): boolean {
  const { activeSavedRoll: active, savedRollExecution, settledDice, rollingDice } = state
  if (!active?.plan) return false
  const members = new Set(getPlanDiceIds(active.plan))
  const lost = ids.filter(id => members.has(id) && !(savedRollExecution && active.replacingIds?.includes(id)))
  if (!lost.length) return false
  return savedRollExecution !== null
    || !canScoreWithout(active.plan, id => lost.includes(id) || !(settledDice.has(id) || rollingDice.has(id)))
}

export const useDiceStore = create<DiceStore>()(
  persist(
    (set, get) => ({
      settledDice: new Map(),
      rollingDice: new Set(),
      currentRollCycleDice: new Set(),
      rollHistory: [],
      activeSavedRoll: null,
      savedRollWavesPending: false,
      savedRollExecution: null,
      restartSavedRollExecution: null,
      suppressedRollDiceIds: null,
      orphanedCycle: null,
      provisionalRollRowId: null,
      reservedInventoryDieIds: new Set(),
      rollNotice: null,

      markDiceRolling: (diceIds: string[], options?: { ownRoll?: boolean }) => {
        set((state) => {
          const ownRoll = options?.ownRoll ?? true
          const newSettled = new Map(state.settledDice)
          const newRolling = new Set(state.rollingDice)

          // Someone else's dice: clear their stale faces and show them in
          // flight, but do not touch the cycle. It describes OUR roll, and a
          // rival rolling mid-sequence used to reset it — carrying off our
          // wave's dice, our suppression ticket and our orphan mark with it
          // (issue #221).
          if (!ownRoll) {
            for (const id of diceIds) {
              newSettled.delete(id)
              newRolling.add(id)
            }
            return { settledDice: newSettled, rollingDice: newRolling }
          }

          // "No roll of ours in flight" — asked of the cycle, not the table, so
          // a rival's dice in the air cannot make our next roll join the last
          // one instead of starting fresh.
          const wasIdle = !hasCycleDiceInFlight(state.currentRollCycleDice, state.rollingDice)
          // A brand-new cycle means a brand-new explicit roll, so any unclaimed
          // ticket is stale. Without this, re-rolling an unchanged table after a
          // saved roll whose waves never triggered would present the SAME dice
          // ids and be swallowed as the already-recorded roll.
          const startsFreshCycle = wasIdle && !state.savedRollWavesPending
          // A saved roll's follow-up waves join the cycle that is already in
          // flight instead of starting a new one: the first wave's dice have
          // all settled by then, so without this each explosion wave would
          // become its own history row with its own partial total.
          const newCycleDice = startsFreshCycle
            ? new Set<string>()
            : new Set(state.currentRollCycleDice)

          for (const id of diceIds) {
            newSettled.delete(id)
            newRolling.add(id)
            newCycleDice.add(id)
          }

          return {
            settledDice: newSettled,
            rollingDice: newRolling,
            currentRollCycleDice: newCycleDice,
            // A fresh cycle is a fresh roll: neither the previous roll's claim,
            // its orphan mark, nor its still-supersedable row may leak into it.
            ...(startsFreshCycle
              ? { suppressedRollDiceIds: null, orphanedCycle: null, provisionalRollRowId: null }
              : {}),
          }
        })
      },

      recordDieSettled: (diceId: string, value: number, type: string, presentation?: DicePresentationMetadata) => {
        set((state) => {
          const newSettled = new Map(state.settledDice)
          newSettled.set(diceId, {
            diceId,
            value,
            type,
            settledAt: Date.now(),
            presentation,
          })

          const newRolling = new Set(state.rollingDice)
          newRolling.delete(diceId)

          // Draining the cycle CLOSES it; it does not record it.
          //
          // Snapshotting here as well as in the `roll_complete` handler wrote
          // the same roll twice — one unattributed row from this drain beside
          // one attributed row from the handler ("Roll #1 / 85" next to
          // "You / 85"), issue #211. The handler's row is the better survivor:
          // it is attributed, it is the only row a remote player's roll ever
          // had, and it covers the identical dice set (`pending.dice_ids`).
          //
          // A cycle only opens on `roll_started`, which the room emits solely
          // from `roll_player_dice`, and that always registers a pending roll.
          // Every cycle therefore has exactly one of three ends — and each one
          // records the roll somewhere, which is what makes recording nothing
          // here safe:
          //
          //  1. `roll_complete` arrives → the handler writes the row.
          //  2. A saved roll with follow-up waves claimed it → the handler drops
          //     that one message by ticket (`suppressedRollDiceIds`) and
          //     `finishSavedRollWaves` writes the attributed row instead. The
          //     close below is gated on the same latch so the cycle stays open
          //     across the waves and that snapshot sees every die.
          //  3. Dice of the roll are REMOVED → the room shrinks the roll and
          //     completes it from the survivors (issue #226), so ending 1 still
          //     applies; the cycle is marked orphaned and this drain writes a
          //     PROVISIONAL row that the arriving `roll_complete` supersedes.
          //     That row is the whole answer only where no completion follows:
          //     a room old enough to cancel the roll outright. A removal that
          //     sweeps the roll away entirely ends both sides in silence.
          //
          // Clearing the cycle here is also what stops a later knock and
          // re-settle from resurrecting a finished roll (`dice_knocked` never
          // reopens a cycle, so the re-settle lands with an empty cycle set).
          const closed = closeCycleIfStill(
            state,
            state.orphanedCycle,
            newSettled,
            newRolling,
            state.currentRollCycleDice,
          )

          return {
            settledDice: newSettled,
            rollingDice: newRolling,
            ...(closed ?? {}),
          }
        })
      },

      addRollToHistory: (snapshot: Omit<RollSnapshot, 'id'>) => {
        set((state) => ({
          rollHistory: [...state.rollHistory, { ...snapshot, id: newRollSnapshotId() }],
        }))
      },

      /**
       * The room is authoritative about what a roll came to.
       *
       * When a removal shrank the roll, the orphan path has already written a
       * provisional row from the survivors that had landed, and the room's own
       * completion for those same survivors arrives a frame later. Appending it
       * would list the roll twice (issue #226 meeting #211's single-writer
       * rule), and dropping it would keep the client's guess over the room's
       * word — so it REPLACES the provisional row, in place. The row keeps its
       * id, which is its React identity and its position in history.
       *
       * Anything else appends: an ordinary roll has no provisional row, and a
       * completion for a different roll (a rival's, say) leaves ours claimable.
       */
      recordRoomCompletedRoll: (snapshot: Omit<RollSnapshot, 'id'>) => {
        set((state) => {
          const provisionalId = state.provisionalRollRowId
          if (provisionalId !== null) {
            const index = state.rollHistory.findIndex((row) => row.id === provisionalId)
            if (index !== -1 && completionCoversRow(state.rollHistory[index], snapshot)) {
              const rollHistory = [...state.rollHistory]
              rollHistory[index] = { ...snapshot, id: provisionalId }
              return { rollHistory, provisionalRollRowId: null }
            }
          }
          return {
            rollHistory: [...state.rollHistory, { ...snapshot, id: newRollSnapshotId() }],
          }
        })
      },

      removeDieState: (diceId: string) => {
        if (breaksLoadedRoll(get(), [diceId])) get().clearActiveSavedRoll()
        set((state) => {
          const newSettled = new Map(state.settledDice)
          newSettled.delete(diceId)

          const newRolling = new Set(state.rollingDice)
          newRolling.delete(diceId)

          const newCycleDice = new Set(state.currentRollCycleDice)
          newCycleDice.delete(diceId)

          return {
            settledDice: newSettled,
            rollingDice: newRolling,
            currentRollCycleDice: newCycleDice,
          }
        })
      },

      /**
       * Apply one whole `dice_removed` message.
       *
       * Removing a die the room is still tracking for an explicit roll shrinks
       * that roll server-side to its survivors (`remove_dice` in
       * `server/core/src/room.rs`), and the room completes it from them. This
       * marks the cycle and, if our roll is now over, writes a PROVISIONAL row
       * from what landed, which the arriving `roll_complete` then supersedes
       * (`recordRoomCompletedRoll`).
       *
       * The mark still earns its keep in the one place a completion never
       * comes: a room old enough to cancel `pending_roll` on removal, where
       * this row is the roll's only trace (issue #211's third ending).
       *
       * BOTH decisions — does this shrink the roll, and is the roll now over —
       * are taken ONCE for the whole id set, which is why the message cannot be
       * applied one die at a time. Per-id, the answer depended on the order the
       * ids happened to appear in: removing an already-settled die last emptied
       * the cycle a moment before the close was evaluated, and the row was
       * dropped; the reverse order recorded it.
       *
       * Two cases are deliberately NOT orphaned:
       * - no removed die is in the cycle → either no roll of ours is in flight
       *   or the cycle already closed and its row is written; tidying a settled
       *   table must not add a second one. A rival's dice are never in our
       *   cycle (issue #221), so their removals are this case: the room speaks
       *   for their roll, as it does for the rest of it;
       * - the removed dice belong to a roll a wave sequence has CLAIMED → that
       *   is the reroll wave discarding its own dice, and `finishSavedRollWaves`
       *   owns that row.
       *
       * And a removal that takes away the roll ENTIRELY records nothing: the
       * player swept the table (Clear All), so there is no roll left to report —
       * which is what the room does with it too, dropping the emptied roll
       * without announcing it. Only a roll with survivors is written.
       */
      applyDiceRemoval: (
        removedIds: readonly string[],
        player?: RollSnapshot['player'],
      ) => {
        if (breaksLoadedRoll(get(), removedIds)) get().clearActiveSavedRoll()
        set((state) => {
          const newSettled = new Map(state.settledDice)
          const newRolling = new Set(state.rollingDice)
          const newCycleDice = new Set(state.currentRollCycleDice)

          const cancelled = removedIds.filter((id) => state.currentRollCycleDice.has(id))
          for (const id of removedIds) {
            newSettled.delete(id)
            newRolling.delete(id)
            newCycleDice.delete(id)
          }

          const claim = state.suppressedRollDiceIds
          const claimOwnsThese = claim !== null && cancelled.some((id) => claim.includes(id))
          const orphan = state.orphanedCycle
            ?? (cancelled.length > 0 && !claimOwnsThese ? { player } : null)

          // The claim names the dice of the roll the room is still tracking, so
          // it has to shrink exactly as the room's `pending_roll` does when one
          // of them is removed (issue #226). Left at full width it would no
          // longer match: the room completes the shrunk roll naming only the
          // SURVIVORS, the handler's set comparison would miss, and the roll
          // would be written twice — once by `finishSavedRollWaves` and once by
          // the completion the claim was supposed to swallow. A reroll wave
          // discarding its own targets is precisely this case.
          //
          // Emptied, the claim becomes null: the room drops a roll it has no
          // dice left for and never announces it, so there is nothing to
          // suppress, and a stale claim would swallow some later roll instead.
          //
          // Deliberately NOT gated on the removed dice still being in the
          // cycle: after `finishSavedRollWaves` closes the cycle, the claim
          // outlives it while the completion is still in flight, and a removal
          // in that window has to keep the two in step just the same.
          let claimState: Pick<DiceStore, 'suppressedRollDiceIds'> | Record<string, never> = {}
          if (claim !== null) {
            const keptClaim = claim.filter((id) => !removedIds.includes(id))
            if (keptClaim.length !== claim.length) {
              claimState = { suppressedRollDiceIds: keptClaim.length > 0 ? keptClaim : null }
            }
          }

          const removed = {
            settledDice: newSettled,
            rollingDice: newRolling,
            currentRollCycleDice: newCycleDice,
            orphanedCycle: orphan,
            ...claimState,
          }

          // The roll is gone rather than finished — nothing to report, and no
          // mark left to fire on some later roll.
          if (orphan && newCycleDice.size === 0 && !state.savedRollWavesPending) {
            return { ...removed, orphanedCycle: null }
          }

          const closed = closeCycleIfStill(state, orphan, newSettled, newRolling, newCycleDice)
          return { ...removed, ...(closed ?? {}) }
        })
      },

      clearAllDieStates: () => {
        get().cancelSavedRollExecution()
        set({ settledDice: new Map(), rollingDice: new Set() })
      },

      setActiveSavedRoll: (roll: ActiveSavedRoll) => {
        set({ activeSavedRoll: roll })
      },

      // Manual edits must stop a live observer before it can republish a stale
      // plan. After completion keep the claim for a delayed roll_complete.
      clearActiveSavedRoll: () => {
        if (get().savedRollExecution) {
          get().cancelSavedRollExecution()
          return
        }
        set({ activeSavedRoll: null, restartSavedRollExecution: null, rollNotice: null })
      },

      // Invalidate the executor BEFORE resetting its bookkeeping. Aborting its
      // waits releases subscriptions/timers; its async continuations may never
      // publish a plan, spawn another wave, or finish a newer roll.
      cancelSavedRollExecution: () => {
        get().savedRollExecution?.abort()
        set({
          savedRollExecution: null,
          restartSavedRollExecution: null,
          savedRollWavesPending: false,
          suppressedRollDiceIds: null,
          activeSavedRoll: null,
          rollNotice: null,
          currentRollCycleDice: new Set<string>(),
          orphanedCycle: null,
          provisionalRollRowId: null,
        })
      },

      beginSavedRollWaves: (rollDiceIds?: readonly string[]) => {
        set({
          savedRollWavesPending: true,
          ...(rollDiceIds ? { suppressedRollDiceIds: [...rollDiceIds] } : {}),
        })
      },

      /**
       * End the wave sequence and close its history row.
       *
       * Called whether the waves finished, ran out of table, or failed — an
       * abandoned sequence must still record what landed and must never leave
       * `savedRollWavesPending` stuck true, which would suppress every later
       * roll's history entry.
       *
       * Two outcomes, and never zero rows between them:
       * - Anything from the cycle has settled → record it, partial or complete.
       *   A sequence that gives up while dice are still in the air (a wave
       *   failure, a wait that timed out) used to bail out here and record
       *   NOTHING while its `roll_complete` stayed spoken for — the roll simply
       *   vanished. `buildCycleSnapshot` already takes only the cycle dice that
       *   have settled, so the partial roll is recorded instead of lost.
       * - Nothing settled at all → hand the roll back to `roll_complete` by
       *   releasing the ticket, rather than swallowing a row nobody wrote.
       *
       * The latch is released either way: leaving it set is a session-wide
       * lockout of every later roll's history entry.
       */
      finishSavedRollWaves: (player?: RollSnapshot['player']) => {
        set((state) => {
          if (!state.savedRollWavesPending) return state

          const snapshot = state.currentRollCycleDice.size > 0
            ? buildCycleSnapshot(
              state.settledDice,
              state.currentRollCycleDice,
              state.activeSavedRoll,
            )
            : null

          if (!snapshot) {
            return { savedRollWavesPending: false, suppressedRollDiceIds: null }
          }

          return {
            savedRollWavesPending: false,
            currentRollCycleDice: new Set<string>(),
            // This closes the cycle, so any orphan mark on it is spent.
            orphanedCycle: null,
            // This row stands in for the `roll_complete` row the wave path
            // suppresses, so it carries the same attribution — otherwise a
            // multiplayer wave roll would land in history with no player. The
            // ticket stays until that message arrives and is dropped.
            rollHistory: [...state.rollHistory, player ? { ...snapshot, player } : snapshot],
          }
        })
      },

      clearSuppressedRollComplete: () => {
        set((state) => (
          state.suppressedRollDiceIds === null ? state : { suppressedRollDiceIds: null }
        ))
      },

      /**
       * Claim inventory dice for a roll that is about to spawn, so its own
       * owned-first picks cannot take a die one of its `specific` sources has
       * pinned. Replaces any previous claim: only one roll spawns at a time
       * (the caller holds a reentrancy latch for the whole sequence).
       */
      reserveInventoryDice: (dieIds: readonly string[]) => {
        set({ reservedInventoryDieIds: new Set(dieIds) })
      },

      clearInventoryDiceReservations: () => {
        set((state) => (
          state.reservedInventoryDieIds.size === 0
            ? state
            : { reservedInventoryDieIds: new Set<string>() }
        ))
      },

      setRollNotice: (notice: string | null) => {
        set({ rollNotice: notice })
      },

      clearHistory: () => {
        // The row the mark pointed at is gone; a later completion must append.
        set({ rollHistory: [], provisionalRollRowId: null })
      },

      reset: () => {
        get().cancelSavedRollExecution()
        set({
          settledDice: new Map(),
          rollingDice: new Set(),
          currentRollCycleDice: new Set(),
          rollHistory: [],
          activeSavedRoll: null,
          savedRollWavesPending: false,
          suppressedRollDiceIds: null,
          orphanedCycle: null,
          provisionalRollRowId: null,
          reservedInventoryDieIds: new Set(),
          rollNotice: null,
        })
      },
    }),
    {
      name: 'dicesuki-dice-rolls',
      storage: createJSONStorage(() => localStorage),
      version: 1,
      /**
       * v1 gave every history row a stable `id` (`RollSnapshot.id`). Rows saved
       * before that have none, and the list used to key on `timestamp`, so
       * backfill an id for any row lacking one rather than leaving the UI to
       * collide on ties.
       */
      migrate: (persistedState) => {
        // `persist` runs this on ANY version mismatch, a stored version above
        // this one included (a downgrade, after a rollback). So this backfills
        // per row and leaves an existing `id` alone rather than assuming the
        // input is v0 and reminting everything.
        const state = persistedState as { rollHistory?: RollSnapshot[] } | null | undefined
        if (!state) return { rollHistory: [] } as unknown as DiceStore
        return {
          ...state,
          rollHistory: (state.rollHistory ?? []).map((roll) => (
            roll.id ? roll : { ...roll, id: newRollSnapshotId() }
          )),
        } as unknown as DiceStore
      },
      partialize: (state) => ({
        rollHistory: state.rollHistory,
      }),
    }
  )
)
