/**
 * Char Quest next-set decision layer (CYJ-41). Transport-free so Vitest and
 * the Deno Edge Function share it verbatim. The Edge Function owns the LLM
 * HTTP call; this layer receives the parsed LLM output (or null on any
 * failure) plus the caller's recent history and decides the response.
 *
 * based_on_sessions carries exactly the ids of the history rows it was given
 * — the transport loads them filtered by the session-derived user_id, so one
 * user's response can never reference another user's sessions (AC #9).
 *
 * CYJ-64: this layer owns the response mapping — every returned character
 * carries only its FIRST pinyin entry (the DB keeps the full list).
 *
 * CYJ-93: retakes for ALL three games cap previous-run (history[0])
 * characters at ~33% correct / ~66% incorrect, superseding CYJ-66's
 * perfect-run hard exclusion and CYJ-92's all-seen Pinyin Quest exclusion.
 * Shortfalls fill from unseen eligible rows first, then other seen rows,
 * recycling rotated eligible rows when the pool is exhausted.
 */

import { deterministicSet } from './deterministicSet.ts'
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

export interface ReinforcementCaps {
  maxCorrect: number
  maxWrong: number
}

/**
 * CYJ-93: ~33% correct / ~66% incorrect caps on characters from the most
 * recent run (`history[0]`), leaving the rest of the round for unseen/other
 * eligible characters. Size 3 yields 1 correct + 2 incorrect.
 */
export function reinforcementCaps(recent: SessionHistoryEntry | undefined, size: number): ReinforcementCaps {
  const outcomes = new Map(recent?.results.map((r) => [r.character, r.correct]))
  const correct = [...outcomes.values()].filter(Boolean).length
  const wrong = outcomes.size - correct
  return {
    maxCorrect: correct === 0 ? 0 : Math.min(Math.ceil(size / 3), Math.max(1, Math.round(correct / 3))),
    maxWrong: wrong === 0 ? 0 : Math.min(size - 1, wrong, Math.max(2, Math.floor((wrong * 2) / 3))),
  }
}

/**
 * CYJ-94: size-10 Pinyin Quest retakes target an exact 3-correct /
 * 7-incorrect split from `history[0]`, clamped to the categories actually
 * present in that run (a short/missing category leaves slots for unseen then
 * other-seen fill). Returns null for other game sizes or empty outcomes.
 */
export function pinyinQuestRetakeTarget(
  recent: SessionHistoryEntry | undefined,
  size: number,
): ReinforcementCaps | null {
  if (size !== 10) return null
  const outcomes = new Map(recent?.results.map((r) => [r.character, r.correct]))
  const correct = [...outcomes.values()].filter(Boolean).length
  const wrong = outcomes.size - correct
  if (correct === 0 && wrong === 0) return null
  const maxCorrect = Math.min(3, correct)
  return { maxCorrect, maxWrong: Math.min(7, wrong, size - maxCorrect) }
}

/**
 * Builds the PostgREST path for the caller's recent history (CYJ-45). The
 * userId is the SESSION-derived id (never client input) and the filter is
 * always user_id=eq.<caller> — this is the read-scoping boundary. The
 * last-5 selection lives here: order="timestamp".desc&limit=5 IS the "5 most
 * recent" rule (AC #4: 5+ rows → exactly the 5 most recent; AC #5: 1–4 rows
 * → PostgREST returns all of them; 0 rows → the no-history branch below).
 * "timestamp" is a quoted reserved word; only the order clause needs it —
 * PostgREST does NOT require ordering columns in the select list, and the
 * row consumer (gameResultRowToHistoryEntry) reads only id + result + score,
 * so the select list stays minimal. The quoting is Vitest-locked so a regression
 * fails here, not in production. Verified live against PostgREST 16.7
 * (docker postgrest/postgrest): this exact order clause returns 200 with
 * rows in descending timestamp order. The Edge Function uses this builder
 * verbatim.
 *
 * CYJ-49: the game_enum filter is the per-game scoping boundary — each game
 * passes only its OWN last-5 results to the Kimi prompt (AC #8). gameType is
 * typed as the validated GameType enum so only a known enum value can reach
 * the query string.
 */
export function recentSessionsPath(userId: string, gameType: GameType): string {
  return (
    `/game_results?user_id=eq.${userId}` +
    `&game_enum=eq.${gameType}` +
    '&select=id,result,score' +
    '&order="timestamp".desc&limit=5'
  )
}

/** One game_results row as PostgREST returns it for the history query. */
export interface GameResultRow {
  id: string
  score: string
  result: Record<string, string>
}

