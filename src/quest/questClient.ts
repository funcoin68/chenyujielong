/**
 * Client for the char-quest Edge Function's next-set endpoint (CYJ-43).
 * Client-only: deliberately NOT in src/lib/, which is shared verbatim with
 * the Deno Edge Function (onboarding pack §6).
 */
import { FUNCTIONS_URL } from '../config'
import { readSessionToken } from '../auth/sessionToken'
import { GAME_TYPES } from '../lib/charquest/parseResultBody'
import type { GameType } from '../lib/charquest/parseResultBody'

/** One row of the next-set response (CharacterPoolRow in src/lib/charquest/). */
export interface NextSetCharacter {
  character: string
  pinyin: string[]
  complexity: number
}

export type FetchNextSetResult =
  | { kind: 'ok'; characters: NextSetCharacter[] }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/** The POST /char-quest/result body (CYJ-45); validated server-side by parseResultBody. */
export interface SaveResultPayload {
  game_type: GameType
  timestamp: string
  result: Record<string, 'y' | 'n'>
  score: string
}

export type SaveResultResult =
  | { kind: 'ok' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/** CYJ-84: dispatched on window after saveResult persists a new round so
 *  mounted progress panels refetch without a manual browser refresh. */
export const PROGRESS_CHANGED_EVENT = 'cyj:progress-changed'

export type FetchLearnerProgressResult =
  | { kind: 'ok'; totalXp: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/** CYJ-122: one UTC day's aggregates keyed by game enum; null = no activity. */
export type WeeklyQuestDay = {
  [game: string]: { rounds: number; correct: number; answers: number }
} | null

export type FetchWeeklyProgressResult =
  | { kind: 'ok'; days: WeeklyQuestDay[]; todayIndex: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

function isValidWeeklyDay(entry: unknown): entry is NonNullable<WeeklyQuestDay> {
  if (typeof entry !== 'object' || entry === null) return false
  for (const [game, tally] of Object.entries(entry as Record<string, unknown>)) {
    if (!(GAME_TYPES as readonly string[]).includes(game)) return false
    if (typeof tally !== 'object' || tally === null) return false
    const t = tally as Record<string, unknown>
    for (const key of ['rounds', 'correct', 'answers'] as const) {
      if (typeof t[key] !== 'number' || !Number.isInteger(t[key]) || (t[key] as number) < 0) {
        return false
      }
    }
    if ((t.correct as number) > (t.answers as number)) return false
  }
  return true
}

/**
 * CYJ-84: fetch the signed-in learner's summed XP from GET /char-quest/progress.
 * A malformed or negative totalXp is an error result, never silent 0 XP.
 */
export async function fetchLearnerProgress(): Promise<FetchLearnerProgressResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/char-quest/progress`, {
      credentials: 'include',
      headers: token ? { 'x-cyj-session': token } : {},
    })
  } catch (err) {
    return { kind: 'error', message: `network error: ${String(err)}` }
  }
  if (res.status === 401) {
    await res.body?.cancel()
    return { kind: 'unauthorized' }
  }
  let body: { totalXp?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON body — fall through to status / shape checks */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not load your progress${detail}` }
  }
  if (
    typeof body.totalXp !== 'number' ||
    !Number.isFinite(body.totalXp) ||
    body.totalXp < 0
  ) {
    return { kind: 'error', message: 'game server returned an invalid response' }
  }
  return { kind: 'ok', totalXp: body.totalXp }
}

/**
 * CYJ-122: fetch the signed-in learner's current-UTC-week quest aggregates
 * from GET /char-quest/weekly. Same transport pattern as
 * fetchLearnerProgress (cookie + x-cyj-session fallback); a malformed 200
 * (wrong day count, bad todayIndex, unknown enum, contradicting tallies) is
 * an error result, never a silently empty card (rule 12). Guests never call
 * this — useWeeklyProgress is disabled when signed out.
 *
 * CYJ-126: weeksBack selects a past Mon–Sun window (0 = current week, 1 =
 * last week — the only values the UI requests). The accepted range is
 * deliberately 0–8, an exact mirror of the char-quest GET /weekly contract
 * (which 400s outside 0–8): the client validator must not invent a narrower
 * range than the server it fronts. The query string is appended only for
 * weeksBack > 0 so the CYJ-122 URL contract stays byte-identical; an
 * out-of-range argument is an error result without a network call (rule 12),
 * matching the server's own 400 contract.
 */
