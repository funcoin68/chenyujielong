/**
 * Char Quest result-body parser (CYJ-45). Transport-free so Vitest and the
 * Deno Edge Function share it verbatim (imported with explicit .ts
 * extensions). Validates the POST /result payload shape; the Edge Function
 * maps {ok:false} to 400 — malformed input is never a 500 (AC #3).
 */

// Mirrors the public.game_type PG enum (migration 20261208123732_char_quest,
// value 'pinyin_quest' added by 20261209022538_pinyin_quest_enum (CYJ-49),
// value 'pinyin_pop' added by 20261209120000_pinyin_pop_enum (CYJ-60),
// value 'word_factory' added by 20261213000002_word_factory_game_type (CYJ-100),
// value 'dictation_pro' added by 20261213000004_dictation_pro_game_type (CYJ-105),
// value 'reading_nook' added by 20261230000000_reading_nook_game_type (CYJ-127)).
// Same drift-discipline as RULES in src/lib/room/createRoom.ts: the DB enum
// is authoritative and new values require a migration; this list is the
// parser's copy so malformed game_type values are a 400, never a DB error.
export const GAME_TYPES = [
  'char_quest',
  'pinyin_quest',
  'pinyin_pop',
  'word_factory',
  'dictation_pro',
  'reading_nook',
] as const
export type GameType = (typeof GAME_TYPES)[number]

// Realistic quiz sets are far smaller. The cap bounds the known-character
// in-list URL length at validation time, where oversized input belongs
// (400, never a downstream 500).
export const MAX_RESULTS = 200

export type CharacterOutcome = 'y' | 'n'

export interface ParsedResult {
  gameType: GameType
  timestamp: string
  result: Record<string, CharacterOutcome>
  score: string
}

export type ParseResultBodyResult =
  | { ok: true; result: ParsedResult }
  | { ok: false; reason: string }

// The DB CHECK constraint (migration 20261208200000_game_results) enforces
// the same shape; this copy makes a malformed score a 400, never a DB error.
const SCORE_PATTERN = /^\d+\/\d+$/

/**
 * Validates {game_type, timestamp, result, score}. result is a plain object
 * mapping each quizzed character to 'y'/'n'. JSON text CAN carry duplicate
 * keys ({"一":"y","一":"n"}); JSON.parse resolves them last-key-wins BEFORE
 * this parser runs, so by the time we see the object a duplicated character
 * has already been silently collapsed to one entry — the old duplicate check
 * is moot here, and the surviving value is what gets stored and scored.
 * score is
 * "N/M" text that must agree with the result object — N = the 'y' count,
 * M = the key count — so a stored row can never contradict its own payload.
 */
export function parseResultBody(input: unknown): ParseResultBodyResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reason: 'request body must be a JSON object' }
  }
  const body = input as Record<string, unknown>

  if (typeof body.game_type !== 'string' || !(GAME_TYPES as readonly string[]).includes(body.game_type)) {
    return { ok: false, reason: `game_type must be one of: ${GAME_TYPES.join(', ')}` }
  }

  if (typeof body.timestamp !== 'string' || body.timestamp === '' || Number.isNaN(Date.parse(body.timestamp))) {
    return { ok: false, reason: 'timestamp must be a parseable date string' }
  }

  if (typeof body.result !== 'object' || body.result === null || Array.isArray(body.result)) {
    return { ok: false, reason: "result must be an object mapping each character to 'y' or 'n'" }
  }
  const entries = Object.entries(body.result as Record<string, unknown>)
  if (entries.length === 0) {
    return { ok: false, reason: 'result must map at least one character' }
  }
  if (entries.length > MAX_RESULTS) {
    return { ok: false, reason: `result must have at most ${MAX_RESULTS} entries` }
  }
  const result: Record<string, CharacterOutcome> = {}
  for (const [character, outcome] of entries) {
    // Single code point, same rule as parseLlmCharacterList (rule 7 — one
    // character validator). The filter-syntax characters are rejected because
    // the character reaches a PostgREST in.(...) quoted list downstream; a `"`
    // would break out of the quoting and turn an unknown character into a
    // query error (500), which AC #3 forbids. `\` is rejected alongside them:
    // it is PostgREST's in-list escape character, so a lone backslash is
    // parser-ambiguous there — a quiz character never needs it.
    if (Array.from(character).length !== 1 || '"(),\\'.includes(character)) {
      return { ok: false, reason: 'each result character must be a single character' }
    }
    if (outcome !== 'y' && outcome !== 'n') {
      return { ok: false, reason: "each result value must be 'y' or 'n'" }
    }
    result[character] = outcome
  }

  if (typeof body.score !== 'string' || !SCORE_PATTERN.test(body.score)) {
    return { ok: false, reason: 'score must be text in "N/M" form (e.g. "7/10")' }
  }
  const [correct, total] = body.score.split('/').map(Number)
  const yCount = entries.filter(([, outcome]) => outcome === 'y').length
  if (correct !== yCount || total !== entries.length) {
    return {
      ok: false,
      reason: `score must match the result object (${yCount}/${entries.length})`,
    }
  }

  return {
    ok: true,
    result: {
      gameType: body.game_type as GameType,
      timestamp: body.timestamp,
      result,
      score: body.score,
    },
  }
}
