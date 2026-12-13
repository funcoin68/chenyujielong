/**
 * Client for the dictation-pro Edge Function (CYJ-105).
 * Client-only: deliberately NOT in src/lib/, which is shared verbatim with
 * the Deno Edge Function (onboarding pack §6). Mirrors wordFactoryClient.ts's
 * cookie + x-cyj-session transport; every failure is an explicit result,
 * never fixture data (rule 12). Holds the sessionStorage checkpoint for a
 * finished run awaiting its one-shot save so a reload can retry finalization.
 */
import { FUNCTIONS_URL } from '../config'
import { readSessionToken } from '../auth/sessionToken'
import {
  DICTATION_QUESTIONS_PER_RUN,
  validateDictationSet,
  type DictationQuestion,
} from '../lib/dictationPro'
import { PROGRESS_CHANGED_EVENT } from './questClient'

export type FetchDictationSetResult =
  | { kind: 'ok'; questions: DictationQuestion[] }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/**
 * The POST /dictation-pro/result body; validated server-side by
 * supabase/functions/dictation-pro/index.ts:12 importing
 * src/lib/wordfactory/parseResultBody.ts (multi-character CJK word keys, no
 * game_type — the route is Dictation Pro-specific), NOT charquest's
 * single-character parser.
 */
export interface SaveDictationResultPayload {
  timestamp: string
  result: Record<string, 'y' | 'n'>
  score: string
}

export type SaveDictationResultResult =
  | { kind: 'ok'; recorded: number; xpAwarded?: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

const PENDING_SAVE_KEY = 'cyj.dictationPro.pendingSave'
const CJK_WORD_RE = /^[㐀-䶿一-鿿]+$/u

export async function fetchDictationSet(): Promise<FetchDictationSetResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/dictation-pro/next-set`, {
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
  let body: { questions?: unknown; error?: unknown } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON body — fall through to status / shape checks */
  }
  if (!res.ok) {
    const detail = typeof body.error === 'string' ? `: ${body.error}` : ` (HTTP ${res.status})`
    return { kind: 'error', message: `could not load the next dictation set${detail}` }
  }
  try {
    return { kind: 'ok', questions: validateDictationSet(body.questions) }
  } catch (err) {
    return {
      kind: 'error',
      message: err instanceof Error ? err.message : 'game server returned an invalid response',
    }
  }
}

export async function saveDictationResult(
  payload: SaveDictationResultPayload,
): Promise<SaveDictationResultResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/dictation-pro/result`, {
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

/** Reads a completed-run checkpoint; malformed or partial shapes return null. */
export function readPendingDictationSave(): SaveDictationResultPayload | null {
  try {
    const raw = sessionStorage.getItem(PENDING_SAVE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const { timestamp, result, score } = parsed as Record<string, unknown>
    if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) return null
    if (typeof result !== 'object' || result === null || Array.isArray(result)) return null
    const entries = Object.entries(result)
    if (
      entries.length !== DICTATION_QUESTIONS_PER_RUN ||
      entries.some(
        ([word, outcome]) =>
          !CJK_WORD_RE.test(word) || Array.from(word).length < 2 || (outcome !== 'y' && outcome !== 'n'),
      )
    ) {
      return null
    }
    const yCount = entries.filter(([, outcome]) => outcome === 'y').length
    if (score !== `${yCount}/${DICTATION_QUESTIONS_PER_RUN}`) return null
    return { timestamp, result: result as Record<string, 'y' | 'n'>, score }
  } catch {
    return null
  }
}

export function writePendingDictationSave(payload: SaveDictationResultPayload): void {
  try {
    sessionStorage.setItem(PENDING_SAVE_KEY, JSON.stringify(payload))
  } catch {
    /* storage unavailable (private mode / quota) — gameplay still works */
  }
}

export function clearPendingDictationSave(): void {
  try {
    sessionStorage.removeItem(PENDING_SAVE_KEY)
  } catch {
    /* storage unavailable */
  }
}
