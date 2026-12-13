// dictation-pro: Dictation Pro 听写小达人 backend (CYJ-105).
// Transport only — eligibility, bank construction, selection, result
// validation, and XP pricing live in src/lib/ (shared verbatim with Vitest).
// Grading is client-side (CYJ-105 approved plan); only finished 10-question
// runs persist, as ONE atomic game_results row with no fixture fallback.
import { resolveUserId } from '../../../src/lib/auth/session.ts'
import { awardXpDecision, sumXpAwarded, type XpAward } from '../../../src/lib/charquest/awardXpDecision.ts'
import { clampResultTimestamp, gameResultInsertRow } from '../../../src/lib/charquest/recordResultDecision.ts'
import { buildDictationSet, dictationHistoryPath, type DictationHistoryRow } from '../../../src/lib/dictationpro/nextSetDecision.ts'
import { eligibleComplexitiesForXp } from '../../../src/lib/wordfactory/eligibility.ts'
import type { WordFactoryWordRow } from '../../../src/lib/wordfactory/nextSetDecision.ts'
import { parseResultBody } from '../../../src/lib/wordfactory/parseResultBody.ts'
import { recordResultDecision } from '../../../src/lib/wordfactory/recordResultDecision.ts'

const REQUIRED_ENV = ['APP_BASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
const missingEnv = REQUIRED_ENV.filter((name) => !Deno.env.get(name))
if (missingEnv.length > 0) {
  console.error(`FATAL dictation-pro: missing env vars: ${missingEnv.join(', ')} — set them in Supabase project secrets`)
}
const configured = missingEnv.length === 0

const CONFIG = {
  appBaseUrl: (Deno.env.get('APP_BASE_URL') ?? '').replace(/\/+$/, ''),
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
}

// Service-role PostgREST: RLS is enabled with NO policies on word_factory_*
// and game_results, so only this function can read/write them.
async function rest(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${CONFIG.supabaseUrl}/rest/v1${path}`, {
    ...init,
    headers: {
      apikey: CONFIG.serviceRoleKey,
      Authorization: `Bearer ${CONFIG.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
}

async function lookupSession(tokenHash: string): Promise<{ expires_at: string; user_id: string } | null> {
  const res = await rest(`/sessions?token_hash=eq.${tokenHash}&select=expires_at,user_id`)
  if (!res.ok) {
    console.error(`dictation-pro: session lookup failed: HTTP ${res.status}`)
    return null
  }
  return ((await res.json()) as { expires_at: string; user_id: string }[])?.[0] ?? null
}

// Per-user in-memory sliding-window throttle, checked BEFORE any DB read.
const RATE_WINDOW_MS = 60_000
const hitsByRoute = { result: new Map<string, number[]>(), nextSet: new Map<string, number[]>() }

function throttled(hits: Map<string, number[]>, userId: string, max: number, now = Date.now()): boolean {
  const cutoff = now - RATE_WINDOW_MS
  if (hits.size >= 1024) {
    for (const [id, ts] of hits) if (ts.every((t) => t <= cutoff)) hits.delete(id)
  }
  const recent = (hits.get(userId) ?? []).filter((t) => t > cutoff)
  if (recent.length >= max) return true
  recent.push(now)
  hits.set(userId, recent)
  return false
}

function withCors(headers: Headers): Headers {
  headers.set('Access-Control-Allow-Origin', CONFIG.appBaseUrl)
  headers.set('Access-Control-Allow-Credentials', 'true')
  return headers
}

function json(body: unknown, status: number, headers: Headers): Response {
  headers.set('Content-Type', 'application/json')
  return new Response(JSON.stringify(body), { status, headers })
}

async function authenticate(req: Request): Promise<string | null> {
  const session = await resolveUserId(req.headers.get('cookie'), req.headers.get('x-cyj-session'), lookupSession)
  return session.kind === 'ok' ? session.row.user_id : null
}

async function selectTotalXp(userId: string): Promise<number | null> {
  const res = await rest(`/game_results?user_id=eq.${encodeURIComponent(userId)}&select=xp_awarded`)
  if (!res.ok) return null
  return sumXpAwarded((await res.json()) as { xp_awarded: unknown }[])
}

// CYJ-105: one game_results insert per finished 10-question run. A 23505
// unique violation on the partial first-award index (user_id, game_enum,
// set_key WHERE xp_awarded > 0) surfaces as duplicate so a reload / Retry
// re-inserts with 0 XP instead of double-awarding.
async function insertGameResult(
  userId: string,
  timestamp: string,
  result: Record<string, 'y' | 'n'>,
  score: string,
  award: XpAward,
): Promise<{ ok: true; resultId: string } | { ok: false; duplicate?: boolean }> {
  const res = await rest('/game_results', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(gameResultInsertRow(userId, 'dictation_pro', timestamp, result, score, award)),
  })
  if (!res.ok) {
    if (res.status === 409) {
      const err = (await res.json().catch(() => null)) as { code?: unknown } | null
      if (err?.code === '23505') return { ok: false, duplicate: true }
    }
    console.error(`dictation-pro: game_results insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { id: string }[]
  if (!rows?.[0]) {
    console.error('dictation-pro: game_results insert returned no representation')
    return { ok: false }
  }
  return { ok: true, resultId: rows[0].id }
}

async function selectWordPool(): Promise<WordFactoryWordRow[] | null> {
  const res = await rest('/word_factory_words?select=word,meaning,candidates,complexity')
  return res.ok ? ((await res.json()) as WordFactoryWordRow[]) : null
}

async function selectHistory(userId: string): Promise<DictationHistoryRow[] | null> {
  const res = await rest(dictationHistoryPath(userId))
  return res.ok ? ((await res.json()) as DictationHistoryRow[]) : null
}

async function handleNextSet(req: Request): Promise<Response> {
  const headers = withCors(new Headers())
  const userId = await authenticate(req)
  if (!userId) return json({ error: 'no session' }, 401, headers)
  if (throttled(hitsByRoute.nextSet, userId, 20)) {
    return json({ error: 'too many next-set requests, try again in a minute' }, 429, headers)
  }

  const totalXp = await selectTotalXp(userId)
  if (totalXp === null) {
    console.error('dictation-pro: XP lookup failed')
    return json({ error: 'progress lookup failed' }, 500, headers)
  }
  const eligibleComplexities = eligibleComplexitiesForXp(totalXp)
  const pool = await selectWordPool()
  if (!pool) {
    console.error('dictation-pro: word pool lookup failed')
    return json({ error: 'word pool lookup failed' }, 500, headers)
  }
  const history = await selectHistory(userId)
  if (!history) {
    console.error('dictation-pro: history lookup failed')
    return json({ error: 'history lookup failed' }, 500, headers)
  }

  try {
    const questions = buildDictationSet(history, pool, eligibleComplexities)
    return json({ questions }, 200, headers)
  } catch (err) {
    console.error(`dictation-pro: set build failed: ${err instanceof Error ? err.message : 'unknown'}`)
    return json({ error: 'fewer than 10 eligible words' }, 500, headers)
  }
}

async function handlePostResult(req: Request): Promise<Response> {
  const headers = withCors(new Headers())
  const userId = await authenticate(req)
  if (!userId) return json({ error: 'no session' }, 401, headers)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: 'request body must be JSON' }, 400, headers)
  }
  const parsed = parseResultBody(body)
  if (!parsed.ok) return json({ error: parsed.reason }, 400, headers)
  const words = Object.keys(parsed.result.result)
  if (words.length !== 10) {
    return json({ error: 'dictation_pro result must map exactly 10 words' }, 400, headers)
  }
  if (throttled(hitsByRoute.result, userId, 10)) {
    return json({ error: 'too many results submitted, try again in a minute' }, 429, headers)
  }

  // Verify every submitted word exists in the bank BEFORE the insert so an
  // unknown word is a 400, never a 500. Complexity comes from the DB row.
  const inList = `(${words.map((w) => `"${w}"`).join(',')})`
  const known = await rest(`/word_factory_words?select=word,complexity&word=in.${encodeURIComponent(inList)}`)
  if (!known.ok) {
    console.error(`dictation-pro: word lookup failed: HTTP ${known.status}`)
    return json({ error: 'word lookup failed' }, 500, headers)
  }
  const knownWords = new Map(
    ((await known.json()) as { word: string; complexity: number }[]).map((r) => [r.word, r.complexity]),
  )
  const unknownWords = words.filter((w) => !knownWords.has(w))
  if (unknownWords.length > 0) {
    const decision = recordResultDecision({ unknownWords, inserted: null })
    return json(decision.body, decision.status, headers)
  }

  const answeredAt = clampResultTimestamp(parsed.result.timestamp)
  const award = awardXpDecision({
    gameType: 'dictation_pro',
    completed: true,
    characters: words,
    complexities: words.map((w) => knownWords.get(w)!),
  })
  let inserted = await insertGameResult(userId, answeredAt, parsed.result.result, parsed.result.score, award)
  let effectiveAward = award
  if (!inserted.ok && inserted.duplicate) {
    effectiveAward = { setKey: award.setKey, setDifficulty: award.setDifficulty, xpAwarded: 0 }
    inserted = await insertGameResult(userId, answeredAt, parsed.result.result, parsed.result.score, effectiveAward)
  }
  if (!inserted.ok) {
    const decision = recordResultDecision({ unknownWords: [], inserted: null })
    return json(decision.body, decision.status, headers)
  }

  const totalXp = await selectTotalXp(userId)
  const decision = recordResultDecision({
    unknownWords: [],
    inserted: {
      recorded: words.length,
      sessionId: inserted.resultId,
      xpAwarded: effectiveAward.xpAwarded,
      ...(totalXp !== null ? { totalXp } : {}),
    },
  })
  return json(decision.body, decision.status, headers)
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!configured) {
    return json({ error: 'dictation-pro not configured' }, 500, withCors(new Headers()))
  }
  const path = new URL(req.url).pathname
  if (req.method === 'OPTIONS') {
    const headers = withCors(new Headers())
    headers.set('Access-Control-Allow-Headers', 'Content-Type, apikey, x-cyj-session')
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    return new Response(null, { status: 204, headers })
  }
  if (path.endsWith('/result')) {
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    return handlePostResult(req)
  }
  if (path.endsWith('/next-set')) {
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    return handleNextSet(req)
  }
  return json({ error: 'not found' }, 404, withCors(new Headers()))
})
