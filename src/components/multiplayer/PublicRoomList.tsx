import { RefreshCw, Users } from 'lucide-react'
import { usePublicRooms } from '../../hooks/usePublicRooms'
import { parseRoomCode } from '../../lib/roomLinks'

export function PublicRoomList({ onSelect }: { onSelect: (roomId: string) => void }) {
  const { rooms, page, total, isLoading, error, refresh, nextPage, prevPage, hasNextPage, hasPrevPage } = usePublicRooms()
  return (
    <div className="space-y-4" data-testid="room-browser">
      <button className="ds-button ds-outline w-full" disabled={isLoading} aria-label="Refresh room list" onClick={refresh}>
        <RefreshCw aria-hidden size={18} className={isLoading ? 'motion-safe:animate-spin' : ''} />
        {isLoading ? 'Loading rooms…' : 'Refresh'}
      </button>
      {error && <p role="alert" className="ds-inset p-4">Could not load public rooms. Check your connection and refresh.</p>}
      {!error && !isLoading && rooms.length === 0 && (
        <div role="status" className="ds-inset space-y-2 p-5 text-center" data-testid="room-browser-empty">
          <Users aria-hidden className="mx-auto" />
          <p className="font-bold">No public rooms right now.</p>
          <p className="text-sm text-theme-text-secondary">To host one, choose Public when you create a room.</p>
        </div>
      )}
      {rooms.length > 0 && (
        <ul className="space-y-2" data-testid="room-list" aria-busy={isLoading}>
          {rooms.map(({ roomId, name, playerCount, themeId }) => (
            <li key={roomId} className="ds-inset flex items-center justify-between gap-3 p-3">
              <div className="min-w-0 break-words">
                <p className="font-bold">{name || roomId}</p>
                <p className="text-sm text-theme-text-secondary">
                  {name && <span className="font-mono">{roomId} · </span>}
                  {playerCount} player{playerCount === 1 ? '' : 's'}
                </p>
                {themeId && <p className="text-sm text-theme-text-secondary">{themeId}</p>}
              </div>
              <button className="ds-button ds-light shrink-0" aria-label={`Join ${name || roomId}`}
                disabled={isLoading || parseRoomCode(roomId) !== roomId} onClick={() => onSelect(roomId)}>
                Join
              </button>
            </li>
          ))}
        </ul>
      )}
      {(hasPrevPage || hasNextPage) && (
        <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Public room pages">
          <button className="ds-button" onClick={prevPage} disabled={isLoading || !hasPrevPage}>Previous</button>
          <span className="text-sm">Page {page + 1} · {total} room{total === 1 ? '' : 's'}</span>
          <button className="ds-button" onClick={nextPage} disabled={isLoading || !hasNextPage}>Next</button>
        </nav>
      )}
    </div>
  )
}
