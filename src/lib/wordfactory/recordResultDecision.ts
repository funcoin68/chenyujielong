/**
 * CYJ-99 Word Factory record-result decision layer (AC #6). Builds one
 * batch of learner-scoped answer rows for a single PostgREST insert after
 * Q10. CYJ-100: completed runs also insert one game_results row (via
 * charquest's gameResultInsertRow + awardXpDecision) before the answer batch
 * and return sessionId / xpAwarded / totalXp alongside recorded.
 */
import { clampResultTimestamp } from '../charquest/recordResultDecision.ts'

export { clampResultTimestamp }
export type RecordResultDecision = {
  status: 201 | 400 | 500
  body:
    | { recorded: number; sessionId?: string; xpAwarded?: number; totalXp?: number }
    | { error: string }
}

export interface WordAnswerInsertRow {
  user_id: string
  word: string
  correct: boolean
  answered_at: string
}

/** One insert row per submitted word; user_id is ALWAYS the session-derived caller id. */
export function wordAnswerInsertRows(
  userId: string,
  timestamp: string,
  result: Record<string, 'y' | 'n'>,
): WordAnswerInsertRow[] {
  return Object.entries(result).map(([word, outcome]) => ({
    user_id: userId,
    word,
    correct: outcome === 'y',
    answered_at: timestamp,
  }))
}

export function recordResultDecision(args: {
  unknownWords: string[]
  recorded: number | null
  sessionId?: string
  xpAwarded?: number
  totalXp?: number
}): RecordResultDecision {
  if (args.unknownWords.length > 0) {
    return { status: 400, body: { error: `unknown words: ${args.unknownWords.join(', ')}` } }
  }
  if (args.recorded === null) {
    return { status: 500, body: { error: 'result recording failed' } }
  }
  return {
    status: 201,
    body: {
      recorded: args.recorded,
      ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
      ...(args.xpAwarded !== undefined ? { xpAwarded: args.xpAwarded } : {}),
      ...(args.totalXp !== undefined ? { totalXp: args.totalXp } : {}),
    },
  }
}
