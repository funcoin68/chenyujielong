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
 * CYJ-66: for pinyin_pop only, a fully-correct most-recent run hard-excludes
 * its characters from the next set in BOTH branches — after a perfect run the
 * next set must never equal the one just completed, even when a temperature-0
 * LLM deterministically echoes it. Char Quest (the default `game`) is
 * byte-for-byte unchanged.
 *
 * CYJ-92: for pinyin_quest only, characters from every recorded outcome in
 * the loaded history (correct or incorrect) are excluded while >= size unseen
 * characters remain; when 1..size-1 unseen remain, all of them lead the set
 * and previously seen characters fill the shortfall; when none remain, the
 * CYJ-67 rotated full-pool set keeps attempts starting.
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
 * - History + LLM output yielding >= size known, deduped characters: the
 *   LLM-derived set (LLM order preserved), fallback false (AC #5). For
 *   pinyin_pop with a fully-correct most-recent run, the LLM picks are also
 *   filtered through that run's characters (CYJ-66); for pinyin_quest, the
 *   LLM picks are filtered through all seen characters in history (CYJ-92).
 * - History + missing/invalid/short LLM output: deterministic set excluding
 *   the characters from the based-on sessions, fallback true (AC #7) — never
 *   an empty or short-and-silent response. If the exclusion covers the whole
 *   pool, an unexcluded deterministic set is returned instead (repeats beat
 *   empty), rotated by the caller's recorded-outcome depth so consecutive
 *   runs never repeat the identical list (CYJ-67). For pinyin_quest, a
 *   sub-size unseen set is topped up with previously seen characters so a
 *   full attempt always starts while any unseen character remains (CYJ-92).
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
  const game = args.game ?? 'char_quest'
  const pool = args.pool.filter((row) => row.pinyin.length > 0)
  const basedOnSessions = history.map((h) => h.sessionId)

  // CYJ-66: history[0] is the most recent run (the transport orders desc).
  // When it is fully correct AND the game is pinyin_pop, its characters are a
  // hard exclusion for every branch below. The length guard keeps an empty
  // result map (no recorded outcomes) from counting as a vacuous "perfect" run.
  const recent = history[0]
  const perfectExclusion =
    game === 'pinyin_pop' && recent && recent.results.length > 0 && recent.results.every((r) => r.correct)
      ? new Set(recent.results.map((r) => r.character))
      : null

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

  // CYJ-92: every character recorded in the caller's loaded history, whether
  // answered correctly ('y') or incorrectly ('n'). pinyin_quest treats both
  // outcomes as seen so a mostly-correct and an entirely-correct run exclude
  // the same prior questions.
  const seenCharacters = new Set(history.flatMap((h) => h.results.map((r) => r.character)))

  if (llmOutput) {
    const byCharacter = new Map(pool.map((row) => [row.character, row]))
    const seen = new Set<string>()
    const picked: CharacterPoolRow[] = []
    for (const character of llmOutput) {
      if (seen.has(character)) continue
      // CYJ-66: a perfect most-recent run's characters are excluded even when
      // the LLM returns them — a below-size surviving pick falls through to
      // the deterministic fallback (never a short-and-silent response).
      if (perfectExclusion?.has(character)) continue
      // CYJ-92: pinyin_quest excludes seen characters from the LLM set too;
      // a below-size surviving pick falls through to the deterministic branch.
      if (game === 'pinyin_quest' && seenCharacters.has(character)) continue
      const row = byCharacter.get(character)
      if (!row) continue
      seen.add(character)
      picked.push(row)
    }
    if (picked.length >= size) {
      return {
        status: 200,
        body: {
          characters: picked.slice(0, size).map(responseRow),
          based_on_sessions: basedOnSessions,
          fallback: false,
        },
      }
    }
  }

  const excludedSet = deterministicSet(pool, seenCharacters, size)
  // CYJ-67 rotation: the pool-exhaustion reset used to return the same
  // complexity-ascending prefix on every call — the freeze behind "identical
  // questions on every run" once a caller's accumulated last-5 history covers
  // the eligible pool (and the LLM fallback path is the designed behavior
  // there, AC #4). Offset the deterministic window by the caller's recorded-
  // outcome depth: RNG-free, never empty, and consecutive runs always advance
  // the window whenever more than one set exists. Degenerate case
  // (pool.length ≤ size): the window collapses to the single possible set.
  const rotationWindow = pool.length - size + 1
  const recordedOutcomes = history.reduce((n, h) => n + h.results.length, 0)
  const rotationOffset = rotationWindow > 0 ? recordedOutcomes % rotationWindow : 0
  let characters: CharacterPoolRow[]
  if (game === 'pinyin_pop') {
    // CYJ-66 pool-exhaustion guard (pinyin_pop only): a sub-size grid hard-errors
    // the client's buildGrid, so repeats beat a short set. Degenerate-data
    // exception only — the realistic pool is far larger than 2× size.
    characters =
      excludedSet.length >= size
        ? excludedSet
        : deterministicSet(pool, new Set(), size, rotationOffset)
  } else if (game === 'pinyin_quest') {
    // CYJ-92 unseen-first composition: a full unseen set when >= size remain;
    // every unseen row followed by seen fillers when 0 < unseen < size (a
    // pool smaller than size returns the whole pool); the CYJ-67 rotated
    // full-pool set when every eligible row has already been seen.
    if (excludedSet.length === size) {
      characters = excludedSet
    } else if (excludedSet.length > 0) {
      const unseenCharacters = new Set(excludedSet.map((row) => row.character))
      const fillers = deterministicSet(pool, unseenCharacters, size - excludedSet.length)
      characters = [...excludedSet, ...fillers]
    } else {
      characters = deterministicSet(pool, new Set(), size, rotationOffset)
    }
  } else {
    // Char Quest keeps its CYJ-41 "empty → unexcluded" rule untouched.
    characters = excludedSet.length > 0 ? excludedSet : deterministicSet(pool, new Set(), size, rotationOffset)
  }
  return {
    status: 200,
    body: {
      characters: characters.map(responseRow),
      based_on_sessions: basedOnSessions,
      fallback: true,
    },
  }
}
