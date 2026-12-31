import { createJSONStorage } from 'zustand/middleware'
import { isRecord } from '../lib/rollSources'
import { mergeSavedRollsState, type SavedRollsSyncState } from '../lib/savedRollsMerge'
import type { SavedRoll } from '../types/savedRolls'
import { useAuthStore } from './useAuthStore'

export type RollSnapshot = SavedRollsSyncState & { currentlyEditing: SavedRoll | null }
export const storageKey = 'dicesuki-saved-rolls'
export const version = 2

// dataSync keeps the last account's cache available to guests on sign-out.
// Remember which cache this tab hydrated or replaced, not just the live user.
function cacheOwner(): string | null | undefined {
  try {
    const raw = localStorage.getItem('dicesuki-sync-meta')
    if (raw === null) return null
    const meta: unknown = JSON.parse(raw)
    if (!isRecord(meta)) return undefined
    if (meta.owner == null) return null
    return typeof meta.owner === 'string' ? meta.owner : undefined
  } catch {
    // Missing metadata is a guest cache. Unreadable metadata is not.
    return undefined
  }
}

let observedOwner: ReturnType<typeof cacheOwner>
export const storage = createJSONStorage<Partial<RollSnapshot>>(() => ({
  getItem(key) {
    const raw = localStorage.getItem(key)
    if (raw !== null) {
      const envelope: unknown = JSON.parse(raw)
      // Don't let persist migrate a future format back to this version.
      if (!isRecord(envelope) || (envelope.version !== 1 && envelope.version !== version)) throw new Error()
    }
    observedOwner = cacheOwner()
    return raw
  },
  setItem(key, value) {
    // dataSync resets a foreign cache *before* writing its new owner to meta.
    const auth = useAuthStore.getState()
    const owner = auth.status === 'authenticated' ? auth.user?.id : cacheOwner()
    localStorage.setItem(key, value)
    observedOwner = owner
  },
  removeItem: key => localStorage.removeItem(key),
}))

export function storageError() {
  return new Error('Couldn’t save this roll. Check your device storage and try again.')
}

function parseSnapshot(raw: string | null): RollSnapshot {
  if (raw === null) return { savedRolls: [], deletedRolls: {}, currentlyEditing: null }
  const envelope: unknown = JSON.parse(raw)
  if (!isRecord(envelope) || envelope.version !== version || !isRecord(envelope.state)) throw storageError()
  const { savedRolls, deletedRolls, currentlyEditing } = envelope.state
  if (!Array.isArray(savedRolls) || savedRolls.some(roll => !isRecord(roll) || !roll.id ||
    typeof roll.id !== 'string' || typeof roll.name !== 'string' || !Array.isArray(roll.dice) ||
    !Number.isFinite(roll.createdAt) || (roll.updatedAt !== undefined && !Number.isFinite(roll.updatedAt))) ||
    !isRecord(deletedRolls) || !Object.values(deletedRolls).every(Number.isFinite) ||
    (currentlyEditing != null && !isRecord(currentlyEditing))) throw storageError()

  // Resolve deletes using the same ordering as sync. Never union a stale tab's
  // memory back in: absence can mean a reset or an already expired tombstone.
  const resolved = mergeSavedRollsState({ savedRolls: [], deletedRolls: {} }, {
    savedRolls, deletedRolls: deletedRolls as Record<string, number>,
  })
  return { ...resolved, currentlyEditing: (currentlyEditing ?? null) as SavedRoll | null }
}

export function readForCommit(local: RollSnapshot): RollSnapshot {
  const owner = cacheOwner()
  if (owner === undefined) throw storageError()
  let disk: RollSnapshot
  try {
    disk = parseSnapshot(localStorage.getItem(storageKey))
  } catch {
    throw storageError()
  }
  const auth = useAuthStore.getState()
  // First sign-in can claim an unchanged guest cache without a store write.
  const guestClaim = observedOwner === null && owner !== null &&
    JSON.stringify(local.savedRolls) === JSON.stringify(disk.savedRolls) &&
    JSON.stringify(local.deletedRolls) === JSON.stringify(disk.deletedRolls) &&
    JSON.stringify(local.currentlyEditing) === JSON.stringify(disk.currentlyEditing)
  const wrongAccount = auth.status === 'authenticated'
    ? owner !== auth.user?.id
    : owner !== observedOwner && !guestClaim
  if (wrongAccount) {
    throw new Error('Saved rolls account changed. Reload before saving.')
  }
  return disk
}

// A timestamp can tie across tabs. Compare the opened content too, except for
// usage metadata, which must never invalidate an edit.
export function sameSavedRevision(actual: SavedRoll | undefined, expected: SavedRoll | undefined) {
  return !!actual && !!expected && actual.id === expected.id && actual.createdAt === expected.createdAt &&
    actual.updatedAt === expected.updatedAt &&
    JSON.stringify({ ...actual, lastUsed: undefined }) === JSON.stringify({ ...expected, lastUsed: undefined })
}
