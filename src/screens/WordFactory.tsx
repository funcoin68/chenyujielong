import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchSessionOutcome } from '../auth/sessionClient'
import {
  WORD_FACTORY_QUESTIONS_PER_RUN,
  appendCandidate,
  buildWordFactoryRun,
  canSubmit,
  clearAnswer,
  createAnswer,
  isCorrectAnswer,
  targetLengthOf,
  undoAnswer,
  validateWordFactorySet,
  type WordFactoryFixture,
} from '../lib/wordFactory'
import { speakChinese } from '../quest/speech'
import { fetchWordFactorySet, saveWordFactoryResult } from '../quest/wordFactoryClient'
import { Modal } from '../ui/Modal'
import './WordFactory.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'boot' | 'loading' | 'playing' | 'error' | 'over'

const ADVANCE_MS = 10000

/**
 * CYJ-96 — Word Factory 组词工厂 10-question run. Each question shows the
 * English meaning, character length, and a pre-filled first answer slot. One
 * scored attempt per question locks the answer, reveals Next question / See
 * results, and finishing Q10 shows the correct-out-of-10 result with Play
 * Again / Return to Game Plaza. Embedded exits go through a two-step End Game
 * confirmation (CYJ-74 PinyinPop pattern) — quitting persists nothing.
 *
 * CYJ-100 — session-gated backend wiring (PinyinPop.tsx precedent):
 * signed-out learners play the local 10-question fixture draw with zero
 * /word-factory/* calls (AC #1); signed-in learners fetch GET /next-set,
 * grade per-question locally (the backend exposes only next-set + result),
 * and save the finished run once to POST /result with XP awarded server-side
 * (AC #2–#5). Load/save/session failures show a visible error + Retry and
 * never substitute mock data or report a failed save as complete (AC #7).
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> so the
 * landing page keeps a single <main> landmark, and wires End Game / Return
 * to Game Plaza to `onExit` (CYJ-61 PinyinPop pattern).
 */
