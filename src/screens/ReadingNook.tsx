import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { startGoogleSignIn, navigateTo } from '../auth/authStart'
import { saveOauthState } from '../auth/oauthState'
import { fetchSessionOutcome } from '../auth/sessionClient'
import { FUNCTIONS_URL } from '../config'
import type { ReadingStory } from '../lib/readingNook'
import {
  clearPendingReadingNookSave,
  fetchReadingStory,
  readPendingReadingNookSave,
  saveReadingNookResult,
  writePendingReadingNookSave,
  type SaveReadingNookResultPayload,
} from '../quest/readingNookClient'
import { Modal } from '../ui/Modal'
import './ReadingNook.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'boot' | 'guest' | 'intro' | 'loading' | 'playing' | 'over' | 'error'

/**
 * CYJ-109 / CYJ-127 — Reading Nook 阅读小书屋. A real backed quest on the
 * Dictation Pro model: the boot resolves the session tri-state (guests get
 * a visible sign-in panel — AC #4 bans the old fixture deck), signed-in
 * learners fetch a tier-matched story from GET /reading-nook/story (tier
 * resolved server-side from their XP), answer its 2–6 questions one at a
 * time with the passage above every question, and finishing the last
 * question saves ONE result row via POST /reading-nook/result so XP,
 * daily_quest_stats, and the weekly card all pick the round up. An
 * incorrect answer immediately reveals the correct one; the results screen
 * shows the score, an answer review, and the save state (saving / saved /
 * failed-with-retry); a reload mid-finalization resumes from a
 * sessionStorage checkpoint and re-submits (the server dedupes XP via the
 * partial first-award index). No src/mock/data.ts, no local fallback deck.
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> so the
 * landing page keeps a single <main> landmark, and wires Return to Game
 * Plaza / End Game to `onExit` (CYJ-104 DictationPro contract).
 */