export async function fetchWeeklyProgress(weeksBack = 0): Promise<FetchWeeklyProgressResult> {
  if (!Number.isInteger(weeksBack) || weeksBack < 0 || weeksBack > 8) {
    return { kind: 'error', message: 'weeksBack must be an integer between 0 and 8' }
  }
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(
      weeksBack > 0
        ? `${FUNCTIONS_URL}/char-quest/weekly?weeks_back=${weeksBack}`
        : `${FUNCTIONS_URL}/char-quest/weekly`,
      {
        credentials: 'include',
        headers: token ? { 'x-cyj-session': token } : {},
      },
    )
  } catch (err) {
    return { kind: 'error', message: `network error: ${String(err)}` }
  }
  if (res.status === 401) {
    await res.body?.cancel()
    return { kind: 'unauthorized' }
  }
  let body: { days?: unknown; todayIndex?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON body — fall through to status / shape checks */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not load your weekly progress${detail}` }
  }
  if (
    !Array.isArray(body.days) ||
    body.days.length !== 7 ||
    body.days.some((d) => d !== null && !isValidWeeklyDay(d)) ||
    typeof body.todayIndex !== 'number' ||
    !Number.isInteger(body.todayIndex) ||
    body.todayIndex < 1 ||
    body.todayIndex > 7
  ) {
    return { kind: 'error', message: 'game server returned an invalid response' }
  }
  return { kind: 'ok', days: body.days as WeeklyQuestDay[], todayIndex: body.todayIndex }
}

/**
 * CYJ-43: fetch the signed-in user's adaptive character set for the Landing
 * Char Quest. Same transport pattern as fetchJoinedRooms (cookie +
 * x-cyj-session fallback). Every failure is a visible error result, never
 * fixture data (rule 12) — and a malformed 200 (missing/empty/invalid rows)
 * is an error too, never partial data.
 *
 * CYJ-49: `game` selects which game_enum the server scopes the caller's
 * last-5 history to; it defaults to 'char_quest', the same default the
 * server applies for pre-CYJ-49 clients.
 */
export async function fetchNextSet(size: number, game: GameType = 'char_quest'): Promise<FetchNextSetResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/char-quest/next-set?size=${size}&game=${game}`, {
      credentials: 'include',
      headers: token ? { 'x-cyj-session': token } : {},
    })
  } catch (err) {
    return { kind: 'error', message: `network error: ${String(err)}` }
  }
  if (res.status === 401) {
    await res.body?.cancel()
    return { kind: 'unauthorized' }
  }
  let body: { characters?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON error body — fall through to the status-based message */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not load the next character set${detail}` }
  }
  // The server guarantees a non-empty set (an empty pool is its loud 500), so
  // an empty list here is a contract violation — an error, never a silently
  // unplayable round (rule 12).
  if (!Array.isArray(body.characters) || body.characters.length === 0) {
    return { kind: 'error', message: 'game server returned an invalid response' }
  }
  const characters: NextSetCharacter[] = []
  for (const entry of body.characters) {
    if (typeof entry !== 'object' || entry === null) {
      return { kind: 'error', message: 'game server returned an invalid response' }
    }
    const row = entry as Record<string, unknown>
    if (
      typeof row.character !== 'string' ||
      row.character === '' ||
      !Array.isArray(row.pinyin) ||
      row.pinyin.length === 0 ||
      row.pinyin.some((p) => typeof p !== 'string' || p === '') ||
      typeof row.complexity !== 'number'
    ) {
      return { kind: 'error', message: 'game server returned an invalid response' }
    }
    characters.push({
      character: row.character,
      pinyin: row.pinyin as string[],
      complexity: row.complexity,
    })
  }
  return { kind: 'ok', characters }
}

/**
 * CYJ-44: persist one finished signed-in round to POST /char-quest/result
 * (the CYJ-41 endpoint). Same transport pattern as fetchNextSet (cookie +
 * x-cyj-session fallback); every failure is a visible error result, never
 * silently dropped (rule 12).
 */
export async function saveResult(payload: SaveResultPayload): Promise<SaveResultResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/char-quest/result`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-cyj-session': token } : {}),
      },
      body: JSON.stringify(payload),
    })
  } catch (err) {
    return { kind: 'error', message: `network error: ${String(err)}` }
  }
  if (res.status === 401) {
    await res.body?.cancel()
    return { kind: 'unauthorized' }
  }
  if (res.ok) {
    await res.body?.cancel()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(PROGRESS_CHANGED_EVENT))
    }
    return { kind: 'ok' }
  }
  let body: { error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON error body — fall through to the status-based message */
  }
  const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
  return { kind: 'error', message: `could not save the round result${detail}` }
}
