/**
 * Char Quest record-result decision layer (CYJ-41). Transport-free so Vitest
 * and the Deno Edge Function share it verbatim. The Edge Function checks the
 * submitted characters against chinese_characters BEFORE inserting, so the
 * FK can never fire on client input — an unknown character is a 400 here,
 * never a 500 (AC #3).
 */

export type RecordResultDecision = {
  status: 201 | 400 | 500
  body: { sessionId: string } | { error: string }
}

export interface QuizSessionInsertRow {
  user_id: string
  game_type: string
  score: number
  played_at: string
}

/**
 * Builds the quiz_sessions insert row. user_id is ALWAYS the session-derived
 * caller id — the AC #9 write-scoping boundary. It lives here (not inline in
 * the transport) so the scoping is Vitest-covered; the Edge Function uses
 * this builder verbatim, so a stored row can never carry another user's id.
 */
export function quizSessionInsertRow(
  userId: string,
  gameType: string,
  score: number,
  playedAt: string,
): QuizSessionInsertRow {
  return { user_id: userId, game_type: gameType, score, played_at: playedAt }
}

/**
 * Maps the record-result outcome to the HTTP response. `unknownCharacters`
 * are the submitted characters with no chinese_characters row; `inserted`
 * carries the stored session id on success, or null when a PostgREST insert
 * failed (loud 500, rule 12).
 */
export function recordResultDecision(args: {
  unknownCharacters: string[]
  inserted: { sessionId: string } | null
}): RecordResultDecision {
  if (args.unknownCharacters.length > 0) {
    return { status: 400, body: { error: `unknown characters: ${args.unknownCharacters.join(', ')}` } }
  }
  if (!args.inserted) {
    return { status: 500, body: { error: 'result recording failed' } }
  }
  return { status: 201, body: { sessionId: args.inserted.sessionId } }
}
