/**
 * Char Quest result-body parser (CYJ-41). Transport-free so Vitest and the
 * Deno Edge Function share it verbatim (imported with explicit .ts
 * extensions). Validates the POST /result payload shape; the Edge Function
 * maps {ok:false} to 400 — malformed input is never a 500 (AC #3).
 */

import { POINTS_CORRECT } from '../charQuest.ts'

// Mirrors the public.game_type PG enum (migration 20261208123732_char_quest).
// Same drift-discipline as RULES in src/lib/room/createRoom.ts: the DB enum
// is authoritative and new values require a migration; this list is the
// parser's copy so malformed game_type values are a 400, never a DB error.
export const GAME_TYPES = ['char_quest'] as const
export type GameType = (typeof GAME_TYPES)[number]

export interface CharacterResultInput {
  character: string
  correct: boolean
}

export interface ParsedResult {
  gameType: GameType
  timestamp: string
  score: number
  results: CharacterResultInput[]
}

export type ParseResultBodyResult =
  | { ok: true; result: ParsedResult }
  | { ok: false; reason: string }

/**
 * Validates {game_type, timestamp, score, results}. score is bounded by
 * POINTS_CORRECT per answered character (one definition, rule 7 — imported
 * from src/lib/charQuest.ts). Duplicate characters are rejected here,
 * mirroring the quiz_character_results composite PK so the constraint can
 * never fire on client input.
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

  if (!Array.isArray(body.results)) {
    return { ok: false, reason: 'results must be an array' }
  }
  if (body.results.length === 0) {
    return { ok: false, reason: 'results must be a non-empty array' }
  }
  const results: CharacterResultInput[] = []
  const seen = new Set<string>()
  for (const entry of body.results) {
    if (typeof entry !== 'object' || entry === null) {
      return { ok: false, reason: 'each result must be an object with character and correct' }
    }
    const { character, correct } = entry as Record<string, unknown>
    if (typeof character !== 'string' || character === '') {
      return { ok: false, reason: 'each result must have a non-empty character string' }
    }
    if (typeof correct !== 'boolean') {
      return { ok: false, reason: 'each result must have a boolean correct' }
    }
    if (seen.has(character)) {
      return { ok: false, reason: `duplicate character in results: ${character}` }
    }
    seen.add(character)
    results.push({ character, correct })
  }

  const maxScore = POINTS_CORRECT * results.length
  if (
    typeof body.score !== 'number' ||
    !Number.isInteger(body.score) ||
    body.score < 0 ||
    body.score > maxScore
  ) {
    return { ok: false, reason: `score must be an integer between 0 and ${maxScore}` }
  }

  return {
    ok: true,
    result: {
      gameType: body.game_type as GameType,
      timestamp: body.timestamp,
      score: body.score,
      results,
    },
  }
}
