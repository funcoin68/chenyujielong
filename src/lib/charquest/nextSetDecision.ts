/**
 * Char Quest next-set decision layer (CYJ-41). Transport-free so Vitest and
 * the Deno Edge Function share it verbatim. The Edge Function owns the LLM
 * HTTP call; this layer receives the parsed LLM output (or null on any
 * failure) plus the caller's recent history and decides the response.
 *
 * based_on_sessions carries exactly the ids of the history rows it was given
 * — the transport loads them filtered by the session-derived user_id, so one
 * user's response can never reference another user's sessions (AC #9).
 */

import { deterministicSet } from './deterministicSet.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'

export interface SessionHistoryEntry {
  sessionId: string
  results: { character: string; correct: boolean }[]
}

export type NextSetDecision = {
  status: 200
  body: {
    characters: CharacterPoolRow[]
    based_on_sessions: string[]
    fallback: boolean
  }
}

/**
 * Maps history + pool + LLM output to the next-set response.
 *
 * - No history: deterministic complexity-1 set, no LLM call was made, so
 *   fallback is false (deterministic is the designed behavior here, AC #4).
 * - History + LLM output yielding >= size known, deduped characters: the
 *   LLM-derived set (LLM order preserved), fallback false (AC #5).
 * - History + missing/invalid/short LLM output: deterministic set excluding
 *   the characters from the based-on sessions, fallback true (AC #7) — never
 *   an empty or short-and-silent response.
 */
export function nextSetDecision(args: {
  history: SessionHistoryEntry[]
  pool: CharacterPoolRow[]
  size: number
  llmOutput: string[] | null
}): NextSetDecision {
  const { history, pool, size, llmOutput } = args
  const basedOnSessions = history.map((h) => h.sessionId)

  if (history.length === 0) {
    return {
      status: 200,
      body: {
        characters: deterministicSet(pool, new Set(), size),
        based_on_sessions: [],
        fallback: false,
      },
    }
  }

  if (llmOutput) {
    const byCharacter = new Map(pool.map((row) => [row.character, row]))
    const seen = new Set<string>()
    const picked: CharacterPoolRow[] = []
    for (const character of llmOutput) {
      if (seen.has(character)) continue
      const row = byCharacter.get(character)
      if (!row) continue
      seen.add(character)
      picked.push(row)
    }
    if (picked.length >= size) {
      return {
        status: 200,
        body: {
          characters: picked.slice(0, size),
          based_on_sessions: basedOnSessions,
          fallback: false,
        },
      }
    }
  }

  const exclude = new Set(history.flatMap((h) => h.results.map((r) => r.character)))
  return {
    status: 200,
    body: {
      characters: deterministicSet(pool, exclude, size),
      based_on_sessions: basedOnSessions,
      fallback: true,
    },
  }
}
