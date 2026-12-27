import {
  CARD_QUESTS,
  dayRatePercent,
  roundRateTo5,
  streakFromWeek,
} from '../../lib/progress/weeklyCard.ts'
import type { WeeklyProgressController } from '../../quest/useWeeklyProgress'

const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

/**
 * CYJ-122/123: the signed-in "This week" card — five quest rows (CharQuest,
 * Pinyin Quest, PinyinPop, Word Factory, DictationPro; no Idiom row), seven
 * UTC day squares, and a strict end-today streak chip. Reuses the landing
 * .lz-week/.lz-skills styles; guests never mount this (ForParents renders
 * the mock card).
 */
export function WeeklyQuestCard({ weekly }: { weekly: WeeklyProgressController }) {
  const { state } = weekly

  return (
    <div className="rise is-in game-card lz-panel lz-weekly">
      <div className="lz-panel-head">
        <p className="lz-h3">This week</p>
        {state.status === 'ready' && (
          <span className="game-chip lz-chip-live">
            {streakFromWeek(state.days, state.todayIndex)}-day streak
          </span>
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
          <div className="lz-skills">
            {CARD_QUESTS.map(({ game, label }) => {
              let correct = 0
              let answers = 0
              for (const day of state.days) {
                const tally = day?.[game]
                if (tally) {
                  correct += tally.correct
                  answers += tally.answers
                }
              }
              const rate = roundRateTo5(correct, answers)
              if (rate === undefined) return null
              return (
                <div key={game}>
                  <div className="lz-skill-row">
                    <span>{label}</span>
                    <span className="mono">{rate}%</span>
                  </div>
                  <div className="lz-skill-bar">
                    <div className="lz-skill-fill" style={{ width: `${rate}%` }} />
                  </div>
                </div>
              )
            })}
          </div>
          <p className="lz-panel-note mono">* Updates after each play.</p>
        </>
      )}
    </div>
  )
}
