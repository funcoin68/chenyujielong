import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchSessionOutcome } from '../auth/sessionClient'
import {
  DICTATION_ADVANCE_MS,
  DICTATION_DECK,
  DICTATION_QUESTIONS_PER_RUN,
  MAX_WRONG_ATTEMPTS,
  appendCharacter,
  buildDictationRun,
  canSubmitDictation,
  clearSelection,
  isDictationCorrect,
  targetLengthOf,
  undoCharacter,
  type DictationQuestion,
} from '../lib/dictationPro'
import {
  clearPendingDictationSave,
  fetchDictationSet,
  readPendingDictationSave,
  saveDictationResult,
  writePendingDictationSave,
  type SaveDictationResultPayload,
} from '../quest/dictationProClient'
import { speakChinese } from '../quest/speech'
import { Modal } from '../ui/Modal'
import './DictationPro.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'boot' | 'loading' | 'playing' | 'error' | 'over'

/**
 * CYJ-104 / CYJ-105 — Dictation Pro 听写小达人 10-question run. The target word
 * is hidden as a prompt, pronunciation plays ONLY on speaker click, and answer
 * slots start empty. Misses 1–2 clear the slots for a retry without revealing
 * the word; miss 3 reveals the word for manual Next; correct answers
 * auto-advance after 10s. Grading is local (CYJ-105 approved plan).
 *
 * Signed-in learners fetch GET /dictation-pro/next-set and save the finished
 * 10-question run ONCE to POST /dictation-pro/result after Q10; reloading a
 * completed-but-unsaved run restores the results view from a sessionStorage
 * checkpoint and retries the save (server dedupes XP via 23505). Signed-out
 * learners play the local DICTATION_DECK with zero network calls. Every
 * failure shows a visible error + Retry — never a fixture fallback.
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> and routes
 * End Game / Return to Game Plaza to `onExit`; End Game persists nothing.
 */
