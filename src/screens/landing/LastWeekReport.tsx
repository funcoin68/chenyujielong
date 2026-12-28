import { formatWeekRange, previousWeekDates } from '../../lib/progress/weeklyCard.ts'
import type { LastWeekReportController } from '../../quest/useLastWeekReport'
import { WeeklyQuestRows } from './WeeklyQuestRows'

/**
 * CYJ-126: the in-card "Last week" report — the immediately previous Mon–Sun
 * UTC window, all five quest rows (unplayed → 0%, never omitted), and a back
 * control returning to the current-week card view. Mounted only by
 * WeeklyQuestCard's view swap, so guests never reach it (AC #5).
 */
export function LastWeekReport({
  report,
  onBack,
}: {
  report: LastWeekReportController
  onBack: () => void
}) {
  const { state } = report
  // Label and data window deliberately share this view-swap interaction's
  // clock sample: useLastWeekReport issues fetchWeeklyProgress(1) in the same
  // commit that mounts this view, so render-time now() and the server's
  // query-time now() are milliseconds apart, never render-vs-fetch-time
  // apart. The single-source alternative (the RPC returning its SQL window)
  // would extend an applied migration's contract — this repo never hand-edits
  // applied migrations, so the client label stands (conscious tradeoff).
  const { start, end } = previousWeekDates(new Date())
  const range = formatWeekRange(start, end)

  return (
    <>
      <div className="lz-panel-head">
        <div>
          <p className="lz-h3">Last week</p>
          <p className="lz-panel-note mono">{range}</p>
        </div>
        <button type="button" className="push-btn push-btn--ghost" onClick={onBack}>
          ← This week
        </button>
      </div>
      {state.status === 'loading' && (
        <p className="lz-level-status" role="status">
          Loading last week…
        </p>
      )}
      {state.status === 'error' && (
        <div className="lz-level-error">
          <p role="alert">Could not load last week. {state.message}</p>
          <button
            type="button"
            className="push-btn push-btn--ghost lz-level-retry"
            onClick={() => void report.refresh()}
          >
            Retry
          </button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          <WeeklyQuestRows days={state.days} />
          <p className="lz-panel-note mono">* Completed rounds only.</p>
        </>
      )}
    </>
  )
}
