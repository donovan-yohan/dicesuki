import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, Pipette } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useFormViewport } from '../../hooks/useFormViewport'
import { PublicRoomList } from './PublicRoomList'
import { useOnlineStatus } from '../../hooks/useOnlineStatus'
import { usePlayerIdentityStore, DEFAULT_PLAYER_COLOR } from '../../store/usePlayerIdentityStore'
import { confirmEntry, useEntryIdentity, type Identity } from './roomAdmission'
import { getRoomServerConfig } from '../../lib/multiplayerServer'
import { parseRoomCode } from '../../lib/roomLinks'
import { preflightRoom } from '../../lib/roomPreflight'
import { COLDSTART_WAKING_BODY, COLDSTART_WAKING_TITLE, formatColdStartElapsed } from '../../lib/coldStartWait'

type JoinProps = {
  roomId?: string
  /** Supplied when another form shares the same name and color. */
  entry?: ReturnType<typeof useEntryIdentity>
  initial?: Partial<Identity>
  resume?: boolean
  onJoin?: (identity: Identity) => void
  notice?: ReactNode
  picker?: { browsing: boolean; open: () => void; back: () => void }
}

export function RoomPage({ children, title }: { children: ReactNode; title: string }) {
  const navigate = useNavigate()
  const { view, scrollRef } = useFormViewport<HTMLElement>(true)
  return (
    <main ref={scrollRef} data-short-view={view && view.height < 480 ? true : undefined}
      className="ds-page fixed inset-x-0 bottom-0 flex h-dvh overflow-y-auto bg-theme-bg px-4 text-theme-text"
      style={view ? { height: view.height, bottom: view.bottom } : undefined}>
      <div className="m-auto w-full max-w-md pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
        <img src="/brand/dicesuki-wordmark.svg" alt="Dicesuki" className="mx-auto mb-5 w-40 max-w-full" />
        <section className="ds-panel space-y-4 p-5">
          <header className="flex flex-wrap items-center justify-between gap-1">
            <h1 className="ds-title">{title}</h1>
            <button type="button" className="ds-button ds-quiet" onClick={() => navigate('/')}>
              <ArrowLeft aria-hidden size={18} /> Back to solo
            </button>
          </header>
          {children}
        </section>
      </div>
    </main>
  )
}

const palette = [
  { name: 'Purple', value: DEFAULT_PLAYER_COLOR },
  { name: 'Coral', value: '#FA8898' },
  { name: 'Mint', value: '#6CCFB3' },
  { name: 'Gold', value: '#F9CC63' },
]

