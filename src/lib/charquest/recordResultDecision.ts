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
