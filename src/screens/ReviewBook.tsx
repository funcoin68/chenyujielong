import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  REVIEW_BOOK_FIXTURE,
  buildScheduleSummary,
  dueToday,
  type ReviewBookItem,
  type ReviewBookScheduleSummary,
} from '../lib/reviewBook'
import './ReviewBook.css'

/**
 * CYJ-134 — Review Book 复习本, the CYJ-133 mockup wired into the Game Plaza
 * modal. Placeholder data only (REVIEW_BOOK_FIXTURE): local useState, zero
 * network calls, no auth. One due card at a time with tap-to-reveal and
 * Remembered / Still-learning grading, plus the mockup's four states —
 * items due, book empty, nothing due today, session complete. `items` is
 * injectable so tests can reach the non-fixture states; production always
 * renders the fixture until persistence lands (follow-up ticket).
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> so the
 * landing page keeps a single <main> landmark, and wires Return to Game
 * Plaza to `onExit` (CYJ-104 DictationPro / CYJ-109 ReadingNook contract).
 * `onDueCountChange` reports the remaining due count so the plaza tile
 * badge live-updates as cards are graded (mockup index.html:911-913).
 */
export default function ReviewBook({
  embedded = false,
  onExit,
  onDueCountChange,
  items = REVIEW_BOOK_FIXTURE,
}: {
  embedded?: boolean
  onExit?: () => void
  onDueCountChange?: (remainingDue: number) => void
  items?: readonly ReviewBookItem[]
}) {
  const [graded, setGraded] = useState(0)
  const [revealed, setRevealed] = useState(false)

  const due = dueToday(items)
  const remainingDue = Math.max(0, due.length - graded)
  const summary = buildScheduleSummary(items)
  const nextDueIn = items.length > 0 ? Math.min(...items.map((item) => item.dueIn)) : 0
  const nextDueCount = items.filter((item) => item.dueIn === nextDueIn).length

  useEffect(() => {
    onDueCountChange?.(remainingDue)
  }, [remainingDue, onDueCountChange])

  const grade = () => {
    setGraded((n) => n + 1)
    setRevealed(false)
  }

  const returnControl =
    embedded && onExit ? (
      <button type="button" className="btn btn-outline rb-return" onClick={onExit}>
        Return to Game Plaza
      </button>
    ) : (
      <Link to="/" className="btn btn-outline rb-return">
        Return to Game Plaza
      </Link>
    )

  const Shell = embedded ? 'div' : 'main'

  return (
    <Shell className="rb">
      {!embedded && (
        <header className="rb-topbar">
          <Link to="/" className="btn btn-outline">
            ← Plaza
          </Link>
          <h1 className="rb-title">
            Review Book <span lang="zh">复习本</span>
          </h1>
        </header>
      )}

      {items.length === 0 && (
        <div className="rb-state-view">
          <h3>Your review book is empty</h3>
          <p>Missed characters from Dictation Pro auto-enter the book and come back for review.</p>
          {returnControl}
        </div>
      )}

      {items.length > 0 && due.length === 0 && (
        <>
          <div className="rb-state-view">
            <h3>Nothing due today</h3>
            <p>
              Nice — every card is resting. The next {nextDueCount} item(s) come back in {nextDueIn}{' '}
              day{nextDueIn > 1 ? 's' : ''}.
            </p>
            {returnControl}
          </div>
          <ScheduleSummary summary={summary} />
        </>
      )}

      {items.length > 0 && due.length > 0 && graded >= due.length && (
        <>
          <div className="rb-state-view">
            <h3>Session complete</h3>
            <p>All {due.length} of today’s cards reviewed. Come back tomorrow for the next set.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setGraded(0)
                setRevealed(false)
              }}
            >
              Play Again
            </button>
            {returnControl}
          </div>
          <ScheduleSummary summary={summary} />
        </>
      )}

      {items.length > 0 && due.length > 0 && graded < due.length && (
        <>
          <p className="rb-progress mono">
            Card {graded + 1} of {due.length} · {remainingDue} due
          </p>
          <div className="rb-card">
            <p className="rb-prompt" lang="zh">
              {due[graded].prompt}
            </p>
            {revealed ? (
              <>
                <div className="rb-answer">
                  <p className="rb-pinyin">{due[graded].pinyin}</p>
                  <p className="rb-meaning">{due[graded].meaning}</p>
                </div>
                <div className="rb-actions">
                  <button type="button" className="btn btn-primary" onClick={grade}>
                    Remembered
                  </button>
                  <button type="button" className="btn btn-outline" onClick={grade}>
                    Still learning
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="rb-hint">Think of the reading and meaning, then reveal.</p>
                <button type="button" className="rb-reveal-btn" onClick={() => setRevealed(true)}>
                  Tap to reveal
                </button>
              </>
            )}
          </div>
          <ScheduleSummary summary={summary} />
          {returnControl}
        </>
      )}
    </Shell>
  )
}

/** The mockup's schedule panel: totals, then per-stage per-day upcoming rows. */
function ScheduleSummary({ summary }: { summary: ReviewBookScheduleSummary }) {
  return (
    <section className="rb-summary" aria-label="Schedule">
      <h3>Schedule</h3>
      <dl>
        <dt>Total in book</dt>
        <dd>{summary.total}</dd>
        <dt>Due today</dt>
        <dd>{summary.dueToday}</dd>
        {summary.stages.map(({ stage, upcoming }) => (
          <div className="rb-stage-group" key={stage}>
            <div className="rb-stage">{stage}-day stage</div>
            {upcoming.length === 0 ? (
              <>
                <dt>upcoming</dt>
                <dd>none</dd>
              </>
            ) : (
              upcoming.map(({ day, count }) => (
                <Fragment key={day}>
                  <dt>
                    due in {day} day{day > 1 ? 's' : ''}
                  </dt>
                  <dd>{count}</dd>
                </Fragment>
              ))
            )}
          </div>
        ))}
      </dl>
    </section>
  )
}