export default function ReadingNook({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('boot')
  const [story, setStory] = useState<ReadingStory | null>(null)
  const [questionIndex, setQuestionIndex] = useState(0)
  // Chosen option index per question, appended in answer order; reset per round.
  const [answers, setAnswers] = useState<number[]>([])
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [correctCount, setCorrectCount] = useState(0)
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [signInFailed, setSignInFailed] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [saveError, setSaveError] = useState('')
  const [xpAwarded, setXpAwarded] = useState<number | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const inFlightRef = useRef(false)
  const sessionRef = useRef<'unknown' | 'signed-out' | 'signed-in'>('unknown')
  // Exactly one result-save per finished signed-in round; reset per round.
  const saveFiredRef = useRef(false)

  const questionCount = story?.questions.length ?? 0
  const currentQuestion = story?.questions[questionIndex]
  const answered = feedback !== 'idle'
  const isLastQuestion = questionIndex + 1 >= questionCount

  const beginSession = useCallback((fresh: ReadingStory) => {
    saveFiredRef.current = false
    setStory(fresh)
    setQuestionIndex(0)
    setAnswers([])
    setCorrectCount(0)
    setFeedback('idle')
    setSaveState('idle')
    setSaveError('')
    setXpAwarded(null)
    setConfirmEndOpen(false)
    setPhase('playing')
  }, [])

  // A completed round whose save never reached a 2xx resumes finalization
  // instead of drawing a new story; the review needs the story, which the
  // checkpoint does not carry, so the restored view shows score + save state.
  const restoreFinishedRound = useCallback((pending: SaveReadingNookResultPayload) => {
    saveFiredRef.current = false
    setStory(null)
    setQuestionIndex(0)
    setAnswers([])
    setCorrectCount(Object.values(pending.result).filter((outcome) => outcome === 'y').length)
    setFeedback('idle')
    setSaveState('idle')
    setSaveError('')
    setXpAwarded(null)
    setConfirmEndOpen(false)
    setPhase('over')
  }, [])

  const loadStory = useCallback(() => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setPhase('loading')
    void fetchReadingStory().then((result) => {
      inFlightRef.current = false
      if (result.kind === 'ok') {
        beginSession(result.story)
      } else {
        setErrorMessage(
          result.kind === 'unauthorized'
            ? 'Your session has expired — sign in again, then retry.'
            : result.message,
        )
        setPhase('error')
      }
    })
  }, [beginSession])

  // Mount + retry: resolve the session tri-state first — a lookup error is a
  // visible retry, never a silent fallback into fixture content (rule 12);
  // guests get the sign-in panel, signed-in learners the intro.
  useEffect(() => {
    let cancelled = false
    inFlightRef.current = false
    setPhase('boot')
    setErrorMessage('')
    void fetchSessionOutcome().then((outcome) => {
      if (cancelled) return
      if (outcome.kind === 'error') {
        sessionRef.current = 'unknown'
        setErrorMessage("Couldn't reach the game server. Check your connection, then retry.")
        setPhase('error')
        return
      }
      if (outcome.kind === 'signed-out') {
        sessionRef.current = 'signed-out'
        setPhase('guest')
        return
      }
      sessionRef.current = 'signed-in'
      const pending = readPendingReadingNookSave()
      if (pending) {
        restoreFinishedRound(pending)
      } else {
        setPhase('intro')
      }
    })
    return () => {
      cancelled = true
    }
  }, [retryCount, restoreFinishedRound])

  const signIn = async () => {
    if (!FUNCTIONS_URL) return
    setSignInFailed(false)
    try {
      const redirect = await startGoogleSignIn(FUNCTIONS_URL)
      const state = new URL(redirect).searchParams.get('state')
      if (state) {
        try {
          saveOauthState(state)
        } catch (err) {
          console.warn('ReadingNook: could not persist oauth state, using cookie flow only', err)
        }
      }
      navigateTo(redirect)
    } catch (err) {
      console.warn('ReadingNook: auth start failed', err)
      setSignInFailed(true)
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

  const buildPayload = useCallback((): SaveReadingNookResultPayload | null => {
    if (!story) return null
    const result: Record<string, 'y' | 'n'> = {}
    story.questions.forEach((question, i) => {
      result[`q${i + 1}`] = answers[i] === question.correctIndex ? 'y' : 'n'
    })
    return {
      story_id: story.id,
      timestamp: new Date().toISOString(),
      result,
      score: `${correctCount}/${questionCount}`,
    }
  }, [story, answers, correctCount, questionCount])

  // One atomic save after the last question (End Game never enters 'over').
  // Only a 2xx clears the checkpoint and marks saved; Retry re-submits the
  // same outcomes and the server dedupes XP via the 23505 path.
  const saveRound = useCallback(() => {
    const payload = buildPayload()
    if (!payload) return
    setSaveState('saving')
    setSaveError('')
    void saveReadingNookResult(payload).then((result) => {
      if (result.kind === 'ok') {
        clearPendingReadingNookSave()
        setSaveState('saved')
        setXpAwarded(result.xpAwarded ?? null)
        return
      }
      setSaveState('failed')
      setSaveError(
        result.kind === 'unauthorized'
          ? 'Your session has expired — sign in again, then retry.'
          : result.message,
      )
    })
  }, [buildPayload])

  useEffect(() => {
    if (phase !== 'over' || sessionRef.current !== 'signed-in' || saveFiredRef.current) return
    const payload = buildPayload()
    if (!payload) return
    saveFiredRef.current = true
    writePendingReadingNookSave(payload)
    saveRound()
  }, [phase, buildPayload, saveRound])

  const readAgain = () => {
    if (inFlightRef.current) return
    clearPendingReadingNookSave()
    setConfirmEndOpen(false)
    loadStory()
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

      {phase === 'boot' && (
        <p className="rn-status" role="status">
          Getting your story ready…
        </p>
      )}

      {phase === 'guest' && (
        <div className="rn-panel">
          <p className="rn-intro-kicker">Sign in to read stories and earn XP.</p>
          <p className="rn-intro-line">
            Reading Nook picks a story matched to your level, and finished rounds count toward your
            weekly progress.
          </p>
          {FUNCTIONS_URL ? (
            <button type="button" className="btn btn-primary" onClick={() => void signIn()}>
              Sign in with Google
            </button>
          ) : (
            <p className="rn-intro-line">Sign-in is not configured in this environment.</p>
          )}
          {signInFailed && (
            <p className="rn-error" role="alert">
              Could not start sign-in — check your connection, then retry.
            </p>
          )}
        </div>
      )}

      {phase === 'intro' && (
        <div className="rn-intro">
          <p className="rn-intro-kicker">Read a short story, then answer the questions about it.</p>
          <p className="rn-intro-line">
            Pick one of four answers per question — the story stays right above the questions the
            whole time. Your story matches your level, so it grows with you.
          </p>
          <button type="button" className="btn btn-primary" onClick={loadStory}>
            Start reading
          </button>
        </div>
      )}

      {phase === 'loading' && (
        <p className="rn-status" role="status">
          Picking your story…
        </p>
      )}

      {phase === 'error' && (
        <div className="rn-panel">
          <p className="rn-error" role="alert">
            {errorMessage}
          </p>
          <button type="button" onClick={() => setRetryCount((c) => c + 1)} className="btn btn-primary">
            Retry
          </button>
        </div>
      )}

      {phase === 'playing' && story && currentQuestion && (
        <>
          {/* The passage renders FIRST, directly above the question and
              every feedback state — the learner never navigates back to a
              reading screen. */}
          <section className="rn-passage" aria-label="Passage">
            <h3 className="rn-passage-title" lang="zh">
              {story.title}
            </h3>
            <p className="rn-passage-text" lang="zh">
              {story.body}
            </p>
          </section>

          <section className="rn-question">
            <p className="rn-progress">
              Question {questionIndex + 1} of {questionCount}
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

      {phase === 'over' && (
        <div className="rn-results">
          <p className="rn-results-kicker">Reading complete!</p>
          <p
            className="rn-score"
            aria-label={`Score ${correctCount} of ${questionCount}`}
          >
            {correctCount} / {questionCount}
          </p>
          {sessionRef.current === 'signed-in' && saveState === 'saving' && (
            <p className="rn-status" role="status">
              Saving your results…
            </p>
          )}
          {sessionRef.current === 'signed-in' && saveState === 'saved' && (
            <p className="rn-save-status" role="status">
              Results saved{xpAwarded !== null ? ` · +${xpAwarded} XP` : ''}
            </p>
          )}
          {sessionRef.current === 'signed-in' && saveState === 'failed' && (
            <div className="rn-save-error">
              <p className="rn-error" role="alert">
                {saveError}
              </p>
              <button type="button" onClick={() => saveRound()} className="btn btn-outline">
                Retry save
              </button>
            </div>
          )}
          {story && (
            <ol className="rn-review" aria-label="Answer review">
              {story.questions.map((question, i) => {
                const chosen = answers[i]
                const correct = chosen === question.correctIndex
                return (
                  <li
                    key={`${story.id}-${i}`}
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
          )}
          <div className="rn-actions">
            {/* Full reset + a fresh tier-matched story, straight into a new round. */}
            <button type="button" className="btn btn-primary" onClick={readAgain}>
              Play Again
            </button>
            {embedded && onExit ? (
              <button type="button" className="btn btn-outline" onClick={onExit}>
                Return to Game Plaza
              </button>
            ) : (
              <Link to="/" className="btn btn-outline">
                Return to Game Plaza
              </Link>
            )}
          </div>
        </div>
      )}

      {/* End Game sits in every phase except 'over' so a locked GamePlaza
          modal can never trap a learner (CYJ-131: the completion view renders
          exactly Play Again + Return to Game Plaza); confirming exits via
          onExit without persisting anything (CYJ-104 DictationPro
          precedent). */}
      {embedded && onExit && phase !== 'over' && (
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