/**
 * Maps a stored game_results row (jsonb result: character → 'y'/'n') to the
 * SessionHistoryEntry shape the prompt builder, the deterministic fallback,
 * and the exclusion logic already consume — so llmPrompt.ts and
 * deterministicSet.ts need no changes (CYJ-45).
 */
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
 * - No history: deterministic set of ONLY complexity-1 characters (AC #4 is
 *   exclusive — a short complexity-1 pool yields a short set, never padding
 *   with higher complexity). No LLM call was made, so fallback is false
 *   (deterministic is the designed behavior here).
 * - History + LLM output yielding exactly `size` known, deduped characters
 *   within the CYJ-93 previous-run caps: the LLM-derived set (LLM order
 *   preserved), fallback false. Over-cap or short LLM output falls through.
 * - History + missing/invalid/short/over-cap LLM output: deterministic
 *   reinforcement composition (up to `maxCorrect` correct + `maxWrong` wrong
 *   from `history[0]`, then unseen rows, then other seen rows, rotated by
 *   CYJ-67 outcome depth on exhaustion), fallback true.
 *
 * CYJ-64: every returned row carries pinyin sliced to its first entry, and
 * pool rows with an empty pinyin list are dropped up front — the client
 * transport rejects empty pinyin arrays, so one bad DB row must not poison a
 * round.
 */
export function nextSetDecision(args: {
  history: SessionHistoryEntry[]
  pool: CharacterPoolRow[]
  size: number
  llmOutput: string[] | null
  game?: GameType
}): NextSetDecision {
  const { history, size, llmOutput } = args
  const pool = args.pool.filter((row) => row.pinyin.length > 0)
  const basedOnSessions = history.map((h) => h.sessionId)

  if (history.length === 0) {
    const beginnerPool = pool.filter((row) => row.complexity === 1)
    return {
      status: 200,
      body: {
        characters: deterministicSet(beginnerPool, new Set(), size).map(responseRow),
        based_on_sessions: [],
        fallback: false,
      },
    }
  }

  const recent = history[0]
  const pinyinTarget = args.game === 'pinyin_quest' ? pinyinQuestRetakeTarget(recent, size) : null
  const { maxCorrect, maxWrong } = pinyinTarget ?? reinforcementCaps(recent, size)
  const recentOutcomes = new Map(recent.results.map((r) => [r.character, r.correct]))
  const recentCorrect = new Set([...recentOutcomes].filter(([, ok]) => ok).map(([c]) => c))
  const recentWrong = new Set([...recentOutcomes].filter(([, ok]) => !ok).map(([c]) => c))
  const seenCharacters = new Set(history.flatMap((h) => h.results.map((r) => r.character)))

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
    const correctCount = top.filter((r) => recentCorrect.has(r.character)).length
    const wrongCount = top.filter((r) => recentWrong.has(r.character)).length
    const splitMatches = pinyinTarget
      ? correctCount === maxCorrect && wrongCount === maxWrong
      : correctCount <= maxCorrect && wrongCount <= maxWrong
    if (top.length === size && splitMatches) {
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

  const rotationWindow = pool.length - size + 1
  const recordedOutcomes = history.reduce((n, h) => n + h.results.length, 0)
  const rotationOffset = rotationWindow > 0 ? recordedOutcomes % rotationWindow : 0

  const picked = new Set<string>()
  const takeRecent = (chars: Set<string>, cap: number) => {
    if (cap <= 0) return []
    const rows = deterministicSet(pool.filter((r) => chars.has(r.character)), picked, cap, rotationOffset)
    for (const row of rows) picked.add(row.character)
    return rows
  }
  const reinforcement = [
    ...takeRecent(recentCorrect, maxCorrect),
    ...takeRecent(recentWrong, Math.min(maxWrong, size - picked.size)),
  ]
  const fill = (unseenOnly: boolean) => {
    const remaining = size - picked.size
    if (remaining <= 0) return []
    const source = unseenOnly ? pool : pool.filter((r) => seenCharacters.has(r.character))
    const exclude = unseenOnly ? new Set([...seenCharacters, ...picked]) : picked
    const rows = deterministicSet(source, exclude, remaining, unseenOnly ? 0 : rotationOffset)
    for (const row of rows) picked.add(row.character)
    return rows
  }
  const characters = [...reinforcement, ...fill(true), ...fill(false)]
  return {
    status: 200,
    body: {
      characters: characters.map(responseRow),
      based_on_sessions: basedOnSessions,
      fallback: true,
    },
  }
}
