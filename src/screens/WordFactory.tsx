import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  WORD_FACTORY_FIXTURE,
  appendCandidate,
  canSubmit,
  clearAnswer,
  createAnswer,
  isCorrectAnswer,
  targetLengthOf,
  undoAnswer,
} from '../lib/wordFactory'
import './WordFactory.css'

type Feedback = 'idle' | 'correct' | 'incorrect'

/**
 * CYJ-95 — Word Factory 组词工厂 reviewable mockup. Loads its single round
 * from local fixtures: English meaning + Chinese character length prompt,
 * pre-filled first answer slot, and a wrapping Chinese candidate bank.
 * Submit checks the fixture locally — no backend calls, learner storage,
 * timer, XP, scoring, or multi-round progression.
 *
 * `embedded` (GamePlaza Modal) renders a <div> instead of a <main> so the
 * landing page keeps a single <main> landmark, and wires `Back to plaza`
 * to `onExit` (CYJ-61 PinyinPop pattern).
 */
export default function WordFactory({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const { word, meaning, candidates } = WORD_FACTORY_FIXTURE
  const length = targetLengthOf(word)
  const [answer, setAnswer] = useState<string[]>(() => createAnswer(word))
  const [feedback, setFeedback] = useState<Feedback>('idle')

  const full = answer.length >= length
  const editable = feedback !== 'correct'

  const pick = (char: string) => {
    if (!editable) return
    setAnswer((prev) => appendCandidate(prev, char, length))
    setFeedback('idle')
  }

  const undo = () => {
    setAnswer((prev) => undoAnswer(prev))
    setFeedback('idle')
  }

  const clear = () => {
    setAnswer(clearAnswer(word))
    setFeedback('idle')
  }

  const submit = () => {
    if (!canSubmit(answer, length)) return
    setFeedback(isCorrectAnswer(answer, word) ? 'correct' : 'incorrect')
  }

  const Shell = embedded ? 'div' : 'main'

  return (
    <Shell className="wf">
      {!embedded && (
        <header className="wf-topbar">
          <Link to="/" className="wf-btn wf-btn--ghost">
            ← Plaza
          </Link>
          <h1 className="wf-title">
            Word Factory <span lang="zh">组词工厂</span>
          </h1>
        </header>
      )}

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
          className="wf-btn wf-btn--ghost"
          onClick={undo}
          disabled={answer.length <= 1}
        >
          Undo
        </button>
        <button
          type="button"
          className="wf-btn wf-btn--ghost"
          onClick={clear}
          disabled={answer.length <= 1}
        >
          Clear
        </button>
        <button
          type="button"
          className="wf-btn wf-btn--primary"
          onClick={submit}
          disabled={!canSubmit(answer, length)}
        >
          Submit
        </button>
      </div>

      {feedback === 'correct' && (
        <p className="wf-feedback wf-feedback--ok" role="status">
          Correct! <span lang="zh">{word}</span> means {meaning}.
        </p>
      )}
      {feedback === 'incorrect' && (
        <p className="wf-feedback wf-feedback--bad" role="alert">
          Not quite — {answer.join('')} isn't {meaning}. Try Undo or Clear and pick again.
        </p>
      )}

      {embedded && onExit && (
        <div className="wf-exit">
          <button type="button" onClick={onExit} className="wf-btn wf-btn--ghost">
            Back to plaza
          </button>
        </div>
      )}
    </Shell>
  )
}
