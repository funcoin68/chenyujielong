import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  PINYIN_QUEST_QUESTIONS_PER_ROUND,
  POINTS_CORRECT,
  QUESTIONS_PER_ROUND,
  buildRound,
  buildReverseRound,
  buildReverseRoundFromCharacters,
  buildRoundFromCharacters,
  type Question,
} from '../../lib/charQuest'
import type { GameType } from '../../lib/charquest/parseResultBody'
import { fetchNextSet, saveResult } from '../../quest/questClient'
import { speakChinese } from '../../quest/speech'
import { Modal } from '../../ui/Modal'

const HINTS_PER_ROUND = 3
const ADVANCE_MS = 950

/**
 * CYJ-49: one quiz component, two directions. 'char-to-pinyin' is the hero
 * Char Quest (unchanged); 'pinyin-to-char' is the Game Plaza Pinyin Quest —
 * same state machine, different prompt/options and its own game_enum.
 */
export type QuizDirection = 'char-to-pinyin' | 'pinyin-to-char'

const BEST_KEYS: Record<QuizDirection, string> = {
  'char-to-pinyin': 'miaoyu-charquest-best',
  'pinyin-to-char': 'miaoyu-pinyinquest-best',
}

const GAME_TYPE_BY_DIRECTION: Record<QuizDirection, GameType> = {
  'char-to-pinyin': 'char_quest',
  'pinyin-to-char': 'pinyin_quest',
}

type Phase = 'idle' | 'loading' | 'playing' | 'error' | 'over'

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

