import { useState } from 'react'
import { usePlayerIdentityStore, DEFAULT_PLAYER_COLOR, type PlayerIdentityState } from '../../store/usePlayerIdentityStore'

export type Identity = Pick<PlayerIdentityState, 'displayName' | 'color'>
type Admission = { roomId: string; identity: Identity; key: string; source: 'join' | 'create' }

// History only carries a lookup key. A reload, copied link or Forward after
// leaving cannot replay a sheet confirmation. Durable resume is separate.
let pending: Admission | null = null
export function confirmEntry(roomId: string, identity: Identity, source: Admission['source']) {
  const key = crypto.getRandomValues(new Uint32Array(4)).join('-')
  pending = { roomId, identity, key, source }
  return { entryKey: key }
}

export function readEntry(roomId: string, state: unknown) {
  if (!pending || pending.roomId !== roomId || !state || typeof state !== 'object'
    || !('entryKey' in state) || state.entryKey !== pending.key) return null
  return pending
}

export function clearEntry(entry: Admission) {
  if (pending === entry) pending = null
}

export function useEntryIdentity(initial?: Partial<Identity>) {
  const rememberedName = usePlayerIdentityStore(s => s.displayName)
  const rememberedColor = usePlayerIdentityStore(s => s.color)
  const [draft, setDraft] = useState<Partial<Identity>>(initial ?? {})
  const displayName = draft.displayName ?? rememberedName.slice(0, 20)
  const candidate = draft.color ?? rememberedColor
  const color = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(candidate) ? candidate : DEFAULT_PLAYER_COLOR
  return {
    identity: { displayName: displayName.trim(), color },
    fields: { displayName, color, update: (change: Partial<Identity>) => setDraft({ ...draft, ...change }) },
  }
}
