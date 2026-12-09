import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { fetchSessionOutcome, signOutClient, type AuthUser } from '../auth/sessionClient'
import { capitalizeName } from '../lib/capitalizeName'
import { PlayerAvatar } from '../ui/PlayerAvatar'
import './Profile.css'

type ProfilePhase =
  | { phase: 'loading' }
  | { phase: 'signed-out' }
  | { phase: 'error' }
  | { phase: 'signed-in'; user: AuthUser }

/** CYJ-54 — session-backed Profile. The page resolves the session on mount:
 * unauthenticated visitors are redirected to / before any content renders,
 * signed-in users see identity fields from GET /auth/me, and lookup failures
 * surface a visible error state instead of stale or blank data. Theme
 * reuses Landing's lz tokens; the exit control goes Home. */
export default function Profile() {
  const navigate = useNavigate()
  const [state, setState] = useState<ProfilePhase>({ phase: 'loading' })
  // Bumping retryCount re-runs the mount lookup (the AC #4 retry control).
  const [retryCount, setRetryCount] = useState(0)

  useEffect(() => {
    let cancelled = false
    fetchSessionOutcome().then((outcome) => {
      if (cancelled) return
      if (outcome.kind === 'signed-in') setState({ phase: 'signed-in', user: outcome.user })
      else if (outcome.kind === 'signed-out') setState({ phase: 'signed-out' })
      else setState({ phase: 'error' })
    })
    return () => {
      cancelled = true
    }
  }, [retryCount])

  // AC #1: nothing — not fixture-shaped skeletons — renders before the
  // session resolves.
  if (state.phase === 'loading') return null
  if (state.phase === 'signed-out') return <Navigate to="/" replace />

  // AC #4: a visible error with a retry — never stale/blank profile data.
  if (state.phase === 'error') {
    return (
      <main className="profile">
        <p className="profile-error" role="alert">
          Couldn&apos;t load your profile. Try again.
        </p>
        <button type="button" className="push-btn" onClick={() => setRetryCount((c) => c + 1)}>
          Try again
        </button>
      </main>
    )
  }

  const { user } = state
  // Same presentation rule as Landing.tsx: display_name title-cased, email
  // fallback when the provider sent no name.
  const displayName = user.display_name ? capitalizeName(user.display_name) : user.email

  return (
    <main className="profile">
      <header className="profile-topbar">
        <Link to="/" className="push-btn push-btn--ghost">
          ← Home
        </Link>
        <h1 className="profile-heading">Profile</h1>
        <span className="profile-topbar-spacer" aria-hidden="true" />
      </header>

      <section className="profile-identity" aria-label="Identity">
        {user.avatar_url ? (
          <img
            className="profile-avatar-img"
            src={user.avatar_url}
            alt=""
            width={64}
            height={64}
          />
        ) : (
          <PlayerAvatar name={displayName} colorVar="var(--player-4)" size={64} ariaHidden={false} />
        )}
        <div>
          <p className="profile-name">{displayName}</p>
          <p className="profile-meta">{user.email}</p>
        </div>
      </section>

      <section aria-labelledby="profile-settings-heading">
        <h2 id="profile-settings-heading" className="profile-section-title">
          Settings
        </h2>
        <div className="profile-settings">
          <label className="profile-setting">
            <input type="checkbox" defaultChecked /> Sound
          </label>
          <label className="profile-setting">
            <input type="checkbox" defaultChecked /> Vibration
          </label>
          <label className="profile-setting">
            <input type="checkbox" defaultChecked /> Suggestion chips
          </label>
          <label className="profile-setting">
            Language{' '}
            <select defaultValue="zh" aria-label="Language">
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
      </section>

      {/* Mock tier: no server-side revoke endpoint exists — sign-out clears
          the client session (stored token + cached /me lookup, CYJ-26) so the
          next navigation re-resolves from scratch, then returns to Landing. */}
      <button
        type="button"
        className="push-btn push-btn--ghost profile-signout"
        onClick={() => {
          signOutClient()
          navigate('/')
        }}
      >
        Sign out
      </button>
    </main>
  )
}
