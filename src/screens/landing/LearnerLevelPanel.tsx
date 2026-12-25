import { learnerLevelForXp } from '../../lib/progress/learnerLevel.ts'
import type { LearnerProgressState } from '../../quest/useLearnerProgress'

/** CYJ-84 panel extracted in CYJ-89 so Landing #progress and the Profile
 *  modal render the same live level card from one shared progress state. */
export function LearnerLevelPanel({
  state,
  onRetry,
}: {
  state: LearnerProgressState
  onRetry: () => void
}) {
  const level = state.status === 'ready' ? learnerLevelForXp(state.totalXp) : null

  // is-in is set directly (GamePlaza convention) because this panel mounts
  // after Landing's useReveal pass, once the session resolves to signed-in.
  return (
    <div className="rise is-in game-card lz-panel">
      <div className="lz-panel-head">
        <p className="lz-h3">Your level</p>
        {level && (
          <span className={`game-chip lz-level-badge${level.isMax ? ' lz-level-badge--max' : ''}`}>
            Level {level.levelLabel}
          </span>
        )}
      </div>
      {state.status === 'loading' && (
        <p className="lz-level-status" role="status">
          Loading your progress…
        </p>
      )}
      {state.status === 'error' && (
        <div className="lz-level-error">
          <p role="alert">
            Could not load your progress. {state.message}
          </p>
          <button
            type="button"
            className="push-btn push-btn--ghost lz-level-retry"
            onClick={onRetry}
          >
            Retry
          </button>
        </div>
      )}
      {level && (
        <div className="lz-level-body">
          <progress
            className="lz-level-bar"
            // @types/react omits ProgressHTMLAttributes.min; spread keeps the
            // explicit min="0" attribute on the native element.
            {...{ min: level.barMin }}
            max={level.barMax}
            value={level.barValue}
            aria-label="XP progress to next level"
          />
          <div className="lz-level-meta">
            <span className="mono">{level.totalXp} XP</span>
            <span className={`lz-level-helper${level.isMax ? ' lz-level-helper--max' : ''}`}>
              {level.helperText}
            </span>
          </div>
        </div>
      )}
      <p className="lz-panel-note mono">
        * Earned from your saved quest results. First-time sets award 15, 25, or
        40 XP by difficulty; repeats award 0 XP. Per-answer XP by quest and
        question tier (4–85 XP) is rolling out and will replace the set awards.
      </p>
    </div>
  )
}
