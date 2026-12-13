/**
 * Client for the word-factory Edge Function (CYJ-100).
 * Client-only: deliberately NOT in src/lib/, which is shared verbatim with
 * the Deno Edge Function (onboarding pack §6). Mirrors questClient.ts's
 * cookie + x-cyj-session transport; every failure is an explicit result,
 * never fixture data (rule 12).
 */
import { FUNCTIONS_URL } from '../config'
import { readSessionToken } from '../auth/sessionToken'
import {
  WORD_FACTORY_QUESTIONS_PER_RUN,
  validateWordFactorySet,
  type WordFactoryFixture,
} from '../lib/wordFactory'
import { PROGRESS_CHANGED_EVENT } from './questClient'

export type FetchWordFactorySetResult =
  | { kind: 'ok'; questions: WordFactoryFixture[] }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

/** The POST /word-factory/result body (CYJ-99); validated server-side by parseResultBody. */
export interface SaveWordFactoryResultPayload {
  timestamp: string
  result: Record<string, 'y' | 'n'>
  score: string
}

export type SaveWordFactoryResultResult =
  | { kind: 'ok'; recorded: number; xpAwarded?: number }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

export async function fetchWordFactorySet(): Promise<FetchWordFactorySetResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/word-factory/next-set?size=${WORD_FACTORY_QUESTIONS_PER_RUN}`, {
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
    return { kind: 'error', message: `could not load the next word set${detail}` }
  }
  try {
    return { kind: 'ok', questions: validateWordFactorySet(body.questions) }
  } catch (err) {
    return {
      kind: 'error',
      message: err instanceof Error ? err.message : 'game server returned an invalid response',
    }
  }
}

export async function saveWordFactoryResult(
  payload: SaveWordFactoryResultPayload,
): Promise<SaveWordFactoryResultResult> {
  if (!FUNCTIONS_URL) return { kind: 'error', message: 'game server is not configured' }
  const token = readSessionToken()
  let res: Response
  try {
    res = await fetch(`${FUNCTIONS_URL}/word-factory/result`, {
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