function readBest(key: string): number {
  try {
    const v = Number(localStorage.getItem(key) ?? 0)
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

/**
 * Char Quest — the playable hero demo on the landing page. Guests pick the
 * correct pinyin for a character from the local deck; signed-in users play
 * the adaptive set from the char-quest next-set API (CYJ-43). Scores stay in
 * localStorage on-device. CYJ-49: the Game Plaza mounts the same component
 * with direction="pinyin-to-char" (read the pinyin, pick the character).
 */
export function CharQuest({
  signedIn,
  direction = 'char-to-pinyin',
  autoStart = false,
}: {
  signedIn: boolean
  direction?: QuizDirection
  /** CYJ-49: the Game Plaza entry launches the quiz directly on mount. */
  autoStart?: boolean
}) {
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
  // CYJ-44: per-question outcomes — the payload the result endpoint needs;
  // the "Characters practiced" line derives from it.
  const [outcomes, setOutcomes] = useState<{ character: string; correct: boolean }[]>([])
  const [errorMessage, setErrorMessage] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [saveError, setSaveError] = useState('')
  const [best, setBest] = useState<number>(() => readBest(BEST_KEYS[direction]))
  const gameType = GAME_TYPE_BY_DIRECTION[direction]
  const roundSize = direction === 'pinyin-to-char' ? PINYIN_QUEST_QUESTIONS_PER_ROUND : QUESTIONS_PER_ROUND
  // CYJ-43 AC #5: an in-flight next-set request dedupes repeat CTA clicks —
  // state alone can't, because a same-tick double click lands before the
  // re-render that hides the button.
  const inFlightRef = useRef(false)
  // CYJ-44 AC #4: one result-save per finished round — re-renders and
  // StrictMode double-effects must not double-send. Reset per round in
  // beginRound (same discipline as inFlightRef).
  const saveFiredRef = useRef(false)
  // CYJ-48: wrong answers hold for review and advance only via the explicit
  // Next control. The ref dedupes same-tick double clicks — advance() uses a
  // functional setIndex, so two calls in one tick would skip a question.
  const nextFiredRef = useRef(false)
  // CYJ-47: the "End Game" confirmation dialog. While it is open the round is
  // frozen — the pending advance timer lives in advanceTimerRef so the dialog
  // handlers can clear/re-arm it explicitly.
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  const advanceTimerRef = useRef<number | null>(null)

  const question = round[index]
  // CYJ-46: every non-idle phase (loading/error/playing/over) renders the
  // card at 90% of the viewport; "Return to Game Plaza" (phase → idle) and any fresh
  // Landing mount collapse it back to the inline hero size.
  const expanded = phase !== 'idle'

  const popConfetti = useCallback((count: number) => {
    setConfetti((bits) => [...bits, ...burst(count)])
    window.setTimeout(() => setConfetti([]), 800)
  }, [])

  const start = useCallback(() => {
    if (inFlightRef.current) return
    const beginRound = (questions: Question[]) => {
      setRound(questions)
      setIndex(0)
      setPicked(null)
      setEliminated(new Set())
      setScore(0)
      setCorrectCount(0)
      setStreak(0)
      setHintsLeft(HINTS_PER_ROUND)
      setOutcomes([])
      setSaveState('idle')
      setSaveError('')
      saveFiredRef.current = false
      nextFiredRef.current = false
      setPhase('playing')
    }
    if (!signedIn) {
      // Guests keep the local deck with zero network calls (AC #3).
      beginRound(direction === 'pinyin-to-char' ? buildReverseRound(roundSize) : buildRound())
      return
    }
    // Signed-in: transition immediately (AC #1), then play exactly the
    // characters the next-set API returns (AC #2). Every failure — network,
    // non-2xx, 401 — is a visible error with a retry that re-runs this same
    // fetch; the local deck is never silently substituted (AC #4).
    inFlightRef.current = true
    setPhase('loading')
    void fetchNextSet(roundSize, gameType).then((result) => {
      inFlightRef.current = false
      if (result.kind === 'ok') {
        // CYJ-94 AC #6: a short signed-in Pinyin Quest set never starts a
        // partial attempt — surface the error phase with Retry instead.
        if (direction === 'pinyin-to-char' && result.characters.length < roundSize) {
          setErrorMessage(
            `Only ${result.characters.length} questions are available right now — please retry in a moment.`,
          )
          setPhase('error')
          return
        }
        beginRound(
          direction === 'pinyin-to-char'
            ? buildReverseRoundFromCharacters(result.characters)
            : buildRoundFromCharacters(result.characters),
        )
      } else {
        setErrorMessage(
          result.kind === 'unauthorized'
            ? 'Your session has expired — sign in again, then retry.'
            : result.message,
        )
        setPhase('error')
      }
    })
  }, [signedIn, direction, gameType, roundSize])

  // CYJ-49: the Game Plaza entry launches the quiz directly on mount — no
  // second click on the idle card's Start button. The ref keeps StrictMode's
  // double-effect from starting two rounds.
  const autoStartedRef = useRef(false)
  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return
    autoStartedRef.current = true
    start()
  }, [autoStart, start])

  useEffect(() => {
    if (phase === 'over' && score > best) {
      setBest(score)
      try {
        localStorage.setItem(BEST_KEYS[direction], String(score))
      } catch {
        // storage unavailable — best score just won't persist
      }
    }
  }, [phase, score, best, direction])

  // CYJ-46: while the card is fixed at 90% of the viewport, lock body scroll
  // so the page doesn't move under the 5vh/5vw margins.
  useEffect(() => {
    if (!expanded) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [expanded])

  const saveRound = useCallback(() => {
    setSaveState('saving')
    // CYJ-45: the persisted shape is a jsonb object mapping each quizzed
    // character to 'y'/'n' plus an "N/M" score — the UI score display keeps
    // points; only the persisted shape changed.
    const resultMap: Record<string, 'y' | 'n'> = {}
    for (const outcome of outcomes) {
      resultMap[outcome.character] = outcome.correct ? 'y' : 'n'
    }
    void saveResult({
      game_type: gameType,
      timestamp: new Date().toISOString(),
      result: resultMap,
      score: `${correctCount}/${outcomes.length}`,
    }).then((result) => {
      if (result.kind === 'ok') {
        setSaveState('saved')
        return
      }
      setSaveState('failed')
      setSaveError(
        result.kind === 'unauthorized'
          ? 'Your session has expired — sign in again, then retry.'
          : result.message,
      )
    })
  }, [correctCount, outcomes, gameType])

  // CYJ-44 AC #4: completing a signed-in round fires exactly one result-save
  // (the ref blocks re-render/StrictMode double-fires; retry re-runs
  // saveRound directly). Guests never call the session-gated endpoint.
  useEffect(() => {
    if (phase !== 'over' || !signedIn || saveFiredRef.current) return
    saveFiredRef.current = true
    saveRound()
  }, [phase, signedIn, saveRound])

  // Advances past the answered question — to the result phase on the last
  // one. Reached via the correct-pick timer, the Next control (CYJ-48), and
  // the end-confirm dialog's cancel re-arm.
  const advance = useCallback(() => {
    advanceTimerRef.current = null
    if (index + 1 >= round.length) {
      setPhase('over')
    } else {
      setIndex((i) => i + 1)
      setPicked(null)
      setEliminated(new Set())
    }
  }, [index, round.length])

  // The id is held from mount so a route change mid-round can't fire
  // setPhase on an unmounted tree.
  useEffect(
    () => () => {
      if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current)
    },
    [],
  )

  // CYJ-112/113: a submitted answer disables the clicked option and the
  // browser hands focus to the next focusable element; on the fresh question
  // that element is one of the new options and renders with the :focus-visible
  // outline — looking pre-selected. CYJ-113: the options grid remounts per
  // question (key={index} on .cq-options below), so no per-node state carries
  // across a transition; this layout effect runs pre-paint as a safety net,
  // clearing any focus the browser relocates onto the freshly mounted option
  // nodes during the transition commit (round start, advance, replay).
  useLayoutEffect(() => {
    if (phase !== 'playing') return
    const el = document.activeElement
    if (el instanceof HTMLElement && el.closest('.cq-options')) el.blur()
  }, [phase, index])

  const pick = (option: string) => {
    if (phase !== 'playing' || picked || eliminated.has(option)) return
    setPicked(option)
    nextFiredRef.current = false
    setOutcomes((l) => [...l, { character: question.card.char, correct: option === question.answer }])
    if (option === question.answer) {
      const newScore = score + POINTS_CORRECT
      const newStreak = streak + 1
      setScore(newScore)
      setCorrectCount((n) => n + 1)
      setStreak(newStreak)
      if (newStreak > 0 && newStreak % 5 === 0) popConfetti(18)
      advanceTimerRef.current = window.setTimeout(advance, ADVANCE_MS)
    } else {
      // CYJ-48: wrong answers hold for review — no auto-advance timer; only
      // the explicit Next control moves the round on.
      setStreak(0)
      setShake(true)
      window.setTimeout(() => setShake(false), 400)
    }
  }

  // CYJ-48: explicit advance out of the wrong-answer review state — exactly
  // one question per activation (the ref blocks same-tick double clicks).
  const next = () => {
    if (phase !== 'playing' || !picked || nextFiredRef.current) return
    nextFiredRef.current = true
    advance()
  }

  // CYJ-47: opening the dialog freezes the round — a pick made inside the
  // advance window must not move the quiz behind the dialog, and confirming
  // must not leave a timer that lands on the result phase (and its save).
  const openEndConfirm = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
    setConfirmEndOpen(true)
  }

  const cancelEnd = () => {
    setConfirmEndOpen(false)
    // A CORRECT pick was mid-advance when the dialog froze the round — re-arm
    // so the round continues: same question, picked feedback, score intact.
    // A wrong pick has no timer (CYJ-48 review state), so there is nothing to
    // re-arm; Next remains the only way forward.
    if (picked && picked === question?.answer) {
      advanceTimerRef.current = window.setTimeout(advance, ADVANCE_MS)
    }
  }

  const confirmEnd = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
    setConfirmEndOpen(false)
    // phase → idle collapses the expanded card and — because the save effect
    // is gated on phase === 'over' — guarantees no result-save for the
    // abandoned round. Round state is left as-is; the next start() resets it
    // (same precedent as "Return to Game Plaza").
    setPhase('idle')
  }

  const useHint = () => {
    if (phase !== 'playing' || picked || hintsLeft <= 0) return
    const wrong = question.options.filter((o) => o !== question.answer && !eliminated.has(o))
    const toRemove = wrong.slice(0, 2)
    setEliminated(new Set([...eliminated, ...toRemove]))
    setHintsLeft((n) => n - 1)
  }

  const missed = outcomes.filter((o) => !o.correct).map((o) => o.character)
  const nextStep =
    missed.length > 0
      ? `Next step: review ${missed.join(' ')} before your next round.`
      : direction === 'char-to-pinyin'
        ? 'Next step: try Pinyin Quest in the Game Plaza to read the pinyin yourself.'
        : 'Next step: step up to Idiom Chain in the Game Plaza.'

  return (
    <div className={expanded ? 'game-card cq-card cq-card--expanded' : 'game-card cq-card'}>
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
            {phase === 'playing' ? `${index + 1}/${round.length || roundSize}` : `${roundSize}`}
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
              {direction === 'pinyin-to-char'
                ? 'Read the pinyin, pick the right character.'
                : 'Look at the character, pick the right pinyin.'}{' '}
              <strong>{roundSize} questions a round</strong> — 5 in a row earns confetti!
            </p>
            <p className="cq-idle-meta mono">5000+ flashcards · the deck keeps growing</p>
            <button type="button" onClick={start} className="push-btn cq-start">
              Start the Quest
            </button>
          </div>
        )}

        {phase === 'loading' && (
          <div className="cq-idle">
            <p className="cq-status mono" role="status">
              Picking your characters…
            </p>
          </div>
        )}

        {phase === 'error' && (
          <div className="cq-idle">
            <p className="cq-status cq-status--error" role="alert">
              {errorMessage}
            </p>
            <button type="button" onClick={start} className="push-btn cq-start">
              Retry
            </button>
          </div>
        )}

        {phase === 'playing' && question && (
          <>
            <div className="cq-question">
              <div className="cq-prompt-row">
                {direction === 'pinyin-to-char' ? (
                  <p className="cq-char" aria-label={`Pinyin ${question.card.pinyin}`}>
                    {question.card.pinyin}
                  </p>
                ) : (
                  // CYJ-76: Han prompt content renders in the Song stack via
                  // the modifier class; the pinyin branch above stays on
                  // --font-display.
                  <p
                    className="cq-char cq-char--han"
                    aria-label={`Character ${question.card.char}`}
                  >
                    {question.card.char}
                  </p>
                )}
                {/* CYJ-57: hear the prompt pronounced. question.card.char is
                    present in both directions, so one button covers both. */}
                <button
                  type="button"
                  className="cq-speak"
                  aria-label="Hear it pronounced"
                  onClick={() => speakChinese(question.card.char)}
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
              </div>
              {direction === 'char-to-pinyin' && question.card.word && (
                <p className="cq-word">Example word: {question.card.word}</p>
              )}
            </div>

            {/* CYJ-113: remount the grid per question so no option node (and
                its focus/:active/focus-visible state) survives a transition,
                even when option text repeats across questions. */}
            <div className="cq-options" key={index}>
              {question.options.map((opt) => {
                const isEliminated = eliminated.has(opt)
                const isPicked = picked === opt
                const showCorrect = picked && opt === question.answer
                let cls = 'cq-option'
                if (isEliminated) cls += ' cq-option--eliminated'
                else if (showCorrect) cls += ' cq-option--correct'
                else if (isPicked) cls += ' cq-option--wrong'
                // CYJ-76: Han option content (pinyin-to-char) renders in the
                // Song stack; romanized options (char-to-pinyin) keep the
                // Space Mono stack declared on .cq-option.
                if (direction === 'pinyin-to-char') cls += ' cq-option--han'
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
              <button
                type="button"
                onClick={openEndConfirm}
                className="push-btn push-btn--ghost cq-end"
              >
                End Game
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
                    : direction === 'pinyin-to-char'
                      ? `Answer: ${question.card.char} (${question.card.pinyin})`
                      : `Answer: ${question.card.char} (${question.answer})`}
                </p>
              )}
              {picked && picked !== question.answer && (
                <button type="button" onClick={next} className="push-btn cq-next">
                  Next
                </button>
              )}
            </div>
          </>
        )}
        {phase === 'over' && (
          <div className="cq-result">
            <p className="lz-modal-kicker mono">Round complete!</p>
            <p className="lz-modal-score">
              {score}
              <span className="lz-modal-den">/{roundSize * POINTS_CORRECT}</span>
            </p>
            <p className="lz-modal-line">
              {correctCount} of {round.length} correct
              {score >= best && score > 0 && <span className="lz-record">New record!</span>}
            </p>
            {outcomes.length > 0 && (
              <div className="lz-practiced">
                <p className="lz-practiced-label">Characters practiced</p>
                <p className="lz-practiced-chars">
                  {outcomes.map((o) => o.character).join(' ')}
                </p>
                {missed.length > 0 && (
                  <>
                    <p className="lz-practiced-label">To review</p>
                    <p className="lz-practiced-chars">{missed.join(' ')}</p>
                  </>
                )}
              </div>
            )}
            <p className="lz-modal-line">{nextStep}</p>
            {saveState === 'saving' && (
              <p className="cq-status mono" role="status">
                Saving your results…
              </p>
            )}
            {saveState === 'failed' && (
              <div className="cq-save-error">
                <p className="cq-status cq-status--error" role="alert">
                  {saveError}
                </p>
                <button
                  type="button"
                  onClick={() => saveRound()}
                  className="push-btn push-btn--ghost"
                >
                  Retry save
                </button>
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
                Return to Game Plaza
              </button>
            </div>
          </div>
        )}
      </div>

      <Modal open={confirmEndOpen} onClose={cancelEnd} title="End this quest?">
        <p>Ending now discards this round — your answers and score so far won't be saved.</p>
        <div className="lz-modal-actions">
          <button type="button" onClick={cancelEnd} className="push-btn">
            Keep playing
          </button>
          <button type="button" onClick={confirmEnd} className="push-btn push-btn--ghost">
            End game
          </button>
        </div>
      </Modal>
    </div>
  )
}
