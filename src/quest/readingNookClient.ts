/**
 * Client for the reading-nook Edge Function (CYJ-127).
 * Client-only: deliberately NOT in src/lib/, which is shared verbatim with
 * the Deno Edge Function (onboarding pack §6). Mirrors dictationProClient.ts
 * (cookie + x-cyj-session transport); every failure is an explicit result,
 * never fixture data (rule 12) — AC #4 bans the old src/mock/data.ts deck.
 * Holds the sessionStorage checkpoint for a finished round awaiting its
 * one-shot save so a reload can retry finalization.
 */
import { FUNCTIONS_URL } from '../config'
import { readSessionToken } from '../auth/sessionToken'
import { validateStory, type ReadingStory } from '../lib/readingNook'
import { PROGRESS_CHANGED_EVENT } from './questClient'

export type FetchReadingStoryResult =
  | { kind: 'ok'; story: ReadingStory }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/**
 * The POST /reading-nook/result body; validated server-side by
 * supabase/functions/reading-nook/index.ts importing
 * src/lib/readingNook.ts#parseReadingNookResultBody (q1..qN keys scoped to
 * the story, NOT charquest's single-character parser).
 */
export interface SaveReadingNookResultPayload {
  story_id: string
  timestamp: string
  result: Record<string, 'y' | 'n'>
  score: string
}

export type SaveReadingNookResultResult =
  | { kind: 'ok'; recorded: number; xpAwarded?: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

const PENDING_SAVE_KEY = 'cyj.readingNook.pendingSave'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function fetchReadingStory(): Promise<FetchReadingStoryResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/reading-nook/story`, {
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
  let body: { story?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON body — fall through to status / shape checks */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not load the next story${detail}` }
  }
  // A malformed 200 is an error result, never partial fixture data (rule 12)
  // — validateStory throws on anything that violates the tier invariants.
  try {
    return { kind: 'ok', story: validateStory(body.story) }
  } catch (err) {
    return {
      kind: 'error',
      message: err instanceof Error ? err.message : 'game server returned an invalid response',
    }
  }
}

export async function saveReadingNookResult(
  payload: SaveReadingNookResultPayload,
): Promise<SaveReadingNookResultResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/reading-nook/result`, {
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
  let body: { recorded?: unknown; xpAwarded?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON body — fall through to status / shape checks */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not save the round result${detail}` }
  }
  if (
    typeof body.recorded !== 'number' ||
    !Number.isInteger(body.recorded) ||
    body.recorded < 0 ||
    (body.xpAwarded !== undefined &&
      (typeof body.xpAwarded !== 'number' ||
        !Number.isFinite(body.xpAwarded) ||
        body.xpAwarded < 0))
  ) {
    return { kind: 'error', message: 'game server returned an invalid response' }
  }
  const xpAwarded = typeof body.xpAwarded === 'number' ? body.xpAwarded : undefined
  if (xpAwarded !== undefined && xpAwarded > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PROGRESS_CHANGED_EVENT))
  }
  return {
    kind: 'ok',
    recorded: body.recorded,
    ...(xpAwarded !== undefined ? { xpAwarded } : {}),
  }
}

/** Reads a completed-round checkpoint; malformed or partial shapes return null. */
export function readPendingReadingNookSave(): SaveReadingNookResultPayload | null {
  try {
    const raw = sessionStorage.getItem(PENDING_SAVE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const { story_id, timestamp, result, score } = parsed as Record<string, unknown>
    if (typeof story_id !== 'string' || !UUID_RE.test(story_id)) return null
    if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) return null
    if (typeof result !== 'object' || result === null || Array.isArray(result)) return null
    const entries = Object.entries(result)
    const keyRe = /^q\d+$/
    if (
      entries.length === 0 ||
      entries.some(([key, outcome]) => !keyRe.test(key) || (outcome !== 'y' && outcome !== 'n'))
    ) {
      return null
    }
    // Keys must be exactly q1..qN with no gaps or duplicates after JSON
    // last-key-wins collapsing.
    const expected = new Set(Array.from({ length: entries.length }, (_, i) => `q${i + 1}`))
    if (entries.some(([key]) => !expected.has(key))) return null
    const yCount = entries.filter(([, outcome]) => outcome === 'y').length
    if (score !== `${yCount}/${entries.length}`) return null
    return { story_id, timestamp, result: result as Record<string, 'y' | 'n'>, score }
  } catch {
    return null
  }
}

export function writePendingReadingNookSave(payload: SaveReadingNookResultPayload): void {
  try {
    sessionStorage.setItem(PENDING_SAVE_KEY, JSON.stringify(payload))
  } catch {
    /* storage unavailable (private mode / quota) — gameplay still works */
  }
}

export function clearPendingReadingNookSave(): void {
  try {
    sessionStorage.removeItem(PENDING_SAVE_KEY)
  } catch {
    /* storage unavailable */
  }
}
