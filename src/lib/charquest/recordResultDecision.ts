/**
 * Char Quest record-result decision layer (CYJ-45). Transport-free so Vitest
 * and the Deno Edge Function share it verbatim. The Edge Function checks the
 * submitted characters against chinese_characters BEFORE inserting (the jsonb
 * result column has no FK), so an unknown character is a 400 here, never a
 * 500 (AC #3).
 */

import type { XpAward } from './awardXpDecision.ts'

export type RecordResultDecision = {
  status: 201 | 400 | 500
  body: { sessionId: string; xpAwarded?: number; totalXp?: number } | { error: string }
}

export interface GameResultInsertRow {
  user_id: string
  game_enum: string
  timestamp: string
  result: Record<string, 'y' | 'n'>
  score: string
  set_key: string | null
  set_difficulty: XpAward['setDifficulty']
  xp_awarded: number
}

// Max age/skew tolerated on a client-supplied result timestamp (review round
// 2). The stored timestamp is the ordering key of the caller's last-10
// history window (recentSessionsPath), so an unclamped far-future value
// would pin a row into every future window and a far-past one would evict
// rows from it. Impact is confined to the caller's own rows, but the stored
// ordering key is server-bounded anyway.
export const TIMESTAMP_MAX_SKEW_MS = 5 * 60_000

/**
 * Clamps a parseResultBody-validated timestamp to now ± TIMESTAMP_MAX_SKEW_MS.
 * `now` is injectable so the clamp is Vitest-lockable without fake timers;
 * the Edge Function calls this with the wall clock before insert.
 */
export function clampResultTimestamp(timestamp: string, now: Date = new Date()): string {
  const ms = Date.parse(timestamp) // parseResultBody already rejected unparseable input
  const nowMs = now.getTime()
  return new Date(Math.min(Math.max(ms, nowMs - TIMESTAMP_MAX_SKEW_MS), nowMs + TIMESTAMP_MAX_SKEW_MS)).toISOString()
}

/**
 * Builds the game_results insert row — exactly one row per finished round
 * (AC #2). user_id is ALWAYS the session-derived caller id — the write-
 * scoping boundary. It lives here (not inline in the transport) so the
 * scoping is Vitest-covered; the Edge Function uses this builder verbatim,
 * so a stored row can never carry another user's id.
 */
export function gameResultInsertRow(
  userId: string,
  gameEnum: string,
  timestamp: string,
  result: Record<string, 'y' | 'n'>,
  score: string,
  award: XpAward = { setKey: null, setDifficulty: null, xpAwarded: 0 },
): GameResultInsertRow {
  return {
    user_id: userId,
    game_enum: gameEnum,
    timestamp,
    result,
    score,
    set_key: award.setKey,
    set_difficulty: award.setDifficulty,
    xp_awarded: award.xpAwarded,
  }
}

/**
 * Maps the record-result outcome to the HTTP response. `unknownCharacters`
 * are the submitted characters with no chinese_characters row; `inserted`
 * carries the stored row id (plus the additive CYJ-84 xpAwarded / totalXp)
 * on success, or null when the PostgREST insert failed (loud 500, rule 12).
 */
export function recordResultDecision(args: {
  unknownCharacters: string[]
  inserted: { sessionId: string; xpAwarded?: number; totalXp?: number } | null
}): RecordResultDecision {
  if (args.unknownCharacters.length > 0) {
    return { status: 400, body: { error: `unknown characters: ${args.unknownCharacters.join(', ')}` } }
  }
  if (!args.inserted) {
    return { status: 500, body: { error: 'result recording failed' } }
  }
  const { sessionId, xpAwarded, totalXp } = args.inserted
  return {
    status: 201,
    body: {
      sessionId,
      ...(xpAwarded !== undefined ? { xpAwarded } : {}),
      ...(totalXp !== undefined ? { totalXp } : {}),
    },
  }
}
