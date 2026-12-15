/**
 * Char Quest next-set decision layer (CYJ-41, adaptive tiers in CYJ-107).
 * Transport-free so Vitest and the Deno Edge Function share it verbatim. The
 * Edge Function owns the LLM HTTP call; this layer receives the parsed LLM
 * output (or null on any failure) plus the caller's recent history and the
 * full-quest seen/review arrays from the quest_set_context RPC.
 *
 * based_on_sessions carries exactly the ids of the <=10 history rows it was
 * given — the transport loads them filtered by the session-derived user_id
 * and game_enum, so one user's or one quest's response can never reference
 * another's sessions (CYJ-49, AC #1/#5).
 *
 * CYJ-64: this layer owns the response mapping — every returned character
 * carries only its FIRST pinyin entry (the DB keeps the full list), and pool
 * rows with an empty pinyin list are dropped up front.
 *
 * CYJ-107: supersedes CYJ-93's 33%/66% previous-run caps and CYJ-94's 3/7
 * Pinyin Quest split. Composition is governed by complexityTier.ts: >=80%
 * pooled accuracy across the latest <=10 sets + full current-tier coverage
 * advances one tier; sets carry up to 2 missed review items + target-tier
 * base items; Kimi's output is accepted only when it satisfies that same
 * composition, otherwise falling back deterministically (fallback: true).
 */

import {
  QUEST_WINDOW_SIZE,
  composeQuestSet,
  isValidLlmQuestSet,
} from './complexityTier.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { GameType } from './parseResultBody.ts'

export interface SessionHistoryEntry {
  sessionId: string
  score: string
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
 * Builds the PostgREST path for the caller's recent history (CYJ-45). The
 * userId is the SESSION-derived id (never client input) and the filter is
 * always user_id=eq.<caller> — this is the read-scoping boundary. The
 * last-10 selection lives here: order="timestamp".desc&limit=10 IS the
 * "10 most recent" rule (AC #1: 10+ rows → exactly the 10 most recent; fewer
 * → all available). "timestamp" is a quoted reserved word; only the order
 * clause needs it — PostgREST does NOT require ordering columns in the select
 * list, and the row consumer (gameResultRowToHistoryEntry) reads only
 * id + result + score, so the select list stays minimal.
 *
 * CYJ-49: the game_enum filter is the per-game scoping boundary — each game
 * passes only its OWN last-10 results to the Kimi prompt (AC #5). gameType is
 * typed as the validated GameType enum so only a known enum value can reach
 * the query string.
 */
export function recentSessionsPath(userId: string, gameType: GameType): string {
  return (
    `/game_results?user_id=eq.${userId}` +
    `&game_enum=eq.${gameType}` +
    '&select=id,result,score' +
    `&order="timestamp".desc&limit=${QUEST_WINDOW_SIZE}`
  )
}

/** One game_results row as PostgREST returns it for the history query. */
export interface GameResultRow {
  id: string
  score: string
  result: Record<string, string>
}

/** Maps a stored game_results row (jsonb result: character → 'y'/'n'). */
export function gameResultRowToHistoryEntry(row: GameResultRow): SessionHistoryEntry {
  return {
    sessionId: row.id,
    score: row.score,
    results: Object.entries(row.result).map(([character, outcome]) => ({
      character,
      correct: outcome === 'y',
    })),
  }
}

/**
 * Maps a pool row to its API response shape (CYJ-64): the DB stores the full
 * reading list, but the response contract exposes only the FIRST pinyin entry
 * so the quiz's correct answer is unambiguous. The wire shape stays
 * `pinyin: string[]` of length ≤ 1 — no client or transport change.
 */
function responseRow(row: CharacterPoolRow): CharacterPoolRow {
  return { ...row, pinyin: row.pinyin.slice(0, 1) }
}

/**
 * Maps history + pool + LLM output to the next-set response.
 *
 * - No history: deterministic set of ONLY complexity-1 characters (never
 *   padded with higher complexity). No LLM call was made, so fallback is false.
 * - History + valid LLM output (exact `size` known deduped characters, all
 *   required review items, non-review slots at targetTier or higher only when
 *   targetTier is exhausted): the LLM-derived set in LLM order, fallback false.
 * - History + missing/invalid/short LLM output: deterministic review +
 *   target-tier composition from complexityTier.ts, fallback true.
 */
export function nextSetDecision(args: {
  history: SessionHistoryEntry[]
  pool: CharacterPoolRow[]
  size: number
  llmOutput: string[] | null
  game?: GameType
  seenCharacters?: readonly string[]
  reviewCharacters?: readonly string[]
}): NextSetDecision {
  const history = args.history.slice(0, QUEST_WINDOW_SIZE)
  const { size, llmOutput } = args
  const pool = args.pool.filter((row) => row.pinyin.length > 0)
  const basedOnSessions = history.map((h) => h.sessionId)
  const composed = composeQuestSet({
    history,
    pool,
    size,
    ...(args.seenCharacters !== undefined ? { seenCharacters: args.seenCharacters } : {}),
    ...(args.reviewCharacters !== undefined ? { reviewCharacters: args.reviewCharacters } : {}),
  })

  if (history.length === 0) {
    return {
      status: 200,
      body: {
        characters: composed.characters.map(responseRow),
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
    const top = picked.slice(0, size)
    if (
      isValidLlmQuestSet({
        picked: top,
        pool,
        size,
        targetTier: composed.targetTier,
        requiredReview: composed.requiredReview,
      })
    ) {
      return {
        status: 200,
        body: {
          characters: top.map(responseRow),
          based_on_sessions: basedOnSessions,
          fallback: false,
        },
      }
    }
  }

  return {
    status: 200,
    body: {
      characters: composed.characters.map(responseRow),
      based_on_sessions: basedOnSessions,
      fallback: true,
    },
  }
}
