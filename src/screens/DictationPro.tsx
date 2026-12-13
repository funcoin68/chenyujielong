import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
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
import { speakChinese } from '../quest/speech'
import { Modal } from '../ui/Modal'
import './DictationPro.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'playing' | 'over'

/**
 * CYJ-104 — Dictation Pro 听写小达人 10-question mock run. Frontend-only: the
 * target word is hidden as a prompt, pronunciation plays ONLY on speaker
 * click, and answer slots start empty. Misses 1–2 clear the slots for a retry
 * without revealing the word; miss 3 reveals the word for manual Next;
 * correct answers auto-advance after 10s. Completion is local-only (no
 * result/history/XP writes). `embedded` (GamePlaza Modal) renders a <div>
 * instead of a <main> and routes End Game / Return to Game Plaza to `onExit`.
 */
export default function DictationPro({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [questions, setQuestions] = useState<DictationQuestion[]>(() => buildDictationRun())
  const [questionIndex, setQuestionIndex] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [wrongAttempts, setWrongAttempts] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [correctCount, setCorrectCount] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [phase, setPhase] = useState<Phase>('playing')
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const advanceTimerRef = useRef<number | null>(null)
  // Latches on advance so a queued timer + manual Next click cannot skip a question.
  const advancingRef = useRef(false)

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
      setCorrectCount((n) => n + 1)
      setFeedback('correct')
      advanceTimerRef.current = window.setTimeout(advance, DICTATION_ADVANCE_MS)
    } else {
      const attempts = wrongAttempts + 1
      setWrongAttempts(attempts)
      setSelected(clearSelection())
      setFeedback('incorrect')
      if (attempts >= MAX_WRONG_ATTEMPTS) setRevealed(true)
    }
  }

  const next = () => {
    if (phase !== 'playing' || (feedback !== 'correct' && !revealed) || confirmEndOpen || advancingRef.current) return
    advance()
  }

  const playAgain = () => {
    clearAdvanceTimer()
    advancingRef.current = false
    setConfirmEndOpen(false)
    setQuestions(buildDictationRun(DICTATION_DECK))
    setQuestionIndex(0)
    setSelected(clearSelection())
    setWrongAttempts(0)
    setRevealed(false)
    setCorrectCount(0)
    setFeedback('idle')
    setPhase('playing')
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

      {embedded && onExit && (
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
