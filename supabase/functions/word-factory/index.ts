// word-factory: Word Factory word bank + learner answer history (CYJ-99).
// Transport only — eligibility, selection, prompt parsing, and result
// validation live in src/lib/wordfactory/ (shared verbatim with Vitest).
import { resolveUserId } from '../../../src/lib/auth/session.ts'
import { awardXpDecision, sumXpAwarded, type XpAward } from '../../../src/lib/charquest/awardXpDecision.ts'
import { gameResultInsertRow } from '../../../src/lib/charquest/recordResultDecision.ts'
import { eligibleComplexitiesForXp } from '../../../src/lib/wordfactory/eligibility.ts'
import { nextSetDecision, wordHistoryPath } from '../../../src/lib/wordfactory/nextSetDecision.ts'
import type { WordAnswerHistoryRow, WordFactoryWordRow } from '../../../src/lib/wordfactory/nextSetDecision.ts'
import { buildNextSetPrompt, parseLlmWordList } from '../../../src/lib/wordfactory/llmPrompt.ts'
import { parseResultBody } from '../../../src/lib/wordfactory/parseResultBody.ts'
import {
  recordResultDecision,
  wordAnswerInsertRows,
  clampResultTimestamp,
} from '../../../src/lib/wordfactory/recordResultDecision.ts'

const REQUIRED_ENV = [
  'APP_BASE_URL',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'KIMI_API_KEY',
  'KIMI_MODEL',
  'KIMI_BASE_URL',
]
const missingEnv = REQUIRED_ENV.filter((name) => !Deno.env.get(name))
if (missingEnv.length > 0) {
  console.error(`FATAL word-factory: missing env vars: ${missingEnv.join(', ')} — set them in Supabase project secrets`)
}
const configured = missingEnv.length === 0

const CONFIG = {
  appBaseUrl: (Deno.env.get('APP_BASE_URL') ?? '').replace(/\/+$/, ''),
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  kimiApiKey: Deno.env.get('KIMI_API_KEY') ?? '',
  kimiModel: Deno.env.get('KIMI_MODEL') ?? '',
  kimiBaseUrl: (Deno.env.get('KIMI_BASE_URL') ?? '').replace(/\/+$/, ''),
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
    console.error(`word-factory: session lookup failed: HTTP ${res.status}`)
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

// CYJ-100: one game_results insert per finished run. A 23505 unique violation
// on the partial first-award index (user_id, game_enum, set_key WHERE
// xp_awarded > 0) is surfaced as duplicate so a client Retry after a partial
// failure records the run with 0 XP instead of double-awarding (char-quest
// CYJ-84 pattern).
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
    body: JSON.stringify(gameResultInsertRow(userId, 'word_factory', timestamp, result, score, award)),
  })
  if (!res.ok) {
    if (res.status === 409) {
      const err = (await res.json().catch(() => null)) as { code?: unknown } | null
      if (err?.code === '23505') return { ok: false, duplicate: true }
    }
    console.error(`word-factory: game_results insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { id: string }[]
  if (!rows?.[0]) {
    console.error('word-factory: game_results insert returned no representation')
    return { ok: false }
  }
  return { ok: true, resultId: rows[0].id }
}

async function selectWordPool(): Promise<WordFactoryWordRow[] | null> {
  const res = await rest('/word_factory_words?select=word,meaning,candidates,complexity')
  return res.ok ? ((await res.json()) as WordFactoryWordRow[]) : null
}

async function selectHistory(userId: string): Promise<WordAnswerHistoryRow[] | null> {
  const res = await rest(wordHistoryPath(userId))
  return res.ok ? ((await res.json()) as WordAnswerHistoryRow[]) : null
}

// The only paid call. Any failure/timeout returns null so nextSetDecision
// degrades to the deterministic selector with fallback: true.
async function callKimi(prompt: string): Promise<string | null> {
  try {
    const res = await fetch(`${CONFIG.kimiBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': CONFIG.kimiApiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: CONFIG.kimiModel,
        max_tokens: 1024,
        temperature: 0,
        thinking: { type: 'disabled' },
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      console.error(`word-factory: LLM request failed: HTTP ${res.status}`)
      return null
    }
    const data = (await res.json()) as { content?: { text?: unknown }[] }
    return typeof data.content?.[0]?.text === 'string' ? data.content[0].text : null
  } catch (err) {
    console.error(`word-factory: LLM request error: ${err instanceof Error ? err.name : 'unknown'}`)
    return null
  }
}

const DEFAULT_SET_SIZE = 10
const MAX_SET_SIZE = 50

