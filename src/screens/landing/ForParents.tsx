import { useCallback, useEffect, useRef, useState } from 'react'
import { learnerLevelForXp } from '../../lib/progress/learnerLevel.ts'
import {
  PROGRESS_CHANGED_EVENT,
  fetchLearnerProgress,
} from '../../quest/questClient'

const WEEK = [
  { day: 'M', done: true },
  { day: 'T', done: true },
  { day: 'W', done: true },
  { day: 'T', done: false },
  { day: 'F', done: true },
  { day: 'S', done: true },
  { day: 'S', done: true },
]

const SKILLS = [
  { name: 'Idioms', pct: 82 },
  { name: 'Characters', pct: 64 },
  { name: 'Pinyin', pct: 71 },
]

export interface ForParentsProps {
  signedIn?: boolean
  userId?: string | null
}

type LevelLoadState =
  | { status: 'loading' }
  | { status: 'ready'; totalXp: number }
  | { status: 'error'; message: string }

function LearnerLevelPanel() {
  const [state, setState] = useState<LevelLoadState>({ status: 'loading' })
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    // Keep the last good bar visible during background refreshes; show the
    // loading placeholder only when we have no XP value yet.
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    const res = await fetchLearnerProgress()
    if (seq !== requestSeq.current) return
    if (res.kind === 'ok') {
      setState({ status: 'ready', totalXp: res.totalXp })
    } else if (res.kind === 'unauthorized') {
      setState({ status: 'error', message: 'Your session expired. Sign in again to see your XP.' })
    } else {
      setState({ status: 'error', message: res.message })
    }
  }, [])

  useEffect(() => {
    void refresh()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener(PROGRESS_CHANGED_EVENT, refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      requestSeq.current += 1
      window.removeEventListener(PROGRESS_CHANGED_EVENT, refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [refresh])

  const level = state.status === 'ready' ? learnerLevelForXp(state.totalXp) : null

  // is-in is set directly (GamePlaza convention) because this panel mounts
  // after Landing's useReveal pass, once the session resolves to signed-in.
  return (
    <div className="rise is-in game-card lz-panel">
      <div className="lz-panel-head">
        <p className="lz-h3">Your level</p>
        {level && (
          <span className={`game-chip lz-level-badge${level.isMax ? ' lz-level-badge--max' : ''}`}>
            Level {level.levelLabel}
          </span>
        )}
      </div>
      {state.status === 'loading' && (
        <p className="lz-level-status" role="status">
          Loading your progress…
        </p>
      )}
      {state.status === 'error' && (
        <div className="lz-level-error">
          <p role="alert">
            Could not load your progress. {state.message}
          </p>
          <button
            type="button"
            className="push-btn push-btn--ghost lz-level-retry"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </div>
      )}
      {level && (
        <div className="lz-level-body">
          <progress
            className="lz-level-bar"
            // @types/react omits ProgressHTMLAttributes.min; spread keeps the
            // explicit min="0" attribute on the native element.
            {...{ min: level.barMin }}
            max={level.barMax}
            value={level.barValue}
            aria-label="XP progress to next level"
          />
          <div className="lz-level-meta">
            <span className="mono">{level.totalXp} XP</span>
            <span className={`lz-level-helper${level.isMax ? ' lz-level-helper--max' : ''}`}>
              {level.helperText}
            </span>
          </div>
        </div>
      )}
      <p className="lz-panel-note mono">
        * Earned from your saved Char Quest sets and cleared Pinyin Pop grids.
        First-time sets award 15, 25, or 40 XP by difficulty; repeats award 0 XP.
      </p>
    </div>
  )
}

export function ForParents({ signedIn = false, userId = null }: ForParentsProps) {
  const [reportOpen, setReportOpen] = useState(false)
  const showLevel = signedIn

  useEffect(() => {
    if (!reportOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReportOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reportOpen])

  return (
    <section id="progress" className="lz-section lz-parents">
      <div className="lz-parents-grid">
        <div className="rise">
          <p className="lz-eyebrow mono">YOUR PROGRESS</p>
          <h2 className="lz-h2">
            Your practice, your <span className="lz-pink">weekly report</span>
          </h2>
          <p className="lz-lede">
            A private weekly summary of your practice: sessions played, best
            streaks, which characters still need work, and what to practice next
            week — all in one place.
          </p>
          <ul className="lz-parents-list">
            {[
              'Generated every Sunday from your saved rounds',
              'Export the mistake list anytime for offline practice',
              'No ads, no in-app purchases, no DMs',
            ].map((t) => (
              <li key={t}>
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={3}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 12.5 9.5 18 20 6.5" />
                </svg>
                {t}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setReportOpen(true)} className="push-btn push-btn--lg lz-report-btn">
            See a sample report
          </button>
        </div>

        {showLevel ? (
          // key by userId so switching learners resets to loading immediately
          // rather than briefly showing the previous learner's XP.
          <LearnerLevelPanel key={userId ?? 'unknown'} />
        ) : (
          <div className="rise game-card lz-panel">
            <div className="lz-panel-head">
              <p className="lz-h3">This week · sample</p>
              <span className="game-chip lz-chip-live">6-day streak</span>
            </div>
            <div className="lz-week">
              {WEEK.map((d, i) => (
                <div key={i} className="lz-week-day">
                  <span className={d.done ? 'lz-week-check lz-week-check--on' : 'lz-week-check'}>
                    {d.done ? '✓' : ''}
                  </span>
                  <span className="lz-week-label">{d.day}</span>
                </div>
              ))}
            </div>
            <div className="lz-skills">
              {SKILLS.map((s) => (
                <div key={s.name}>
                  <div className="lz-skill-row">
                    <span>{s.name}</span>
                    <span className="mono">{s.pct}%</span>
                  </div>
                  <div className="lz-skill-bar">
                    <div className="lz-skill-fill" style={{ width: `${s.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <p className="lz-panel-note mono">
              * Sample data. After sign-in, this shows your own real progress.
            </p>
          </div>
        )}
      </div>

      {reportOpen && (
        <div
          className="lz-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Sample weekly report"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReportOpen(false)
          }}
        >
          <div className="game-card lz-modal">
            <div className="lz-modal-head">
              <div>
                <p className="lz-modal-kicker mono">WEEKLY REPORT · SAMPLE</p>
                <h3 className="lz-h3">Week 12 report</h3>
              </div>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="push-btn push-btn--ghost lz-modal-close"
                aria-label="Close report"
              >
                Close
              </button>
            </div>
            <div className="lz-report-body">
              <p>
                5 practice days this week. Best idiom chain: <strong>14 links</strong>{' '}
                — up 3 from last week!
              </p>
              <p>
                12 new idioms mastered: 守株待兔、亡羊补牢、画蛇添足… — a strong
                week for fable idioms.
              </p>
              <p>
                Still shaky: <strong>拔苗助长、刻舟求剑</strong> haven't been chained yet.
                Added to the review book — they'll be back Wednesday.
              </p>
              <p className="lz-report-tip">
                Next step: play one multiplayer round this weekend and start with
                拔 to practice that character.
              </p>
            </div>
            <button type="button" onClick={() => setReportOpen(false)} className="push-btn lz-report-got">
              Got it
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