export function IdentityFields({ displayName, color, update, focusName }: ReturnType<typeof useEntryIdentity>['fields'] & { focusName?: boolean }) {
  const custom = !palette.some(item => item.value.toLowerCase() === color.toLowerCase())
  return (
    <>
      <label className="block">
        <span className="ds-label">Display name</span>
        <input className="ds-field" placeholder="Display name" name="displayName" autoFocus={focusName} enterKeyHint="go" autoComplete="nickname" maxLength={20}
          value={displayName} onChange={e => update({ displayName: e.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-x-1">
        <span className="font-bold">Player color</span>
        <div className="flex flex-1 basis-[220px] justify-between" role="group" aria-label="Player color">
          {palette.map(({ name, value }) => {
            const selected = value.toLowerCase() === color.toLowerCase()
            return (
              <button key={name} type="button" className="grid size-11 shrink-0 place-items-center rounded-full"
                aria-label={name} aria-pressed={selected}
                onClick={() => update({ color: value })}>
                <span className="grid size-6 place-items-center rounded-full border-2 border-theme-text" style={{ backgroundColor: value }}>
                  {selected && <Check size={17} strokeWidth={3} className="text-black drop-shadow-[0_0_1px_white]" aria-hidden />}
                </span>
              </button>
            )
          })}
          <label className="relative grid size-11 shrink-0 place-items-center rounded-full focus-within:ring-2">
            {custom ? (
              <span className="grid size-6 place-items-center rounded-full border-2 border-theme-text" style={{ backgroundColor: color }}>
                <Check size={17} strokeWidth={3} className="text-black drop-shadow-[0_0_1px_white]" aria-hidden />
              </span>
            ) : <Pipette size={18} aria-hidden />}
            <input aria-label="Custom player color" type="color" className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={color.length === 4 ? color.replace(/[a-f0-9]/gi, '$&$&') : color} onChange={e => update({ color: e.target.value })} />
          </label>
        </div>
      </div>
    </>
  )
}

export function JoinRoomForm({ roomId, entry, initial, resume, onJoin, notice, picker }: JoinProps) {
  const navigate = useNavigate()
  const online = useOnlineStatus()
  const own = useEntryIdentity(initial)
  const { identity, fields } = entry ?? own
  const [code, setCode] = useState(roomId ?? '')
  const [changingRoom, setChangingRoom] = useState(false)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(Boolean(resume))
  const [elapsed, setElapsed] = useState<number | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const request = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const hint = useId()
  const valid = parseRoomCode(code)
  const invalid = !valid && (submitted || code === roomId)
  const currentNotice = code === roomId ? notice : null

  async function join(resuming = false) {
    if (request.current) return
    if (!valid) {
      setSubmitted(true)
      input.current?.focus()
      return
    }
    if (!identity.displayName) {
      setChecking(false)
      return
    }
    const controller = new AbortController()
    request.current = controller
    setError('')
    setChecking(true)
    setElapsed(null)
    if (!resuming) usePlayerIdentityStore.getState().setIdentity(identity)
    const result = await preflightRoom(getRoomServerConfig().httpUrl, valid, {
      signal: controller.signal,
      onProgress: ({ phase, elapsedMs }) => {
        if (!controller.signal.aborted && phase === 'waking') setElapsed(elapsedMs)
      },
    })
    if (controller.signal.aborted) return
    if (result === 'ok') {
      if (valid === roomId && onJoin) onJoin(identity)
      else navigate(`/room/${valid}`, { state: confirmEntry(valid, identity, 'join'), replace: Boolean(roomId) })
      return
    }
    request.current = null
    setChecking(false)
    setError(result === 'room-gone'
      ? 'This room is no longer available. Check the code or ask for a new invite.'
      : "Can't reach the room server. Check your connection and try again.")
  }

  const resumeJoin = useEffectEvent(() => { void join(true) })
  useLayoutEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [])
  useEffect(() => {
    let active = true
    if (resume) queueMicrotask(() => { if (active) resumeJoin() })
    return () => { active = false }
  }, [resume])

  const retry = Boolean(error || currentNotice)
  const confirmed = roomId && !changingRoom && valid === roomId && !retry
  function changeCode(value: string) {
    setCode(parseRoomCode(value) ?? value)
    setSubmitted(false)
    setError('')
  }
  if (picker?.browsing) {
    return <PublicRoomList onSelect={value => { changeCode(value); picker.back() }} />
  }
  return (
    <form onSubmit={event => {
      event.preventDefault()
      if (online && !checking) void join()
    }}>
      <fieldset className="room-fields flex min-w-0 flex-col gap-4" aria-busy={checking} disabled={checking}>
        {confirmed ? (
          <div className="ds-inset flex items-center justify-between gap-2 px-3 py-2">
            <div>
              <span className="ds-label">Room</span>
              <code className="text-xl font-bold tracking-widest">{roomId}</code>
            </div>
            <button type="button" className="ds-button ds-quiet" onClick={() => setChangingRoom(true)}>Change room</button>
          </div>
        ) : (
          <>
            <label className="block">
              <span className="ds-label">Room code or invite link</span>
              <input ref={input} className="ds-field font-mono tracking-widest" placeholder="Aa3_7B"
                autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                enterKeyHint={identity.displayName ? 'go' : 'next'}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || identity.displayName || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  const name = event.currentTarget.form?.elements.namedItem('displayName')
                  if (name instanceof HTMLInputElement) name.focus()
                }}
                value={code} aria-invalid={invalid} aria-describedby={hint}
                onChange={e => changeCode(e.target.value)} />
            </label>
            <p id={hint} role={invalid ? 'alert' : undefined} className="text-sm text-theme-text-secondary">
              {invalid
                ? 'Use six letters, numbers, dashes or underscores, or paste an invite link.'
                : 'Codes are case-sensitive.'}
            </p>
          </>
        )}
        <IdentityFields {...fields} focusName={Boolean(confirmed && !identity.displayName && !checking)} />
        {!checking && (error ? <p role="alert" data-testid="join-preflight-notice" className="ds-inset p-3">{error}</p> : currentNotice)}
        {checking && elapsed !== null && (
          <p role="status" className="ds-inset p-3 text-sm" data-testid="join-waking-notice">
            <strong>{COLDSTART_WAKING_TITLE}.</strong> {COLDSTART_WAKING_BODY} {formatColdStartElapsed(elapsed)}
          </p>
        )}
        {!online && <p role="status">You’re offline. Reconnect to join a room.</p>}
        <button className="ds-button ds-primary w-full" disabled={!online || !identity.displayName} type="submit">
          {checking ? 'Checking…' : retry ? 'Try Again' : 'Join room'}
        </button>
        <button type="button" data-testid="go-online-browse" disabled={!online} className="ds-button ds-quiet w-full" onClick={picker?.open ?? (() => navigate('/rooms'))}>
          Browse public rooms
        </button>
      </fieldset>
    </form>
  )
}
