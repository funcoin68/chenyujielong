import { useState } from 'react'
import { Link } from 'react-router-dom'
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
  type WordFactoryFixture,
} from '../lib/wordFactory'
import { Modal } from '../ui/Modal'
import './WordFactory.css'

type Feedback = 'idle' | 'correct' | 'incorrect'
type Phase = 'playing' | 'over'

/**
 * CYJ-96 — Word Factory 组词工厂 10-question local run. Draws 10 distinct
 * fixture words: each shows the English meaning, character length, and a
 * pre-filled first answer slot. One scored attempt per question locks the
 * answer, reveals Next question / See results, and finishing Q10 shows the
 * correct-out-of-10 result with Play Again / Return to Game Plaza. Embedded
 * exits go through a two-step End Game confirmation (CYJ-74 PinyinPop
 * pattern) — no backend calls, storage writes, or XP awards.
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
  const [questions, setQuestions] = useState<WordFactoryFixture[]>(() => buildWordFactoryRun())
  const [phase, setPhase] = useState<Phase>('playing')
  const [questionIndex, setQuestionIndex] = useState(0)
  const [answer, setAnswer] = useState<string[]>(() => createAnswer(questions[0].word))
  const [correctCount, setCorrectCount] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>('idle')
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)

  const { word, meaning, candidates } = questions[questionIndex]
  const length = targetLengthOf(word)
  const full = answer.length >= length
  const editable = phase === 'playing' && feedback === 'idle' && !confirmEndOpen
  const isLastQuestion = questionIndex + 1 >= WORD_FACTORY_QUESTIONS_PER_RUN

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
    const correct = isCorrectAnswer(answer, word)
    if (correct) setCorrectCount((n) => n + 1)
    setFeedback(correct ? 'correct' : 'incorrect')
  }

  const next = () => {
    if (phase !== 'playing' || feedback === 'idle') return
    if (isLastQuestion) {
      setPhase('over')
      return
    }
    const nextQuestion = questions[questionIndex + 1]
    setQuestionIndex((i) => i + 1)
    setAnswer(createAnswer(nextQuestion.word))
    setFeedback('idle')
  }

  const playAgain = () => {
    const fresh = buildWordFactoryRun()
    setQuestions(fresh)
    setQuestionIndex(0)
    setAnswer(createAnswer(fresh[0].word))
    setCorrectCount(0)
    setFeedback('idle')
    setConfirmEndOpen(false)
    setPhase('playing')
  }

  const cancelEnd = () => setConfirmEndOpen(false)
  const confirmEnd = () => {
    setConfirmEndOpen(false)
    onExit?.()
  }

  const Shell = embedded ? 'div' : 'main'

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

      {phase === 'playing' && (
        <>
          <p className="wf-progress">
            Question {questionIndex + 1} of {WORD_FACTORY_QUESTIONS_PER_RUN}
          </p>

          <div className="wf-prompt">
            <p className="wf-meaning">
              English meaning: <strong>{meaning}</strong>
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
            <p className="wf-feedback wf-feedback--ok" role="status">
              Correct! <span lang="zh">{word}</span> means {meaning}.
            </p>
          )}
          {feedback === 'incorrect' && (
            <p className="wf-feedback wf-feedback--bad" role="alert">
              Not quite — {answer.join('')} isn't {meaning}. The answer is <span lang="zh">{word}</span>.
            </p>
          )}

          {embedded && onExit && (
            <div className="wf-end">
              <button
                type="button"
                onClick={() => setConfirmEndOpen(true)}
                className="btn btn-outline"
              >
                End Game
              </button>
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
