/**
 * Account section for the Settings panel (issue #81).
 *
 * Renders the Discord sign-in button (guest) or the signed-in identity card
 * (avatar, name, sign out). When Supabase is not configured the whole section
 * is hidden so guest mode stays clean and prominent — no dead buttons, no
 * console noise.
 */

import { ChevronRight, Gamepad2 } from 'lucide-react'
import { useEffect } from 'react'
import { useAuthStore } from '../../store/useAuthStore'

export function AccountSection() {
  const isConfigured = useAuthStore((s) => s.isConfigured)
  const status = useAuthStore((s) => s.status)
  const profile = useAuthStore((s) => s.profile)
  const signInWithDiscord = useAuthStore((s) => s.signInWithDiscord)
  const signOut = useAuthStore((s) => s.signOut)
  const initialize = useAuthStore((s) => s.initialize)

  // Ensure the session is bootstrapped even if the panel mounts before App's
  // top-level bootstrap has run. initialize is idempotent.
  useEffect(() => {
    if (isConfigured) void initialize()
  }, [isConfigured, initialize])

  // Graceful degradation: accounts unavailable → guest-only, render nothing.
  if (!isConfigured) return null

  return (
    <section className="mb-8">
      <h3 className="ds-label">Account</h3>

      {status === 'authenticated' && profile ? (
        <div className="ds-inset flex items-center gap-3 p-3">
          {profile.avatarUrl ? (
            <img src={profile.avatarUrl} alt="" className="h-10 w-10 rounded-full object-cover" />
          ) : (
            <span aria-hidden className="player-avatar" style={{ backgroundColor: profile.color }}>
              {profile.displayName.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="min-w-0 flex-1 text-left">
            <div className="truncate font-bold">{profile.displayName}</div>
            <div className="text-xs text-theme-text-muted">Signed in with Discord</div>
          </div>
          <button type="button" onClick={() => void signOut()} className="ds-button ds-compact">Sign out</button>
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void signInWithDiscord()} disabled={status === 'loading'}
            className="ds-button settings-row w-full">
            <Gamepad2 size={24} />
            <span>
              Sign in with Discord
              <small>Sync your profile across devices</small>
            </span>
            <ChevronRight size={20} />
          </button>
          <p className="mt-2 text-xs text-theme-text-muted">Optional — you can keep playing as a guest.</p>
        </>
      )}
    </section>
  )
}
