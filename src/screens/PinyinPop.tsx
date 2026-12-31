import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchSessionOutcome } from '../auth/sessionClient'
import { speakChinese } from '../quest/speech'
import {
  GRID_TILES,
  HINTS_PER_RUN,
  START_HEARTS,
  buildGrid,
  drawGuestTiles,
  isMatch,
  pickHintTiles,
  pickTarget,
  resolveTap,
  unmatchedTiles,
  type BuildGridResult,
  type PopTile,
} from '../lib/pinyinPop'
import { fetchNextSet, saveResult } from '../quest/questClient'
import { Modal } from '../ui/Modal'
import './PinyinPop.css'

type Phase = 'boot' | 'loading' | 'playing' | 'error' | 'over'

type OverKind = 'win' | 'hearts'

/**
 * CYJ-60 — Pinyin Pop 拼音消消乐. A 4×4 grid of character tiles; tap every
 * tile whose reading matches the target pinyin (tone-sensitive) to pop it
 * for +10 points. A wrong tap shakes the tile and costs one of 3 hearts. The
 * target re-picks from the remaining tiles once all of its matches are gone;
 * clearing the grid wins, losing the last heart ends the game. Question data
 * comes from the existing char-quest Edge Function (game=pinyin_pop); guests
 * play a local-deck draw with zero network calls (CharQuest.tsx precedent).
 *
 * CYJ-61: `embedded` renders the game without its own topbar (a Landing-owned
 * Modal supplies title + close) and in a <div> instead of a <main>, so the
 * page keeps a single <main> landmark. All game logic is identical.
 *
 * CYJ-62: `onExit` (embedded only) wires the in-game End Game control: it
 * quits the run without entering the 'over' phase, so the result-save effect
 * never fires — quitting persists nothing.
 *
 * CYJ-65: a 3-uses-per-run Hint control. Each use highlights up to two tiles
 * that are valid moves right now (pickHintTiles → isMatch against the current
 * target — the same validation a player tap goes through), decrements the
 * counter, and disables permanently after the 3rd use. The highlight clears
 * on any tile tap or board change and resets with every new run. Fully
 * client-side — guests get hints too, zero network impact.
 *
 * CYJ-69: a correct match no longer removes the tile — it turns green
 * (`matched: true`) and stays on the board, inert (disabled + early return).
 * All "remaining tiles" decisions (win check, target re-pick, hint
 * selection, speaker lookup) route through lib's unmatchedTiles, so a green
 * tile is invisible to game logic but stays in the DOM behind the overlay.
 */