export default function DictationPro({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('boot')
  const [questions, setQuestions] = useState<DictationQuestion[]>([])
  const [questionIndex, setQuestionIndex] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [wrongAttempts, setWrongAttempts] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [correctCount, setCorrectCount] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [saveError, setSaveError] = useState('')
  const [xpAwarded, setXpAwarded] = useState<number | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const advanceTimerRef = useRef<number | null>(null)
  // Latches on advance so a queued timer + manual Next click cannot skip a question.
  const advancingRef = useRef(false)
  // Per-question final outcome ('y' solved within 3 attempts, 'n' on 3rd miss).
  const outcomesRef = useRef<Record<string, 'y' | 'n'>>({})
  // Exactly one result-save per finished signed-in round; reset per round.
  const saveFiredRef = useRef(false)
  const inFlightRef = useRef(false)

  const currentQuestion = questions[questionIndex]
  const word = currentQuestion?.word ?? ''
  const characters = currentQuestion?.characters ?? []
  const length = targetLengthOf(word)
  const full = selected.length >= length
  // After a 1st/2nd miss the bank stays editable so the learner can re-pick immediately.
  const editable = phase === 'playing' && !revealed && feedback !== 'correct' && !confirmEndOpen
  const isLastQuestion = questionIndex + 1 >= DICTATION_QUESTIONS_PER_RUN

  const clearAdvanceTimer = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
  }

  const advance = useCallback(() => {
    if (advancingRef.current) return
    advancingRef.current = true
    clearAdvanceTimer()
    if (isLastQuestion) {
      setPhase('over')
    } else {
      setQuestionIndex((i) => i + 1)
      setSelected(clearSelection())
      setWrongAttempts(0)
      setRevealed(false)
      setFeedback('idle')
    }
  }, [isLastQuestion])

  useEffect(
    () => () => {
      if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current)
    },
    [],
  )

  const beginRound = useCallback((fresh: DictationQuestion[]) => {
    clearAdvanceTimer()
    advancingRef.current = false
    outcomesRef.current = {}
    saveFiredRef.current = false
    setQuestions(fresh)
    setQuestionIndex(0)
    setSelected(clearSelection())
    setWrongAttempts(0)
    setRevealed(false)
    setCorrectCount(0)
    setFeedback('idle')
    setSaveState('idle')
    setSaveError('')
    setXpAwarded(null)
    setConfirmEndOpen(false)
    setPhase('playing')
  }, [])

  const restoreFinishedRound = useCallback((pending: SaveDictationResultPayload) => {
    clearAdvanceTimer()
    advancingRef.current = false
    outcomesRef.current = { ...pending.result }
    saveFiredRef.current = false
    setQuestions([])
    setQuestionIndex(DICTATION_QUESTIONS_PER_RUN - 1)
    setSelected(clearSelection())
    setWrongAttempts(0)
    setRevealed(false)
    setCorrectCount(Object.values(pending.result).filter((outcome) => outcome === 'y').length)
    setFeedback('idle')
    setSaveState('idle')
    setSaveError('')
    setXpAwarded(null)
    setConfirmEndOpen(false)
    setPhase('over')
  }, [])

  const startGuestRound = useCallback(() => {
    if (inFlightRef.current) return
    try {
      beginRound(buildDictationRun(DICTATION_DECK))
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not start a Dictation Pro run.')
      setPhase('error')
    }
  }, [beginRound])

  const loadSignedInRound = useCallback(() => {
    if (inFlightRef.current) return
    // A completed run whose save never reached a 2xx resumes finalization
    // instead of drawing a new set.
    const pending = readPendingDictationSave()
    if (pending) {
      restoreFinishedRound(pending)
      return
    }
    inFlightRef.current = true
    setPhase('loading')
    void fetchDictationSet().then((result) => {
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
  }, [beginRound, restoreFinishedRound])

  // Mount + retry: resolve the session tri-state first — a lookup error is a
  // visible retry, never a silent fallback into the guest deck (rule 12).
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
    setSelected((prev) => appendCharacter(prev, char, length))
  }

  const undo = () => {
    if (!editable) return
    setSelected((prev) => undoCharacter(prev))
  }

  const clear = () => {
    if (!editable) return
    setSelected(clearSelection())
  }

  const submit = () => {
    if (!editable || !canSubmitDictation(selected, length)) return
    advancingRef.current = false
    if (isDictationCorrect(selected, word)) {
      outcomesRef.current = { ...outcomesRef.current, [word]: 'y' }
      setCorrectCount((n) => n + 1)
      setFeedback('correct')
      advanceTimerRef.current = window.setTimeout(advance, DICTATION_ADVANCE_MS)
    } else {
      const attempts = wrongAttempts + 1
      setWrongAttempts(attempts)
      setSelected(clearSelection())
      setFeedback('incorrect')
      if (attempts >= MAX_WRONG_ATTEMPTS) {
        outcomesRef.current = { ...outcomesRef.current, [word]: 'n' }
        setRevealed(true)
      }
    }
  }

  const next = () => {
    if (phase !== 'playing' || (feedback !== 'correct' && !revealed) || confirmEndOpen || advancingRef.current) return
    advance()
  }

  const playAgain = () => {
    clearAdvanceTimer()
    advancingRef.current = false
    saveFiredRef.current = false
    setConfirmEndOpen(false)
    if (signedIn) {
      clearPendingDictationSave()
      loadSignedInRound()
    } else {
      startGuestRound()
    }
  }

  const openEndConfirm = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(true)
  }

  const cancelEnd = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(false)
    if (phase === 'playing' && feedback === 'correct') {
      advanceTimerRef.current = window.setTimeout(advance, DICTATION_ADVANCE_MS)
    }
  }

  const confirmEnd = () => {
    clearAdvanceTimer()
    setConfirmEndOpen(false)
    onExit?.()
  }

  // One atomic save after Q10 (End Game never enters 'over'). Only a 2xx
  // clears the checkpoint and marks saved; Retry re-submits the same outcomes.
  const saveRound = useCallback(() => {
    setSaveState('saving')
    setSaveError('')
    void saveDictationResult({
      timestamp: new Date().toISOString(),
      result: { ...outcomesRef.current },
      score: `${correctCount}/${DICTATION_QUESTIONS_PER_RUN}`,
    }).then((result) => {
      if (result.kind === 'ok') {
        clearPendingDictationSave()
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
    writePendingDictationSave({
      timestamp: new Date().toISOString(),
      result: { ...outcomesRef.current },
      score: `${correctCount}/${DICTATION_QUESTIONS_PER_RUN}`,
    })
    saveRound()
  }, [phase, signedIn, correctCount, saveRound])

  const Shell = embedded ? 'div' : 'main'

  return (
    <Shell className="dp">
      {!embedded && (
        <header className="dp-topbar">
          <Link to="/" className="btn btn-outline">
            ← Plaza
          </Link>
          <h1 className="dp-title">
            Dictation Pro <span lang="zh">听写小达人</span>
          </h1>
        </header>
      )}

      {phase === 'boot' && (
        <p className="dp-status" role="status">
          Getting your game ready…
        </p>
      )}
      {phase === 'loading' && (
        <p className="dp-status" role="status">
          Picking your words…
        </p>
      )}

      {phase === 'error' && (
        <div className="dp-panel">
          <p className="dp-error" role="alert">
            {errorMessage}
          </p>
          <button type="button" onClick={() => setRetryCount((c) => c + 1)} className="btn btn-primary">
            Retry
          </button>
        </div>
      )}

      {phase === 'playing' && currentQuestion && (
        <>
          <p className="dp-progress">
            Question {questionIndex + 1} of {DICTATION_QUESTIONS_PER_RUN}
          </p>

          <div className="dp-prompt">
            <button
              type="button"
              className="dp-speak"
              aria-label="Hear the word pronounced"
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
            <span className="dp-length">{length} characters</span>
          </div>

          <ol className="dp-slots" aria-label="Answer slots">
            {Array.from({ length }, (_, i) => {
              const char = selected[i] ?? ''
              return (
                <li
                  key={i}
                  className={['dp-slot', char ? 'dp-slot--filled' : ''].filter(Boolean).join(' ')}
                  aria-label={char ? `Character ${i + 1}: ${char}` : `Character ${i + 1}: empty`}
                >
                  {char}
                </li>
              )
            })}
          </ol>

          <div className="dp-bank" role="group" aria-label="Character bank">
            {characters.map((char, i) => (
              <button
                key={i}
                type="button"
                className="dp-candidate"
                onClick={() => pick(char)}
                disabled={!editable || full}
                lang="zh"
              >
                {char}
              </button>
            ))}
          </div>

          <div className="dp-controls">
            <button
              type="button"
              className="btn btn-outline"
              onClick={undo}
              disabled={!editable || selected.length === 0}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={clear}
              disabled={!editable || selected.length === 0}
            >
              Clear
            </button>
            {feedback === 'correct' || revealed ? (
              <button type="button" className="btn btn-primary" onClick={next}>
                {isLastQuestion ? 'See results' : 'Next question'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={submit}
                disabled={!editable || !canSubmitDictation(selected, length)}
              >
                Submit
              </button>
            )}
          </div>

          {feedback === 'correct' && (
            <div className="dp-feedback dp-feedback--ok" role="status">
              Correct! <span lang="zh">{word}</span>
            </div>
          )}
          {feedback === 'incorrect' && !revealed && (
            <div className="dp-feedback dp-feedback--bad" role="alert">
              Not quite — try again. Attempt {wrongAttempts} of {MAX_WRONG_ATTEMPTS}.
            </div>
          )}
          {revealed && (
            <div className="dp-feedback dp-feedback--reveal" role="alert">
              The answer is <span lang="zh">{word}</span>
            </div>
          )}
        </>
      )}

      {phase === 'over' && (
        <div className="dp-results">
          <p className="dp-results-kicker">Run complete!</p>
          <p className="dp-score" aria-label={`Score ${correctCount} of ${DICTATION_QUESTIONS_PER_RUN}`}>
            {correctCount} / {DICTATION_QUESTIONS_PER_RUN}
          </p>
          <p className="dp-results-line">
            {correctCount} of {DICTATION_QUESTIONS_PER_RUN} correct
          </p>
          {saveState === 'saving' && (
            <p className="dp-status" role="status">
              Saving your results…
            </p>
          )}
          {saveState === 'saved' && (
            <p className="dp-save-status" role="status">
              Results saved{xpAwarded !== null ? ` · +${xpAwarded} XP` : ''}
            </p>
          )}
          {saveState === 'failed' && (
            <div className="dp-save-error">
              <p className="dp-error" role="alert">
                {saveError}
              </p>
              <button type="button" onClick={() => saveRound()} className="btn btn-outline">
                Retry save
              </button>
            </div>
          )}
          <div className="dp-actions">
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

      {/* End Game sits in every phase except 'over' so a locked GamePlaza
          modal can never trap a learner on a load error (CYJ-131: the
          completion view renders exactly Play Again + Return to Game Plaza);
          confirming never enters 'over'. */}
      {embedded && onExit && phase !== 'over' && (
        <div className="dp-end">
          <button type="button" onClick={openEndConfirm} className="btn btn-outline">
            End Game
          </button>
        </div>
      )}

      {embedded && onExit && (
        <Modal open={confirmEndOpen} onClose={cancelEnd} title="End this game?">
          <p>Ending now discards this run — your answers and score so far won't be saved.</p>
          <div className="dp-actions">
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
