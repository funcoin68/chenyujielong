import { useState } from 'react'
import { dayRatePercent, streakFromWeek } from '../../lib/progress/weeklyCard.ts'
import type { WeeklyProgressController } from '../../quest/useWeeklyProgress'
import { useLastWeekReport } from '../../quest/useLastWeekReport'
import { LastWeekReport } from './LastWeekReport'
import { WeeklyQuestRows } from './WeeklyQuestRows'

const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

/**
 * CYJ-122/123: the signed-in "This week" card — five quest rows (CharQuest,
 * Pinyin Quest, PinyinPop, Word Factory, DictationPro; no Idiom row), seven
 * UTC day squares, and a strict end-today streak chip. Reuses the landing
 * .lz-week/.lz-skills styles; guests never mount this (ForParents renders
 * the mock card).
 *
 * CYJ-126: a "Last week" control swaps the card in place to the previous
 * Mon–Sun report (LastWeekReport); its back control restores this view. The
 * control renders in the ready AND persistent-error states — last week's
 * fetch is independent of this week's, so a failed card must not wall off
 * the report (AC #1).
 */
export function WeeklyQuestCard({ weekly }: { weekly: WeeklyProgressController }) {
  const { state } = weekly
  const [view, setView] = useState<'current' | 'last'>('current')
  // Fetch-once (no live subscriptions) and only while the report is visible.
  const lastWeek = useLastWeekReport(view === 'last')

  return (
    <div className="rise is-in game-card lz-panel lz-weekly">
      {view === 'last' ? (
        <LastWeekReport report={lastWeek} onBack={() => setView('current')} />
      ) : (
        <>
          <div className="lz-panel-head">
            <p className="lz-h3">This week</p>
            {state.status === 'ready' && (
              <span className="game-chip lz-chip-live">
                {streakFromWeek(state.days, state.todayIndex)}-day streak
              </span>
            )}
            {state.status !== 'loading' && (
              <button
                type="button"
                className="push-btn push-btn--ghost"
                onClick={() => setView('last')}
              >
                Last week
              </button>
            )}
          </div>
          {state.status === 'loading' && (
            <p className="lz-level-status" role="status">
              Loading your week…
            </p>
          )}
          {state.status === 'error' && (
            <div className="lz-level-error">
              <p role="alert">Could not load this week. {state.message}</p>
              <button
                type="button"
                className="push-btn push-btn--ghost lz-level-retry"
                onClick={() => void weekly.refresh()}
              >
                Retry
              </button>
            </div>
          )}
          {state.status === 'ready' && (
            <>
              <div className="lz-week">
                {DAY_LABELS.map((label, i) => {
                  const day = state.days[i] ?? null
                  const active =
                    day !== null && Object.values(day).some((t) => t.rounds > 0)
                  const rate = dayRatePercent(day)
                  return (
                    <div key={i} className="lz-week-day">
                      <span
                        className={active ? 'lz-week-check lz-week-check--on' : 'lz-week-check'}
                        title={active && rate !== undefined ? `${rate}% correct` : undefined}
                      >
                        {active ? '✓' : ''}
                      </span>
                      <span className="lz-week-label">{label}</span>
                    </div>
                  )
                })}
              </div>
              <WeeklyQuestRows days={state.days} />
              <p className="lz-panel-note mono">* Updates after each play.</p>
            </>
          )}
        </>
      )}
    </div>
  )
}