async function handleNextSet(req: Request): Promise<Response> {
  const headers = withCors(new Headers())
  const userId = await authenticate(req)
  if (!userId) return json({ error: 'no session' }, 401, headers)

  const sizeParam = new URL(req.url).searchParams.get('size')
  let size = DEFAULT_SET_SIZE
  if (sizeParam !== null) {
    if (!/^\d+$/.test(sizeParam) || Number(sizeParam) < 1 || Number(sizeParam) > MAX_SET_SIZE) {
      return json({ error: `size must be an integer between 1 and ${MAX_SET_SIZE}` }, 400, headers)
    }
    size = Number(sizeParam)
  }
  if (throttled(hitsByRoute.nextSet, userId, 20)) {
    return json({ error: 'too many next-set requests, try again in a minute' }, 429, headers)
  }

  const totalXp = await selectTotalXp(userId)
  if (totalXp === null) {
    console.error('word-factory: XP lookup failed')
    return json({ error: 'progress lookup failed' }, 500, headers)
  }
  const eligibleComplexities = eligibleComplexitiesForXp(totalXp)
  const pool = await selectWordPool()
  if (!pool) {
    console.error('word-factory: word pool lookup failed')
    return json({ error: 'word pool lookup failed' }, 500, headers)
  }
  if (!pool.some((r) => eligibleComplexities.includes(r.complexity))) {
    console.error('word-factory: eligible word pool is empty')
    return json({ error: 'word pool is empty' }, 500, headers)
  }
  const history = await selectHistory(userId)
  if (!history) {
    console.error('word-factory: history lookup failed')
    return json({ error: 'history lookup failed' }, 500, headers)
  }

  // No history → deterministic complexity-1 draw with NO paid LLM call.
  let llmOutput: string[] | null = null
  if (history.length > 0) {
    const eligiblePool = pool.filter((r) => eligibleComplexities.includes(r.complexity))
    // history is answered_at-desc (wordHistoryPath): first row per eligible word is its latest outcome.
    const eligibleWords = new Set(eligiblePool.map((r) => r.word))
    const latest = new Map<string, WordAnswerHistoryRow>()
    for (const r of history) {
      if (eligibleWords.has(r.word) && !latest.has(r.word)) latest.set(r.word, r)
    }
    const reinforcementTarget = Math.min(2, size, [...latest.values()].filter((r) => !r.correct).length)
    const raw = await callKimi(buildNextSetPrompt(history, eligiblePool, size, reinforcementTarget))
    llmOutput = raw === null ? null : parseLlmWordList(raw)
  }
  const decision = nextSetDecision({ history, pool, eligibleComplexities, size, llmOutput })
  return json(decision.body, decision.status, headers)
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
  if (throttled(hitsByRoute.result, userId, 10)) {
    return json({ error: 'too many results submitted, try again in a minute' }, 429, headers)
  }

  // Verify every submitted word exists in the bank BEFORE the FK insert so an
  // unknown word is a 400, never a 500. Filter delimiters are rejected by the
  // CJK parser and the whole in-list is percent-encoded. Complexity comes from
  // the DB row, never the client (CYJ-100).
  const words = Object.keys(parsed.result.result)
  const inList = `(${words.map((w) => `"${w}"`).join(',')})`
  const known = await rest(`/word_factory_words?select=word,complexity&word=in.${encodeURIComponent(inList)}`)
  if (!known.ok) {
    console.error(`word-factory: word lookup failed: HTTP ${known.status}`)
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
  // Reaching POST /result means the learner finished the run (End Game never
  // calls it), so word_factory awards XP by max word complexity (1–3 →
  // easy/medium/hard) just like a completed char_quest set.
  const award = awardXpDecision({
    gameType: 'word_factory',
    completed: true,
    characters: words,
    complexities: words.map((w) => knownWords.get(w)!),
  })
  // Insert the XP-bearing game_results row FIRST (protected by the partial
  // unique first-award index), then the atomic word_factory_answers batch.
  // Only report saved after BOTH writes succeed (rule 12).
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

  const rows = wordAnswerInsertRows(userId, answeredAt, parsed.result.result)
  // ONE batch insert per finished run (after Q10) — atomic, never partial.
  const batch = await rest('/word_factory_answers', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(rows),
  })
  if (!batch.ok) {
    console.error(`word-factory: answer batch insert failed: HTTP ${batch.status}`)
    const decision = recordResultDecision({ unknownWords: [], inserted: null })
    return json(decision.body, decision.status, headers)
  }
  const totalXp = await selectTotalXp(userId)
  const decision = recordResultDecision({
    unknownWords: [],
    inserted: {
      recorded: rows.length,
      sessionId: inserted.resultId,
      xpAwarded: effectiveAward.xpAwarded,
      ...(totalXp !== null ? { totalXp } : {}),
    },
  })
  return json(decision.body, decision.status, headers)
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!configured) {
    return json({ error: 'word-factory not configured' }, 500, withCors(new Headers()))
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
