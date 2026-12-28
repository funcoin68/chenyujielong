import { CARD_QUESTS, weeklyRowRate } from '../../lib/progress/weeklyCard.ts'
import type { WeeklyQuestDay } from '../../quest/questClient'

/**
 * CYJ-126: the five quest rows (CYJ-123/124 markup) shared by the current-
 * week card and the last-week report, so the two views cannot drift (rule 7).
 * Unplayed games render 0% with the same styling, never omitted.
 */
export function WeeklyQuestRows({ days }: { days: WeeklyQuestDay[] }) {
  return (
    <div className="lz-skills">
      {CARD_QUESTS.map(({ game, label }) => {
        let correct = 0
        let answers = 0
        for (const day of days) {
          const tally = day?.[game]
          if (tally) {
            correct += tally.correct
            answers += tally.answers
          }
        }
        const rate = weeklyRowRate(correct, answers)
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
  )
}
