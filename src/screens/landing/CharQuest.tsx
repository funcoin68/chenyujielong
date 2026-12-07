import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import {
  CHAR_CARDS,
  POINTS_CORRECT,
  buildRound,
  type Question,
} from '../../lib/charQuest'

const HINTS_PER_ROUND = 3
const BEST_KEY = 'miaoyu-charquest-best'
const ADVANCE_MS = 950

type Phase = 'idle' | 'playing' | 'over'

interface ConfettiBit {
  id: number
  dx: number
  dy: number
  rot: number
  color: string
}

const CONFETTI_COLORS = ['#FFA7F0', '#F055C0', '#FFE14D', '#111111', '#7DE3FF']

function burst(count: number): ConfettiBit[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = Math.random() * Math.PI * 2
    const dist = 70 + Math.random() * 110
    return {
      id: Date.now() + i,
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist - 40,
      rot: (Math.random() - 0.5) * 540,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    }
  })
}

function readBest(): number {
  try {
    const v = Number(localStorage.getItem(BEST_KEY) ?? 0)
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

/**
 * Char Quest — the playable hero demo on the landing page. Guests pick the
 * correct pinyin for a character; scores stay in localStorage on-device.
 */
export function CharQuest() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [round, setRound] = useState<Question[]>([])
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<string | null>(null)
  const [eliminated, setEliminated] = useState<Set<string>>(new Set())
  const [score, setScore] = useState(0)
  const [correctCount, setCorrectCount] = useState(0)
  const [streak, setStreak] = useState(0)
  const [hintsLeft, setHintsLeft] = useState(HINTS_PER_ROUND)
  const [confetti, setConfetti] = useState<ConfettiBit[]>([])
  const [shake, setShake] = useState(false)
  const [practiced, setPracticed] = useState<string[]>([])
  const [best, setBest] = useState<number>(readBest)

  const question = round[index]

  const popConfetti = useCallback((count: number) => {
    setConfetti((bits) => [...bits, ...burst(count)])
    window.setTimeout(() => setConfetti([]), 800)
  }, [])

  const start = useCallback(() => {
    setRound(buildRound())
    setIndex(0)
    setPicked(null)
    setEliminated(new Set())
    setScore(0)
    setCorrectCount(0)
    setStreak(0)
    setHintsLeft(HINTS_PER_ROUND)
    setPracticed([])
    setPhase('playing')
  }, [])

  useEffect(() => {
    if (phase === 'over' && score > best) {
      setBest(score)
      try {
        localStorage.setItem(BEST_KEY, String(score))
      } catch {
        // storage unavailable — best score just won't persist
      }
    }
  }, [phase, score, best])

  const pick = (option: string) => {
    if (phase !== 'playing' || picked || eliminated.has(option)) return
    setPicked(option)
    setPracticed((l) => [...l, question.card.char])
    if (option === question.answer) {
      const newScore = score + POINTS_CORRECT
      const newStreak = streak + 1
      setScore(newScore)
      setCorrectCount((n) => n + 1)
      setStreak(newStreak)
      if (newStreak > 0 && newStreak % 5 === 0) popConfetti(18)
    } else {
      setStreak(0)
      setShake(true)
      window.setTimeout(() => setShake(false), 400)
    }
    window.setTimeout(() => {
      if (index + 1 >= round.length) {
        setPhase('over')
      } else {
        setIndex((i) => i + 1)
        setPicked(null)
        setEliminated(new Set())
      }
    }, ADVANCE_MS)
  }

  const useHint = () => {
    if (phase !== 'playing' || picked || hintsLeft <= 0) return
    const wrong = question.options.filter((o) => o !== question.answer && !eliminated.has(o))
    const toRemove = wrong.slice(0, 2)
    setEliminated(new Set([...eliminated, ...toRemove]))
    setHintsLeft((n) => n - 1)
  }

  return (
    <div className="game-card cq-card">
      <div className="confetti-layer" aria-hidden="true">
        {confetti.map((bit) => (
          <span
            key={bit.id}
            className="confetti-bit"
            style={
              {
                backgroundColor: bit.color,
                '--dx': `${bit.dx}px`,
                '--dy': `${bit.dy}px`,
                '--rot': `${bit.rot}deg`,
              } as CSSProperties
            }
          />
        ))}
      </div>

      <div className="cq-chips">
        <div className="game-chip cq-chip-sun">
          <span className="game-chip-label">Q</span>
          <span className="mono" aria-live="polite">
            {phase === 'playing' ? `${index + 1}/${round.length || 10}` : '10'}
          </span>
        </div>
        <div className="game-chip" aria-label={`Score ${score}`}>
          <span className="game-chip-label">Score</span>
          <span key={score} className="mono score-flash">
            {score}
          </span>
        </div>
        <div className="game-chip cq-chip-ghost">
          <span className="game-chip-label">Best</span>
          <span className="mono">{best}</span>
        </div>
      </div>

      <div className={shake ? 'cq-play cq-shake' : 'cq-play'}>
        {phase === 'idle' && (
          <div className="cq-idle">
            <img
              src="/assets/mascot.png"
              alt="Miaomiao the dragon, site mascot"
              className="cq-mascot"
            />
            <p className="cq-idle-copy">
              Look at the character, pick the right pinyin.{' '}
              <strong>10 questions a round</strong> — 5 in a row earns confetti!
            </p>
            <p className="cq-idle-meta mono">{CHAR_CARDS.length} flashcards · the deck keeps growing</p>
            <button type="button" onClick={start} className="push-btn cq-start">
              Start the Quest
            </button>
          </div>
        )}

        {phase === 'playing' && question && (
          <>
            <div className="cq-question">
              <p className="cq-char" aria-label={`Character ${question.card.char}`}>
                {question.card.char}
              </p>
              <p className="cq-word">Example word: {question.card.word}</p>
            </div>

            <div className="cq-options">
              {question.options.map((opt) => {
                const isEliminated = eliminated.has(opt)
                const isPicked = picked === opt
                const showCorrect = picked && opt === question.answer
                let cls = 'cq-option'
                if (isEliminated) cls += ' cq-option--eliminated'
                else if (showCorrect) cls += ' cq-option--correct'
                else if (isPicked) cls += ' cq-option--wrong'
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => pick(opt)}
                    disabled={!!picked || isEliminated}
                    className={cls}
                  >
                    {opt}
                  </button>
                )
              })}
            </div>

            <div className="cq-controls">
              <button
                type="button"
                onClick={useHint}
                disabled={hintsLeft <= 0 || !!picked}
                className="push-btn push-btn--sun cq-hint"
              >
                Hint ×{hintsLeft}
              </button>
              <p className="cq-stats mono" aria-live="polite">
                Streak {streak} · Correct {correctCount}
              </p>
            </div>

            <div className="cq-feedback" aria-live="polite">
              {picked && (
                <p className={picked === question.answer ? 'cq-ok' : 'cq-bad'}>
                  {picked === question.answer
                    ? `Correct! +${POINTS_CORRECT} points`
                    : `Answer: ${question.card.char} (${question.answer})`}
                </p>
              )}
            </div>
          </>
        )}
      </div>

      {phase === 'over' && (
        <div
          className="lz-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Round results"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPhase('idle')
          }}
        >
          <div className="game-card lz-modal">
            <p className="lz-modal-kicker mono">Round complete!</p>
            <p className="lz-modal-score">
              {score}
              <span className="lz-modal-den">/100</span>
            </p>
            <p className="lz-modal-line">
              {correctCount} of {round.length} correct
              {score >= best && score > 0 && <span className="lz-record">New record!</span>}
            </p>
            {practiced.length > 0 && (
              <div className="lz-practiced">
                <p className="lz-practiced-label">Characters practiced</p>
                <p className="lz-practiced-chars">{practiced.join(' ')}</p>
              </div>
            )}
            <div className="lz-modal-actions">
              <button type="button" onClick={start} className="push-btn">
                Play again
              </button>
              <button
                type="button"
                onClick={() => setPhase('idle')}
                className="push-btn push-btn--ghost"
              >
                Take a break
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