export default function WordFactory({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('boot')
  const [questions, setQuestions] = useState<WordFactoryFixture[]>([])
  const [questionIndex, setQuestionIndex] = useState(0)
  const [answer, setAnswer] = useState<string[]>([])
  const [correctCount, setCorrectCount] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [saveError, setSaveError] = useState('')
  const [xpAwarded, setXpAwarded] = useState<number | null>(null)
  // Bumping retryCount re-runs the mount session lookup (the error Retry).
  const [retryCount, setRetryCount] = useState(0)
  // CYJ-98 / CYJ-102 / CYJ-103: pending 10s auto-advance after a correct answer; opening
  // End Game freezes it and Keep playing re-arms it (CharQuest convention).
  const advanceTimerRef = useRef<number | null>(null)
  // CYJ-111: 1s interval ticking the visible countdown that mirrors the
  // pending auto-advance; armed and cleared alongside advanceTimerRef.
  const advanceIntervalRef = useRef<number | null>(null)
  // Seconds left on the pending auto-advance (null when none is armed).
  const [advanceLeft, setAdvanceLeft] = useState<number | null>(null)
  // Latches on advance and stays held until the next submit / playAgain so a
  // same-tick double click (or a queued timer) cannot advance twice.
  const advancingRef = useRef(false)
  // CYJ-100: per-question word → 'y'|'n' record for the one-shot batch save.
  const outcomesRef = useRef<Record<string, 'y' | 'n'>>({})
  // Exactly one result-save per finished signed-in round; reset per round.
  const saveFiredRef = useRef(false)
  // An in-flight next-set request dedupes repeat activations.
  const inFlightRef = useRef(false)

  const currentQuestion = questions[questionIndex]
  const word = currentQuestion?.word ?? ''
  const meaning = currentQuestion?.meaning ?? ''
  const candidates = currentQuestion?.candidates ?? []
  const length = currentQuestion ? targetLengthOf(word) : 0
  const full = answer.length >= length
  const editable = phase === 'playing' && feedback === 'idle' && !confirmEndOpen
  const isLastQuestion = questionIndex + 1 >= WORD_FACTORY_QUESTIONS_PER_RUN

  const clearAdvanceTimer = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
    if (advanceIntervalRef.current !== null) {
      window.clearInterval(advanceIntervalRef.current)
      advanceIntervalRef.current = null
    }
    // CYJ-111: the visible countdown dies with the timer so it always mirrors
    // the armed delay (End Game freeze, advance, unmount-adjacent resets).
    setAdvanceLeft(null)
  }

  const advance = useCallback(() => {
    if (advancingRef.current) return
    advancingRef.current = true
    clearAdvanceTimer()
    if (isLastQuestion) {
      setPhase('over')
    } else {
      const nextQuestion = questions[questionIndex + 1]
      setQuestionIndex((i) => i + 1)
      setAnswer(createAnswer(nextQuestion.word))
      setFeedback('idle')
    }
  }, [isLastQuestion, questionIndex, questions])

  // CYJ-111: one helper owns both the 10s advance timeout and its 1s countdown
  // interval so the visible countdown can never drift from the armed delay.
  const armAdvance = () => {
    clearAdvanceTimer()
    setAdvanceLeft(ADVANCE_MS / 1000)
    advanceIntervalRef.current = window.setInterval(() => {
      setAdvanceLeft((n) => (n === null ? null : Math.max(0, n - 1)))
    }, 1000)
    advanceTimerRef.current = window.setTimeout(advance, ADVANCE_MS)
  }

  // CYJ-98: a route change or modal close mid-delay must not fire setState on
  // an unmounted tree.
  useEffect(
    () => () => {
      if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current)
      if (advanceIntervalRef.current !== null) window.clearInterval(advanceIntervalRef.current)
    },
    [],
  )

  const beginRound = useCallback((fresh: WordFactoryFixture[]) => {
    clearAdvanceTimer()
    advancingRef.current = false
    outcomesRef.current = {}
    saveFiredRef.current = false
    setQuestions(fresh)
    setQuestionIndex(0)
    setAnswer(createAnswer(fresh[0].word))
    setCorrectCount(0)
    setFeedback('idle')
    setSaveState('idle')
    setSaveError('')
    setXpAwarded(null)
    setConfirmEndOpen(false)
    setPhase('playing')
  }, [])

  const startGuestRound = useCallback(() => {
    if (inFlightRef.current) return
    try {
      beginRound(validateWordFactorySet(buildWordFactoryRun()))
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not start a Word Factory run.')
      setPhase('error')
    }
  }, [beginRound])

  const loadSignedInRound = useCallback(() => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setPhase('loading')
    void fetchWordFactorySet().then((result) => {
      inFlightRef.current = false
      if (result.kind === 'ok') {
        beginRound(result.questions)
      } else {
        setErrorMessage(
          result.kind === 'unauthorized'
            ? 'Your session has expired — sign in again, then retry.'
            : result.message,
        )
        setPhase('error')
      }
    })
  }, [beginRound])

  // Mount + retry: resolve the session tri-state first — a lookup error is a
  // visible retry, never a mis-route into the guest deck (rule 12).
  useEffect(() => {
    let cancelled = false
    inFlightRef.current = false
    clearAdvanceTimer()
    setPhase('boot')
    setErrorMessage('')
    void fetchSessionOutcome().then((outcome) => {
      if (cancelled) return
      if (outcome.kind === 'error') {
        setErrorMessage("Couldn't reach the game server. Check your connection, then retry.")
        setPhase('error')
        return
      }
      const isSignedIn = outcome.kind === 'signed-in'
      setSignedIn(isSignedIn)
      if (isSignedIn) loadSignedInRound()
      else startGuestRound()
    })
    return () => {
      cancelled = true
    }
  }, [retryCount, loadSignedInRound, startGuestRound])

  const pick = (char: string) => {
    if (!editable) return
    setAnswer((prev) => appendCandidate(prev, char, length))
  }

  const undo = () => {
    if (!editable) return
    setAnswer((prev) => undoAnswer(prev))
  }

  const clear = () => {
    if (!editable) return
    setAnswer(clearAnswer(word))
  }

  const submit = () => {
    if (!editable || !canSubmit(answer, length)) return
    advancingRef.current = false
    const correct = isCorrectAnswer(answer, word)
    outcomesRef.current = { ...outcomesRef.current, [word]: correct ? 'y' : 'n' }
    if (correct) setCorrectCount((n) => n + 1)
    setFeedback(correct ? 'correct' : 'incorrect')
    // CYJ-102 / CYJ-103: correct answers auto-advance after 10s; wrong answers hold for
    // manual review with no timer.
    if (correct) armAdvance()
  }

  const next = () => {
    if (phase !== 'playing' || feedback === 'idle' || confirmEndOpen || advancingRef.current) return
    advance()
  }

  const playAgain = () => {
    clearAdvanceTimer()
    advancingRef.current = false
    saveFiredRef.current = false
    setConfirmEndOpen(false)
    if (signedIn) loadSignedInRound()
    else startGuestRound()
  }

  const openEndConfirm = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(true)
  }

  const cancelEnd = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(false)
    if (phase === 'playing' && feedback === 'correct') {
      armAdvance()
    }
  }

  const confirmEnd = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(false)
    onExit?.()
  }

  // One batch save after Q10 (the backend has no per-question endpoint).
  // Only a 2xx flips saveState to 'saved'; Retry save re-submits the same
  // recorded outcomes (server dedupes XP via 23505).
  const saveRound = useCallback(() => {
    setSaveState('saving')
    setSaveError('')
    void saveWordFactoryResult({
      timestamp: new Date().toISOString(),
      result: { ...outcomesRef.current },
      score: `${correctCount}/${WORD_FACTORY_QUESTIONS_PER_RUN}`,
    }).then((result) => {
      if (result.kind === 'ok') {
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
  }, [correctCount])

  useEffect(() => {
    if (phase !== 'over' || !signedIn || saveFiredRef.current) return
    saveFiredRef.current = true
    saveRound()
  }, [phase, signedIn, saveRound])

  const Shell = embedded ? 'div' : 'main'

  // CYJ-102 (CYJ-57/PinyinPop pattern): click-only pronunciation of the target
  // word alongside either feedback state; re-click replays via cancel+speak.
  const speakButton = (
    <button
      type="button"
      className="wf-speak"
      aria-label="Hear it pronounced"
      onClick={() => speakChinese(word)}
    >
      <svg
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M11 5 6.5 9H3v6h3.5L11 19V5z" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M18.5 5.5a9.5 9.5 0 0 1 0 13" />
      </svg>
    </button>
  )

  return (
    <Shell className="wf">
      {!embedded && (
        <header className="wf-topbar">
          <Link to="/" className="btn btn-outline">
            ← Plaza
          </Link>
          <h1 className="wf-title">
            Word Factory <span lang="zh">组词工厂</span>
          </h1>
        </header>
      )}

      {phase === 'boot' && (
        <p className="wf-status" role="status">
          Getting your game ready…
        </p>
      )}
      {phase === 'loading' && (
        <p className="wf-status" role="status">
          Picking your words…
        </p>
      )}

      {phase === 'error' && (
        <div className="wf-panel">
          <p className="wf-error" role="alert">
            {errorMessage}
          </p>
          <button type="button" onClick={() => setRetryCount((c) => c + 1)} className="btn btn-primary">
            Retry
          </button>
        </div>
      )}

      {phase === 'playing' && currentQuestion && (
        <>
          <p className="wf-progress">
            Question {questionIndex + 1} of {WORD_FACTORY_QUESTIONS_PER_RUN}
          </p>

          <div className="wf-prompt">
            <p className="wf-meaning">
              Meaning: <strong>{meaning}</strong>
            </p>
            <span className="wf-length">{length} characters</span>
          </div>

          <ol className="wf-slots" aria-label="Answer slots">
            {Array.from({ length }, (_, i) => {
              const char = answer[i] ?? ''
              return (
                <li
                  key={i}
                  className={[
                    'wf-slot',
                    char ? 'wf-slot--filled' : '',
                    i === 0 ? 'wf-slot--prefilled' : '',
                    // CYJ-111: filled tiles take the outcome color after submit.
                    char && feedback === 'correct' ? 'wf-slot--correct' : '',
                    char && feedback === 'incorrect' ? 'wf-slot--incorrect' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-label={
                    char
                      ? `Character ${i + 1}: ${char}${i === 0 ? ' (pre-filled)' : ''}`
                      : `Character ${i + 1}: empty`
                  }
                >
                  {char}
                </li>
              )
            })}
          </ol>

          <div className="wf-bank" role="group" aria-label="Candidate characters">
            {candidates.map((char) => (
              <button
                key={char}
                type="button"
                className="wf-candidate"
                onClick={() => pick(char)}
                disabled={!editable || full}
                lang="zh"
              >
                {char}
              </button>
            ))}
          </div>

          <div className="wf-controls">
            <button
              type="button"
              className="btn btn-outline"
              onClick={undo}
              disabled={!editable || answer.length <= 1}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={clear}
              disabled={!editable || answer.length <= 1}
            >
              Clear
            </button>
            {feedback === 'idle' ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={submit}
                disabled={!editable || !canSubmit(answer, length)}
              >
                Submit
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={next}>
                {isLastQuestion ? 'See results' : 'Next question'}
              </button>
            )}
          </div>

          {feedback === 'correct' && (
            <div className="wf-feedback wf-feedback--ok" role="status">
              {speakButton}
              {/* CYJ-111: animated success checkmark (draw-in keyframes in
                  WordFactory.css; reduced motion is clamped globally in
                  index.css, so no new media query is needed). */}
              <span className="wf-check" aria-hidden="true">
                <svg
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  viewBox="0 0 24 24"
                >
                  <circle className="wf-check-circle" cx={12} cy={12} r={10} />
                  <path className="wf-check-mark" d="m8 12.5 2.7 2.7L16 9.5" />
                </svg>
              </span>
              <span>
                Correct! <span lang="zh">{word}</span> means {meaning}.
              </span>
              {/* CYJ-111: visible countdown + progress bar for the CYJ-103 10s
                  auto-advance, inside the existing single role="status" region. */}
              {advanceLeft !== null && (
                <div className="wf-countdown">
                  <span>
                    {isLastQuestion ? 'See results' : 'Next question'} in {advanceLeft}s
                  </span>
                  <div className="wf-countdown-bar" aria-hidden="true">
                    <div
                      className="wf-countdown-fill"
                      style={{ width: `${(advanceLeft / (ADVANCE_MS / 1000)) * 100}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
          {feedback === 'incorrect' && (
            <div className="wf-feedback wf-feedback--bad" role="alert">
              {speakButton}
              <span>
                Not quite — {answer.join('')} isn't {meaning}. The answer is <span lang="zh">{word}</span>.
              </span>
            </div>
          )}
        </>
      )}

      {phase === 'over' && (
        <div className="wf-results">
          <p className="wf-results-kicker">Run complete!</p>
          <p className="wf-score" aria-label={`Score ${correctCount} of ${WORD_FACTORY_QUESTIONS_PER_RUN}`}>
            {correctCount} / {WORD_FACTORY_QUESTIONS_PER_RUN}
          </p>
          <p className="wf-results-line">
            {correctCount} of {WORD_FACTORY_QUESTIONS_PER_RUN} correct
          </p>
          {saveState === 'saving' && (
            <p className="wf-status" role="status">
              Saving your results…
            </p>
          )}
          {saveState === 'saved' && (
            <p className="wf-save-status" role="status">
              Results saved{xpAwarded !== null ? ` · +${xpAwarded} XP` : ''}
            </p>
          )}
          {saveState === 'failed' && (
            <div className="wf-save-error">
              <p className="wf-error" role="alert">
                {saveError}
              </p>
              <button type="button" onClick={() => saveRound()} className="btn btn-outline">
                Retry save
              </button>
            </div>
          )}
          <div className="wf-actions">
            <button type="button" className="btn btn-primary" onClick={playAgain}>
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

      {/* CYJ-62/CYJ-91 (PinyinPop precedent): End Game sits below the play
          area in every phase except 'over' (boot, loading, error, playing) so
          the locked GamePlaza modal can never trap a learner on a load error
          (CYJ-131: the completion view renders exactly Play Again + Return
          to Game Plaza). Confirming exits via onExit without ever entering
          phase 'over', so the save effect cannot fire (nothing persists). */}
      {embedded && onExit && phase !== 'over' && (
        <div className="wf-end">
          <button
            type="button"
            onClick={openEndConfirm}
            className="btn btn-outline"
          >
            End Game
          </button>
        </div>
      )}

      {/* CYJ-96: mirrors the CYJ-74 Pinyin Pop confirmation — Cancel (or the
          dialog's own ✕/Esc/backdrop) only clears confirmEndOpen; confirming
          exits via onExit without ever entering phase 'over'. */}
      {embedded && onExit && (
        <Modal open={confirmEndOpen} onClose={cancelEnd} title="End this game?">
          <p>Ending now discards this run — your answers and score so far won't be saved.</p>
          <div className="wf-actions">
            <button type="button" onClick={cancelEnd} className="btn btn-outline">
              Keep playing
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
