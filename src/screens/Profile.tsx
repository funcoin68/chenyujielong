import { useEffect, useRef, useState } from 'react'
import { fetchSessionOutcome, signOutClient, type AuthUser } from '../auth/sessionClient'
import { capitalizeName } from '../lib/capitalizeName'
import {
  useLearnerProgress,
  type LearnerProgressController,
} from '../quest/useLearnerProgress'
import { PlayerAvatar } from '../ui/PlayerAvatar'
import { LearnerLevelPanel } from './landing/LearnerLevelPanel'
import './Profile.css'

const PREFS_KEY = 'miaoyu-learning-prefs'
const GOALS = [
  { id: 'characters', label: 'Characters' },
  { id: 'pinyin', label: 'Pinyin & tones' },
  { id: 'idioms', label: 'Idioms' },
] as const
const SKILLS = [
  { id: 'starter', label: 'Starter' },
  { id: 'building', label: 'Building' },
  { id: 'confident', label: 'Confident' },
] as const

interface LearningPrefs {
  goal: (typeof GOALS)[number]['id']
  skill: (typeof SKILLS)[number]['id']
}

const DEFAULT_PREFS: LearningPrefs = { goal: 'characters', skill: 'starter' }

function readPrefs(): LearningPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<LearningPrefs> | null
    return {
      goal: GOALS.some((g) => g.id === saved?.goal) ? saved!.goal! : DEFAULT_PREFS.goal,
      skill: SKILLS.some((s) => s.id === saved?.skill) ? saved!.skill! : DEFAULT_PREFS.skill,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

type ProfilePhase =
  | { phase: 'loading' }
  | { phase: 'signed-out' }
  | { phase: 'error' }
  | { phase: 'signed-in'; user: AuthUser }

/** CYJ-77 — Profile is modal content now (CYJ-60/61 Pinyin Pop pattern):
 * Landing and Lobby host it in the shared Modal, opened from the Settings
 * button / lobby avatar. Session resolution on mount is unchanged (CYJ-54);
 * the signed-out phase closes the modal (the host screen is already
 * underneath), sign-out returns there via onClose, and the page chrome is
 * gone — the Modal supplies the title and close affordance. */
export default function Profile({
  onClose,
  scrollToProgress = false,
  progress: progressProp,
}: {
  onClose: () => void
  /** CYJ-89: set by Landing's hero Level button to scroll Your Progress
   *  into view once the signed-in profile mounts (no route change). */
  scrollToProgress?: boolean
  /** CYJ-89: Landing passes its shared XP state; Lobby lets Profile fetch. */
  progress?: LearnerProgressController
}) {
  const [state, setState] = useState<ProfilePhase>({ phase: 'loading' })
  // Bumping retryCount re-runs the mount lookup (the AC #4 retry control).
  const [retryCount, setRetryCount] = useState(0)
  const [prefs, setPrefs] = useState<LearningPrefs>(readPrefs)
  const progressSectionRef = useRef<HTMLElement>(null)
  const ownProgress = useLearnerProgress(
    state.phase === 'signed-in' && !progressProp,
    state.phase === 'signed-in' ? state.user.id : null,
  )
  const progress = progressProp ?? ownProgress

  const updatePrefs = (key: 'goal' | 'skill', value: string) => {
    setPrefs((prev) => {
      const next = { ...prev, [key]: value } as LearningPrefs
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      } catch {
        // storage unavailable — selection still updates for this session
      }
      return next
    })
  }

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

  // No standalone page exists to redirect to — a signed-out visitor just
  // closes the modal (CYJ-77).
  useEffect(() => {
    if (state.phase === 'signed-out') onClose()
  }, [state.phase, onClose])

  // CYJ-89: scroll Your Progress inside the modal panel after the signed-in
  // content mounts — never via navigation or a URL hash.
  useEffect(() => {
    if (scrollToProgress && state.phase === 'signed-in') {
      progressSectionRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [scrollToProgress, state.phase])

  // AC #1: nothing — not fixture-shaped skeletons — renders before the
  // session resolves.
  if (state.phase === 'loading') return null
  if (state.phase === 'signed-out') return null

  // AC #4: a visible error with a retry — never stale/blank profile data.
  if (state.phase === 'error') {
    return (
      <div className="profile">
        <p className="profile-error" role="alert">
          Couldn&apos;t load your profile. Try again.
        </p>
        <button type="button" className="push-btn" onClick={() => setRetryCount((c) => c + 1)}>
          Try again
        </button>
      </div>
    )
  }

  const { user } = state
  // Same presentation rule as Landing.tsx: display_name title-cased, email
  // fallback when the provider sent no name.
  const displayName = user.display_name ? capitalizeName(user.display_name) : user.email

  return (
    <div className="profile">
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

      <section
        id="profile-progress"
        ref={progressSectionRef}
        aria-labelledby="profile-progress-heading"
      >
        <h2 id="profile-progress-heading" className="profile-section-title">
          Your Progress
        </h2>
        <LearnerLevelPanel state={progress.state} onRetry={progress.refresh} />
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
          {([
            { key: 'goal', label: 'Practice goal', options: GOALS },
            { key: 'skill', label: 'Skill level', options: SKILLS },
          ] as const).map(({ key, label, options }) => (
            <div key={key} className="profile-choice-group" role="group" aria-label={label}>
              <span className="profile-choice-label">{label}</span>
              {options.map((opt) => {
                const selected = prefs[key] === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    className={selected ? 'profile-chip profile-chip--selected' : 'profile-chip'}
                    onClick={() => updatePrefs(key, opt.id)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </section>

      {/* Mock tier: no server-side revoke endpoint exists — sign-out clears
          the client session (stored token + cached /me lookup, CYJ-26) so the
          next open re-resolves from scratch, then closes the modal. */}
      <button
        type="button"
        className="push-btn push-btn--ghost profile-signout"
        onClick={() => {
          signOutClient()
          onClose()
        }}
      >
        Sign out
      </button>
    </div>
  )
}
