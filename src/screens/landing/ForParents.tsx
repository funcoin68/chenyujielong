import { useEffect, useState } from 'react'
import {
  useLearnerProgress,
  type LearnerProgressController,
} from '../../quest/useLearnerProgress'
import { useWeeklyProgress } from '../../quest/useWeeklyProgress'
import { LearnerLevelPanel } from './LearnerLevelPanel'
import { WeeklyQuestCard } from './WeeklyQuestCard'

// CYJ-122 (AC #5): the signed-out sample card — three quest rows, no Idiom
// row, and a 3-day streak chip consistent with the three checked squares.
const WEEK = [
  { day: 'M', done: true },
  { day: 'T', done: true },
  { day: 'W', done: true },
  { day: 'T', done: false },
  { day: 'F', done: false },
  { day: 'S', done: false },
  { day: 'S', done: false },
]

const SKILLS = [
  { name: 'CharQuest', pct: 30 },
  { name: 'PinyinPop', pct: 70 },
  { name: 'DictationPro', pct: 85 },
]

export interface ForParentsProps {
  signedIn?: boolean
  userId?: string | null
  /** CYJ-89: Landing lifts the XP fetch so the hero button and this panel
   *  share one request; standalone renders fall back to their own hook. */
  progress?: LearnerProgressController
}

export function ForParents({
  signedIn = false,
  userId = null,
  progress: progressProp,
}: ForParentsProps) {
  const [reportOpen, setReportOpen] = useState(false)
  const showLevel = signedIn
  const ownProgress = useLearnerProgress(showLevel && !progressProp, userId)
  const progress = progressProp ?? ownProgress
  // CYJ-122: the signed-in "This week" card. Disabled for guests so the
  // sample card never triggers a real-data fetch (AC #5).
  const weekly = useWeeklyProgress(signedIn, userId)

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
          <p className="lz-eyebrow mono">FOR PARENTS</p>
          <h2 className="lz-h2">
            They speak it at home. <span className="lz-pink">Now they’ll read it.</span>
          </h2>
          <p className="lz-lede">
            Your child understands spoken Mandarin at home — but struggles to
            read those same words when they show up as characters on the page.
            Miaoyu closes that gap with short play-first rounds built on the
            words they already say, and a weekly report that shows exactly
            which characters still need work.
          </p>
          <ul className="lz-parents-list">
            {[
              'Updates after every round you play',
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
          <div className="lz-parents-panels">
            <LearnerLevelPanel state={progress.state} onRetry={progress.refresh} />
            <WeeklyQuestCard weekly={weekly} />
          </div>
        ) : (
          <div className="rise game-card lz-panel">
            <div className="lz-panel-head">
              <p className="lz-h3">This week · sample</p>
              <span className="game-chip lz-chip-live">3-day streak</span>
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
