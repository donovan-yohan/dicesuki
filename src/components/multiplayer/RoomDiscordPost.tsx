/**
 * Post to Discord (issue #246).
 *
 * Host-initiated room posting, rendered inside {@link RoomShare} alongside the
 * copy-link / native-share / QR controls. Opening the picker fetches the guilds
 * the *caller* may post to (`GET /api/discord/targets` — membership-filtered
 * server-side), then walks server → channel → confirm → post.
 *
 * Visibility is gated in two layers, both cheap and both re-checked server-side:
 *   1. Discord identity — guests and email-only users never see the control.
 *   2. Host — the room protocol already carries `hostId`/`isHost`
 *      (`room_state` / `host_changed`), so the client knows the host without any
 *      protocol change. A host transfer between render and click still lands as a
 *      `NOT_ROOM_HOST` response, which is mapped to its own sentence.
 *
 * All picker state is ephemeral component state: nothing here is cross-cutting,
 * so per Frontend-ADR-002 none of it belongs in a Zustand store.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuthStore } from '../../store/useAuthStore'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import {
  advertiseRoomToDiscord,
  describeDiscordShareError,
  fetchDiscordTargets,
  getDiscordBotInviteUrl,
  guildIconUrl,
  hasDiscordIdentity,
  type DiscordGuildTarget,
  type DiscordShareErrorCode,
} from '../../lib/discordShare'

type LoadState = 'idle' | 'loading' | 'loaded' | 'error'

export function RoomDiscordPost() {
  const roomId = useMultiplayerStore((s) => s.roomId)
  const isHost = useMultiplayerStore((s) => s.isHost)
  const user = useAuthStore((s) => s.user)

  const [open, setOpen] = useState(false)
  const [loadState, setLoadState] = useState<LoadState>('idle')
  const [guilds, setGuilds] = useState<DiscordGuildTarget[]>([])
  const [loadError, setLoadError] = useState<DiscordShareErrorCode | null>(null)
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null)
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null)
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState<DiscordShareErrorCode | null>(null)
  const [postedChannelIds, setPostedChannelIds] = useState<Set<string>>(() => new Set())
  const [success, setSuccess] = useState<string | null>(null)

  // Guards a resolved fetch/post from writing into an unmounted tree.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const loadTargets = useCallback(async () => {
    setLoadState('loading')
    setLoadError(null)
    const result = await fetchDiscordTargets()
    if (!mounted.current) return
    if (!result.ok) {
      setLoadError(result.code)
      setLoadState('error')
      return
    }
    setGuilds(result.guilds)
    setLoadState('loaded')
  }, [])

  const handleToggle = useCallback(() => {
    if (open) {
      setOpen(false)
      return
    }
    // Opening is a fresh pick: clear the previous walk and refetch, so a guild
    // the host has since been removed from cannot linger in the list.
    setSelectedGuildId(null)
    setSelectedChannelId(null)
    setPostError(null)
    setSuccess(null)
    setOpen(true)
    void loadTargets()
  }, [open, loadTargets])

  const handlePost = useCallback(async () => {
    if (!roomId || !selectedChannelId) return
    setPosting(true)
    setPostError(null)
    // Clear on the *action*, not just on the navigation steps that happen to
    // precede it (opening the picker, picking a guild). Those cover today's only
    // routes to this button, but tying the invariant — a success line always
    // describes the most recent completed post — to the post itself keeps it true
    // for any future route (a single-channel guild auto-advancing, a
    // "post somewhere else" shortcut) instead of depending on the walk.
    setSuccess(null)
    const result = await advertiseRoomToDiscord(roomId, selectedChannelId)
    if (!mounted.current) return
    setPosting(false)
    if (!result.ok) {
      setPostError(result.code)
      return
    }
    const channelName =
      guilds
        .find((g) => g.id === selectedGuildId)
        ?.channels.find((c) => c.id === selectedChannelId)?.name ?? 'the channel'
    // New Set instance — never mutate state collections in place (Frontend-ADR-002).
    setPostedChannelIds((prev) => new Set(prev).add(selectedChannelId))
    setSuccess(`Posted to #${channelName}`)
    setSelectedChannelId(null)
    setSelectedGuildId(null)
  }, [roomId, selectedChannelId, selectedGuildId, guilds])

  // Layer 1: no linked Discord account (guest or email-only) ⇒ the option
  // never exists. Layer 2: not the host ⇒ nothing to post.
  if (!roomId || !hasDiscordIdentity(user) || !isHost) return null

  const selectedGuild = guilds.find((g) => g.id === selectedGuildId) ?? null
  const selectedChannel =
    selectedGuild?.channels.find((c) => c.id === selectedChannelId) ?? null
  const inviteUrl = getDiscordBotInviteUrl()

  return (
    <div data-testid="room-discord-post" className="grid gap-2">
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="ds-button w-full"
        data-testid="room-discord-toggle"
      >
        {open ? 'Hide Discord servers' : 'Post to Discord'}
      </button>

      {open && (
        <div
          data-testid="room-discord-picker"
          className="ds-inset grid gap-2 p-3 text-sm"
        >
          {loadState === 'loading' && (
            <span data-testid="room-discord-loading" className="text-theme-text-secondary">
              Loading your servers…
            </span>
          )}

          {loadState === 'error' && loadError && (
            <>
              <span data-testid="room-discord-load-error" className="text-theme-error">
                {describeDiscordShareError(loadError)}
              </span>
              <button
                type="button"
                onClick={() => void loadTargets()}
                className="ds-button"
                data-testid="room-discord-retry"
              >
                Try again
              </button>
            </>
          )}

          {loadState === 'loaded' && guilds.length === 0 && (
            <div
              data-testid="room-discord-empty"
              className="grid gap-2"
            >
              <span className="text-theme-text-secondary">
                No servers yet. Dicesuki can only post to Discord servers you&apos;re in that
                already have the Dicesuki bot.
              </span>
              {inviteUrl && (
                <a
                  href={inviteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ds-button"
                  data-testid="room-discord-invite"
                >
                  Add the Dicesuki bot to your server
                </a>
              )}
            </div>
          )}

          {/* Step 1 — pick a server. */}
          {loadState === 'loaded' && guilds.length > 0 && !selectedGuild && (
            <div className="grid gap-2">
              <span className="text-theme-text-secondary">Choose a server</span>
              {guilds.map((guild) => {
                const iconUrl = guildIconUrl(guild)
                const postable = guild.channels.length > 0
                return (
                  <button
                    key={guild.id}
                    type="button"
                    disabled={!postable}
                    onClick={() => {
                      setSelectedGuildId(guild.id)
                      setPostError(null)
                      setSuccess(null)
                    }}
                    className="ds-button text-left"
                    data-testid={`room-discord-guild-${guild.id}`}
                  >
                    {iconUrl ? (
                      <img
                        src={iconUrl}
                        alt=""
                        width={20}
                        height={20}
                        className="shrink-0 rounded-full"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="grid size-5 shrink-0 place-items-center rounded-full bg-theme-bg text-xs"
                      >
                        {guild.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">{guild.name}</span>
                    {!postable && (
                      <span className="text-xs" data-testid={`room-discord-guild-${guild.id}-hint`}>
                        No channel the bot can post in
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {/* Step 2 — pick a channel. */}
          {selectedGuild && !selectedChannel && (
            <div className="grid gap-2">
              <span className="text-theme-text-secondary">Choose a channel in {selectedGuild.name}</span>
              {selectedGuild.channels.map((channel) => (
                <button
                  key={channel.id}
                  type="button"
                  onClick={() => {
                    setSelectedChannelId(channel.id)
                    setPostError(null)
                  }}
                  className="ds-button text-left"
                  data-testid={`room-discord-channel-${channel.id}`}
                >
                  <span className="min-w-0 flex-1 truncate">#{channel.name}</span>
                  {postedChannelIds.has(channel.id) && <span className="text-xs">Posted</span>}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedGuildId(null)}
                className="ds-button"
                data-testid="room-discord-back"
              >
                Back to servers
              </button>
            </div>
          )}

          {/* Step 3 — confirm. */}
          {selectedGuild && selectedChannel && (
            <div className="grid gap-2">
              <span className="text-theme-text-secondary">
                Post this room to #{selectedChannel.name} in {selectedGuild.name}?
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handlePost()}
                  disabled={posting}
                  className="ds-button ds-primary flex-1"
                  data-testid="room-discord-confirm"
                >
                  {posting ? 'Posting…' : 'Post room'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedChannelId(null)}
                  disabled={posting}
                  className="ds-button flex-1"
                  data-testid="room-discord-cancel"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {postError && (
            <span
              data-testid="room-discord-post-error"
              role="alert"
              className="text-theme-error"
            >
              {describeDiscordShareError(postError)}
            </span>
          )}

          {success && (
            <span data-testid="room-discord-success" role="status">
              {success}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
