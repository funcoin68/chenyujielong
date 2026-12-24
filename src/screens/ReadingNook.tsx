import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  READING_NOOK_QUESTIONS_PER_SET,
  pickReadingSet,
  type ReadingSet,
} from '../lib/readingNook'
import { Modal } from '../ui/Modal'
import './ReadingNook.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'intro' | 'playing' | 'over' | 'error'

/**
 * CYJ-109 — Reading Nook 阅读小书屋. A fully local reading-comprehension mock:
 * Start reading randomly picks ONE of three local passage sets (fixed for the
 * session), then the learner answers three questions one at a time with the
 * passage rendered above every question and feedback state. An incorrect
 * answer immediately reveals the correct one; the learner advances manually.
 * Finishing Q3 shows the x/3 score with an answer review. Read again resets
 * and re-picks a set. Zero network, storage, speech, XP, or auth (AC #8) —
 * the only randomness is the injectable pick in src/lib/readingNook.ts.
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> so the
 * landing page keeps a single <main> landmark, and wires Back to Game Plaza /
 * End Game to `onExit` (CYJ-104 DictationPro contract).
 */
export default function ReadingNook({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('intro')
  const [readingSet, setReadingSet] = useState<ReadingSet | null>(null)
  const [questionIndex, setQuestionIndex] = useState(0)
  // Chosen option index per question, appended in answer order; reset per session.
  const [answers, setAnswers] = useState<number[]>([])
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [correctCount, setCorrectCount] = useState(0)
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const currentQuestion = readingSet?.questions[questionIndex]
  const answered = feedback !== 'idle'
  const isLastQuestion = questionIndex + 1 >= READING_NOOK_QUESTIONS_PER_SET

  const beginSession = () => {
    try {
      setReadingSet(pickReadingSet())
      setQuestionIndex(0)
      setAnswers([])
      setCorrectCount(0)
      setFeedback('idle')
      setConfirmEndOpen(false)
      setErrorMessage('')
      setPhase('playing')
    } catch (err) {
      // A malformed fixture is a loud dev-visible failure, never a silent
      // half-session (rule 12); the shipped deck validates in unit tests.
      setErrorMessage(err instanceof Error ? err.message : 'Could not start a Reading Nook session.')
      setPhase('error')
    }
  }

  const choose = (index: number) => {
    if (phase !== 'playing' || !currentQuestion || answered || confirmEndOpen) return
    const correct = index === currentQuestion.correctIndex
    setAnswers((prev) => [...prev, index])
    if (correct) setCorrectCount((n) => n + 1)
    setFeedback(correct ? 'correct' : 'incorrect')
  }

  const next = () => {
    if (phase !== 'playing' || !answered || confirmEndOpen) return
    if (isLastQuestion) {
      setPhase('over')
    } else {
      setQuestionIndex((i) => i + 1)
      setFeedback('idle')
    }
  }

  const confirmEnd = () => {
    setConfirmEndOpen(false)
    onExit?.()
  }

  const Shell = embedded ? 'div' : 'main'

  return (
    <Shell className="rn">
      {!embedded && (
        <header className="rn-topbar">
          <Link to="/" className="btn btn-outline">
            ← Plaza
          </Link>
          <h1 className="rn-title">
            Reading Nook <span lang="zh">阅读小书屋</span>
          </h1>
        </header>
      )}

      {phase === 'intro' && (
        <div className="rn-intro">
          <p className="rn-intro-kicker">Read a short passage, then answer three questions about it.</p>
          <p className="rn-intro-line">
            Pick one of four answers per question — the passage stays right above the questions the whole time.
          </p>
          <button type="button" className="btn btn-primary" onClick={beginSession}>
            Start reading
          </button>
        </div>
      )}

      {phase === 'error' && (
        <div className="rn-panel">
          <p className="rn-error" role="alert">
            {errorMessage}
          </p>
          <button type="button" onClick={() => setPhase('intro')} className="btn btn-primary">
            Back
          </button>
        </div>
      )}

      {phase === 'playing' && readingSet && currentQuestion && (
        <>
          {/* AC #4: the passage renders FIRST, directly above the question and
              every feedback state — the learner never navigates back to a
              reading screen. */}
          <section className="rn-passage" aria-label="Passage">
            <h3 className="rn-passage-title" lang="zh">
              {readingSet.title}
            </h3>
            <p className="rn-passage-text" lang="zh">
              {readingSet.passage}
            </p>
          </section>

          <section className="rn-question">
            <p className="rn-progress">
              Question {questionIndex + 1} of {READING_NOOK_QUESTIONS_PER_SET}
            </p>
            <p className="rn-prompt" lang="zh">
              {currentQuestion.prompt}
            </p>
            <div className="rn-options" role="group" aria-label="Answer choices">
              {currentQuestion.options.map((option, i) => {
                const picked = answers[questionIndex] === i
                const isCorrect = i === currentQuestion.correctIndex
                return (
                  <button
                    key={i}
                    type="button"
                    lang="zh"
                    className={[
                      'rn-option',
                      answered && isCorrect ? 'rn-option--correct' : '',
                      answered && picked && !isCorrect ? 'rn-option--wrong' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => choose(i)}
                    disabled={answered}
                    aria-label={
                      answered && isCorrect
                        ? `${option} (correct answer)`
                        : answered && picked
                          ? `${option} (your answer)`
                          : undefined
                    }
                  >
                    {option}
                  </button>
                )
              })}
            </div>

            {feedback === 'correct' && (
              <div className="rn-feedback rn-feedback--ok" role="status">
                Correct!
              </div>
            )}
            {feedback === 'incorrect' && (
              <div className="rn-feedback rn-feedback--bad" role="alert">
                Not quite — the answer is{' '}
                <span lang="zh">{currentQuestion.options[currentQuestion.correctIndex]}</span>.
              </div>
            )}

            {answered && (
              <div className="rn-controls">
                <button type="button" className="btn btn-primary" onClick={next}>
                  {isLastQuestion ? 'See results' : 'Next question'}
                </button>
              </div>
            )}
          </section>
        </>
      )}

      {phase === 'over' && readingSet && (
        <div className="rn-results">
          <p className="rn-results-kicker">Reading complete!</p>
          <p
            className="rn-score"
            aria-label={`Score ${correctCount} of ${READING_NOOK_QUESTIONS_PER_SET}`}
          >
            {correctCount} / {READING_NOOK_QUESTIONS_PER_SET}
          </p>
          <ol className="rn-review" aria-label="Answer review">
            {readingSet.questions.map((question, i) => {
              const chosen = answers[i]
              const correct = chosen === question.correctIndex
              return (
                <li
                  key={`${readingSet.id}-${i}`}
                  className={`rn-review-item ${correct ? 'rn-review-item--ok' : 'rn-review-item--miss'}`}
                >
                  <p className="rn-review-prompt" lang="zh">
                    {question.prompt}
                  </p>
                  <p className="rn-review-answer">
                    {correct ? '✓ ' : '✗ '}
                    <span lang="zh">{question.options[chosen]}</span>
                    {!correct && (
                      <>
                        {' '}
                        — the answer is <span lang="zh">{question.options[question.correctIndex]}</span>
                      </>
                    )}
                  </p>
                </li>
              )
            })}
          </ol>
          <div className="rn-actions">
            {/* AC #6: full reset + a fresh random set, straight into a new session. */}
            <button type="button" className="btn btn-primary" onClick={beginSession}>
              Read again
            </button>
            {embedded && onExit ? (
              <button type="button" className="btn btn-outline" onClick={onExit}>
                Back to Game Plaza
              </button>
            ) : (
              <Link to="/" className="btn btn-outline">
                Back to Game Plaza
              </Link>
            )}
          </div>
        </div>
      )}

      {/* End Game sits in EVERY phase so a locked GamePlaza modal can never
          trap a learner; confirming exits via onExit without persisting
          anything (CYJ-104 DictationPro precedent). */}
      {embedded && onExit && (
        <div className="rn-end">
          <button type="button" onClick={() => setConfirmEndOpen(true)} className="btn btn-outline">
            End Game
          </button>
        </div>
      )}

      {embedded && onExit && (
        <Modal open={confirmEndOpen} onClose={() => setConfirmEndOpen(false)} title="End this game?">
          <p>Ending now discards this session — your answers and score won't be saved.</p>
          <div className="rn-actions">
            <button type="button" onClick={() => setConfirmEndOpen(false)} className="btn btn-outline">
              Keep reading
            </button>
            <button type="button" onClick={confirmEnd} className="btn btn-primary">
              End game
            </button>
          </div>
        </Modal>
      )}
    </Shell>
  )
}
