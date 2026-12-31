import { useEffect, useRef, useState } from 'react'
import { Link2, QrCode as QrIcon, Share2 } from 'lucide-react'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { buildRoomUrl, copyToClipboard, shareRoomLink } from '../../lib/roomLinks'
import { QrCode } from './QrCode'
import { RoomDiscordPost } from './RoomDiscordPost'

type InviteAction = 'code' | 'link' | 'share'
type Feedback = { message: string; fallback?: string }

export function RoomShare() {
  const roomId = useMultiplayerStore((s) => s.roomId)
  const connected = useMultiplayerStore((s) => s.connectionStatus === 'connected')
  if (!roomId || !connected) return null
  return <Invite key={roomId} code={roomId} />
}

function Invite({ code }: { code: string }) {
  const url = buildRoomUrl(code)
  const nativeShare = typeof navigator.share === 'function'
  const [showQr, setShowQr] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const attempt = useRef(0)
  const fallback = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!feedback) return
    if (feedback.fallback) {
      fallback.current?.focus()
      fallback.current?.select()
      return
    }
    const timer = setTimeout(() => setFeedback(null), 2500)
    return () => clearTimeout(timer)
  }, [feedback])

  async function send(action: InviteAction) {
    const id = ++attempt.current
    setFeedback(null)
    const value = action === 'code' ? code : url
    const result = action === 'share'
      ? await shareRoomLink({ url, title: 'Join my dice room', text: 'Roll with me on Dicesuki' })
      : await copyToClipboard(value) ? 'copied' : 'error'
    if (id !== attempt.current || result === 'dismissed') return
    if (result === 'error') {
      setFeedback({ message: action === 'share' ? 'Couldn’t share the link.' : 'Couldn’t copy automatically.', fallback: value })
    } else {
      const copied = action === 'code' ? 'Code copied' : 'Link copied'
      setFeedback({ message: result === 'shared' ? 'Link shared' : copied })
    }
  }

  return (
    <div data-testid="room-share" className="grid grid-cols-1 gap-4">
      {nativeShare && (
        <button type="button" className="ds-button ds-primary" onClick={() => send('share')} data-testid="room-share-share">
          <Share2 size={19} aria-hidden /> Share invite link
        </button>
      )}
      <div className={nativeShare ? 'flex flex-wrap gap-3' : 'grid gap-3'}>
        <button type="button" className={`ds-button flex-1 ${nativeShare ? 'ds-outline' : 'ds-primary'}`} onClick={() => send('link')} data-testid="room-share-copy">
          <Link2 size={19} aria-hidden /> Copy link
        </button>
        <button type="button" className="ds-button ds-quiet flex-1" aria-expanded={showQr} onClick={() => setShowQr(!showQr)} data-testid="room-share-qr-toggle">
          <QrIcon size={19} aria-hidden /> {showQr ? 'Hide QR code' : 'QR code'}
        </button>
      </div>
      <div>
        <p className="ds-label">Room code · Case-sensitive</p>
        <div className="ds-inset flex flex-wrap items-center justify-between gap-2 p-3">
          <code className="select-all font-mono text-xl font-bold tracking-[0.15em]">{code}</code>
          <button type="button" className="ds-button" onClick={() => send('code')}>Copy code</button>
        </div>
      </div>
      <div role="status" className="text-center text-sm font-semibold empty:hidden">{feedback?.message}</div>
      {feedback?.fallback && (
        <input ref={fallback} className="ds-field select-all" readOnly value={feedback.fallback}
          aria-label={feedback.fallback === code ? 'Room code' : 'Invite link'} onClick={event => event.currentTarget.select()} />
      )}
      {showQr && <div className="justify-self-center"><QrCode value={url} size={208} /></div>}
      <RoomDiscordPost />
    </div>
  )
}