export default function PinyinPop({
  embedded = false,
  onExit,
}: {
  embedded?: boolean
  onExit?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('boot')
  const [tiles, setTiles] = useState<PopTile[]>([])
  const [target, setTarget] = useState('')
  const [score, setScore] = useState(0)
  const [hearts, setHearts] = useState(START_HEARTS)
  const [overKind, setOverKind] = useState<OverKind | null>(null)
  const [shaken, setShaken] = useState<string | null>(null)
  // CYJ-65: hint state. `hinted` holds tile chars (grid-unique per buildGrid).
  const [hintsLeft, setHintsLeft] = useState(HINTS_PER_RUN)
  const [hinted, setHinted] = useState<string[]>([])
  const [errorMessage, setErrorMessage] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [saveError, setSaveError] = useState('')
  const [signedIn, setSignedIn] = useState(false)
  // CYJ-74: the CYJ-47 two-step end-game confirmation (embedded only).
  const [confirmEndOpen, setConfirmEndOpen] = useState(false)
  // Bumping retryCount re-runs the mount lookup (the error state's retry).
  const [retryCount, setRetryCount] = useState(0)

  // The round's character roster and pop record, ref-held so the one-shot
  // end-of-game save reads a stable snapshot regardless of state timing.
  const gridCharsRef = useRef<string[]>([])
  const poppedRef = useRef<Set<string>>(new Set())
  // CYJ-44 discipline: exactly one result-save per finished signed-in round.
  const saveFiredRef = useRef(false)
  // CYJ-43: an in-flight next-set request dedupes repeat activations.
  const inFlightRef = useRef(false)

  const beginRound = useCallback((grid: BuildGridResult) => {
    if (!grid.ok) {
      // <16 distinct characters — a visible error+retry, never a short grid
      // (rule 12).
      setErrorMessage(grid.reason)
      setPhase('error')
      return
    }
    const fresh = grid.tiles
    gridCharsRef.current = fresh.map((t) => t.char)
    poppedRef.current = new Set()
    saveFiredRef.current = false
    setTiles(fresh)
    // Guaranteed to have ≥1 matchable tile: pickTarget draws only from
    // readings still present on the grid.
    setTarget(pickTarget(fresh))
    setScore(0)
    setHearts(START_HEARTS)
    setOverKind(null)
    setShaken(null)
    // CYJ-65: a new run restores the hint allowance and clears any highlight.
    setHintsLeft(HINTS_PER_RUN)
    setHinted([])
    setSaveState('idle')
    setSaveError('')
    setPhase('playing')
  }, [])

  // CYJ-112: same focus-drop mechanism as CharQuest — a popped tile goes
  // disabled and focus falls to the next tile, which keeps the focus outline
  // into the next target. Clear it on run start and every board-changing event.
  useEffect(() => {
    if (phase !== 'playing') return
    const el = document.activeElement
    if (el instanceof HTMLElement && el.closest('.pp-grid')) el.blur()
  }, [phase, target, score])

  const begin = useCallback(
    (isSignedIn: boolean) => {
      if (inFlightRef.current) return
      if (!isSignedIn) {
        // Guests keep the local deck with zero network calls (AC: guest path).
        beginRound(drawGuestTiles())
        return
      }
      inFlightRef.current = true
      setPhase('loading')
      void fetchNextSet(GRID_TILES, 'pinyin_pop').then((result) => {
        inFlightRef.current = false
        if (result.kind === 'ok') {
          beginRound(buildGrid(result.characters))
        } else {
          setErrorMessage(
            result.kind === 'unauthorized'
              ? 'Your session has expired — sign in again, then retry.'
              : result.message,
          )
          setPhase('error')
        }
      })
    },
    [beginRound],
  )

  // Mount + retry: resolve the session first (tri-state — a lookup error is
  // a visible retry, never a mis-route into the guest deck), then start
  // exactly one round.
  useEffect(() => {
    let cancelled = false
    inFlightRef.current = false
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
      begin(isSignedIn)
    })
    return () => {
      cancelled = true
    }
  }, [retryCount, begin])

  const tap = (tile: PopTile) => {
    // CYJ-74: while the end-game confirmation is up, no board/score/heart
    // mutation can occur — even a keyboard activation of a behind-scrim tile
    // (the render `disabled` only covers pointer input; this is belt-and-braces
    // on the same pattern as the CYJ-69 matched guard below).
    if (phase !== 'playing' || confirmEndOpen) return
    // CYJ-69: a green matched tile is inert — no match attempt, score change,
    // or state mutation (the render also disables it; this is belt-and-braces).
    if (tile.matched) return
    // CYJ-65: any player act or board change retires the hint highlight.
    setHinted([])
    const resolution = resolveTap(tile, target, hearts)
    if (resolution.popped) {
      poppedRef.current.add(tile.char)
      // CYJ-69: the tile stays on the board, green and inert, instead of
      // being filtered out. Win/prompt logic below runs on the unmatched
      // subset only.
      const updated = tiles.map((t) => (t.char === tile.char ? { ...t, matched: true } : t))
      setTiles(updated)
      setScore(score + resolution.points)
      const live = unmatchedTiles(updated)
      if (live.length === 0) {
        setOverKind('win')
        setPhase('over')
        return
      }
      // AC #5: only when every UNMATCHED tile carrying the target is gone
      // does the prompt move — and its replacement always comes from the
      // live grid (pickTarget), so the game can never stall.
      if (!live.some((t) => isMatch(t, target))) {
        setTarget(pickTarget(live))
      }
      return
    }
    setHearts(resolution.hearts)
    setShaken(tile.char)
    window.setTimeout(() => setShaken(null), 400)
    if (resolution.gameOver) {
      setOverKind('hearts')
      setPhase('over')
    }
  }

  // CYJ-65: spend one hint — highlight up to two tiles that are valid moves
  // against the current target. A re-tap while a highlight is active is a
  // deliberate no-op (no double decrement).
  const useHint = () => {
    // CYJ-74: the freeze guard also covers hints (no decrement or highlight
    // behind the confirmation scrim).
    if (phase !== 'playing' || confirmEndOpen || hintsLeft <= 0 || hinted.length > 0) return
    setHintsLeft((h) => h - 1)
    // CYJ-69: only live tiles are eligible — a green tile can never highlight.
    setHinted(pickHintTiles(unmatchedTiles(tiles), target).map((t) => t.char))
  }

  // CYJ-74: cancel is a pure dismiss — no timer exists to clear/re-arm (unlike
  // CharQuest's advanceTimerRef), so board, score, hearts, and hints are
  // inherently untouched and gameplay resumes from the pre-tap state.
  const cancelEnd = () => setConfirmEndOpen(false)

  // Confirm quits exactly as the CYJ-62 button did — onExit without ever
  // entering phase 'over', so the save effect cannot fire (nothing persists).
  // Round state is left as-is; the next mount/beginRound resets it.
  const confirmEnd = () => {
    setConfirmEndOpen(false)
    onExit?.()
  }

  // CYJ-45: the persisted shape is a jsonb object mapping each grid character
  // to 'y'/'n' ('y' = popped before the game ended, 'n' = left on the grid)
  // plus an "N/M" score — the UI keeps points; only the persisted shape
  // differs, the same precedent as the plaza quizzes.
  const saveRound = useCallback(() => {
    setSaveState('saving')
    const resultMap: Record<string, 'y' | 'n'> = {}
    for (const ch of gridCharsRef.current) {
      resultMap[ch] = poppedRef.current.has(ch) ? 'y' : 'n'
    }
    void saveResult({
      game_type: 'pinyin_pop',
      timestamp: new Date().toISOString(),
      result: resultMap,
      score: `${poppedRef.current.size}/${gridCharsRef.current.length}`,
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
  }, [])

  useEffect(() => {
    if (phase !== 'over' || !signedIn || saveFiredRef.current) return
    saveFiredRef.current = true
    saveRound()
  }, [phase, signedIn, saveRound])

  // The Modal wrapper supplies title + close when embedded; the standalone
  // screen keeps its own topbar. <main> vs <div>: a Landing page owns the
  // <main> landmark, so embedded renders a plain container.
  const Shell = embedded ? 'div' : 'main'
  const missedChars = gridCharsRef.current.filter((ch) => !poppedRef.current.has(ch))

  return (
    <Shell className="pp">
      {!embedded && (
        <header className="pp-topbar">
          <Link to="/" className="btn btn-outline pp-back">
            ← Plaza
          </Link>
          <h1 className="pp-title">
            Pinyin Pop <span lang="zh">拼音消消乐</span>
          </h1>
        </header>
      )}

      <div className="pp-chips">
        <div className="chip" aria-label={`Score ${score}`}>
          <span className="pp-chip-label">Score</span>
          <span className="pp-chip-value mono">{score}</span>
        </div>
        <div className="chip" aria-label={`Hearts ${hearts}`}>
          <span className="pp-chip-label">Hearts</span>
          <span className="pp-hearts">
            {Array.from({ length: START_HEARTS }, (_, i) => (
              <span key={i} className={i < hearts ? 'pp-heart' : 'pp-heart pp-heart--lost'}>
                ♥
              </span>
            ))}
          </span>
        </div>
        {/* CYJ-65: 3 hints per run; each highlights a currently valid pair
            and decrements the counter. Disabled for good once spent (AC #4). */}
        <button
          type="button"
          onClick={useHint}
          disabled={phase !== 'playing' || hintsLeft === 0}
          aria-label={`${hintsLeft} of ${HINTS_PER_RUN} hints remaining`}
          className="btn btn-outline"
        >
          Hint ×{hintsLeft}
        </button>
      </div>

      {phase === 'boot' && (
        <p className="pp-status" role="status">
          Getting your game ready…
        </p>
      )}
      {phase === 'loading' && (
        <p className="pp-status" role="status">
          Picking your characters…
        </p>
      )}

      {phase === 'error' && (
        <div className="pp-panel">
          <p className="pp-error" role="alert">
            {errorMessage}
          </p>
          <button type="button" onClick={() => setRetryCount((c) => c + 1)} className="btn btn-primary">
            Retry
          </button>
        </div>
      )}

      {(phase === 'playing' || phase === 'over') && (
        <>
          <p className="pp-target" aria-label={`Target pinyin ${target}`}>
            Find the tile reading{' '}
            <span className="pp-target-row">
              <strong className="pp-target-pinyin">{target}</strong>
              {/* CYJ-62 (CYJ-57 pattern): hear the target pronounced; the
                  helper's cancel-before-speak makes a re-click replay.
                  CYJ-68: speak the matching CHARACTER (same input Pinyin
                  Quest uses) — zh voices read characters reliably, the
                  tone-marked pinyin string only inconsistently. CYJ-69: the
                  lookup skips green tiles; a fully matched grid (post-win)
                  falls back to the pinyin string. */}
              <button
                type="button"
                className="pp-speak"
                aria-label="Hear it pronounced"
                onClick={() =>
                  speakChinese(
                    unmatchedTiles(tiles).find((t) => isMatch(t, target))?.char ?? target,
                  )
                }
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
            </span>
          </p>
          <div className="pp-grid" role="group" aria-label="Character tiles">
            {tiles.map((tile) => (
              <button
                key={tile.char}
                type="button"
                onClick={() => tap(tile)}
                disabled={phase !== 'playing' || tile.matched === true}
                className={[
                  'pp-tile',
                  shaken === tile.char ? 'pp-tile--shake' : '',
                  hinted.includes(tile.char) ? 'pp-tile--hint' : '',
                  tile.matched === true ? 'pp-tile--matched' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {tile.char}
              </button>
            ))}
          </div>
        </>
      )}

      {phase === 'over' && (
        <div className="pp-over">
          <p className="pp-over-kicker">{overKind === 'win' ? 'Grid cleared!' : 'Out of hearts!'}</p>
          <p className="pp-over-score mono" aria-label={`Final score ${score}`}>
            {score}
          </p>
          <p className="pp-over-line">
            {overKind === 'win'
              ? `Every tile popped — ${GRID_TILES} for ${GRID_TILES}!`
              : `You popped ${poppedRef.current.size} of ${GRID_TILES} tiles.`}
          </p>
          <p className="pp-mastery">
            Mastery: {poppedRef.current.size} of {gridCharsRef.current.length} characters matched.
          </p>
          <p className="pp-mastery">
            {missedChars.length > 0
              ? `Next step: practice ${missedChars.slice(0, 3).join(' ')} on your next run.`
              : 'Next step: try Pinyin Quest in the Game Plaza to test your reading.'}
          </p>
          {saveState === 'saving' && (
            <p className="pp-status" role="status">
              Saving your results…
            </p>
          )}
          {saveState === 'failed' && (
            <div className="pp-save-error">
              <p className="pp-error" role="alert">
                {saveError}
              </p>
              <button type="button" onClick={() => saveRound()} className="btn btn-outline">
                Retry save
              </button>
            </div>
          )}
          <div className="pp-over-actions">
            <button type="button" onClick={() => setRetryCount((c) => c + 1)} className="btn btn-primary">
              Play again
            </button>
            {/* CYJ-78/CYJ-131: "Return to Game Plaza" matches every other
                quest's completion view. Embedded: onExit collapses the game
                Modal — on the /games/pinyin-pop deep link closePinyinPop also
                navigates home, where a bare <Link to="/"> would leave the
                modal open. Standalone: navigate home directly. No
                confirmation — unlike End Game, the round is already over and
                saved. */}
            {embedded && onExit ? (
              <button type="button" onClick={onExit} className="push-btn push-btn--ghost">
                Return to Game Plaza
              </button>
            ) : (
              <Link to="/" className="push-btn push-btn--ghost">
                Return to Game Plaza
              </Link>
            )}
          </div>
        </div>
      )}

      {/* CYJ-62/CYJ-91: End Game sits below the play area so the top status
          row fits a 390px modal without horizontal overflow. Quits the run
          via onExit without touching phase, so the phase==='over' save effect
          cannot fire — nothing persists. Kept visible in every phase except
          'over' (CYJ-131: the completion view renders exactly Play Again +
          Return to Game Plaza) so the non-dismissable embedded modal can
          still never trap the user on a load error. CYJ-74: the tap routes
          through the confirmation dialog below; only 确认 ("End game") quits. */}
      {embedded && onExit && phase !== 'over' && (
        <div className="pp-end">
          <button type="button" onClick={() => setConfirmEndOpen(true)} className="btn btn-outline">
            End Game
          </button>
        </div>
      )}

      {/* CYJ-74: the CYJ-47 confirmation, verbatim — same copy and
          确认/取消 buttons as Pinyin Quest. Default dismissable keeps the ✕,
          Escape, and backdrop-click paths as dismiss-and-resume (AC #4); this
          inner dialog sits inside the outer CYJ-71 game Modal, whose locked
          dismissal stays untouched (AC #6). Rendered only where the End Game
          button itself renders, so the standalone route is unchanged. */}
      {embedded && onExit && (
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
      )}
    </Shell>
  )
}
