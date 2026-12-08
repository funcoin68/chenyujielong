// char-quest: Char Quest persistence + adaptive next-set selection (CYJ-41).
// Transport only — decision logic lives in src/lib/charquest/ (see
// supabase/functions/README.md): this file owns env checks, session-cookie
// resolution, PostgREST IO, the Kimi (Anthropic-compatible) Messages API
// call, and HTTP responses; src/lib/charquest/ owns every branch decision
// (400/401/201/200/500 mapping, set selection, fallback policy).
import { parseResultBody } from '../../../src/lib/charquest/parseResultBody.ts'
import { recordResultDecision, quizSessionInsertRow } from '../../../src/lib/charquest/recordResultDecision.ts'
import { nextSetDecision, recentSessionsPath } from '../../../src/lib/charquest/nextSetDecision.ts'
import type { SessionHistoryEntry } from '../../../src/lib/charquest/nextSetDecision.ts'
import type { CharacterPoolRow } from '../../../src/lib/charquest/deterministicSet.ts'
import { buildNextSetPrompt, parseLlmCharacterList } from '../../../src/lib/charquest/llmPrompt.ts'
import { resolveUserId } from '../../../src/lib/auth/session.ts'

// CYJ-41 AC #8: missing config must be a loud cold-start error, not a silent
// 500. CYJ-42 AC #1: the LLM endpoint and model are env-configured with no
// hard-coded values in the repo, so KIMI_MODEL and KIMI_BASE_URL are required
// alongside KIMI_API_KEY. A missing key 500s every request at cold start; a
// request-TIME LLM failure degrades to the deterministic fallback with
// fallback: true instead (CYJ-41 AC #7).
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
  console.error(
    `FATAL char-quest: missing env vars: ${missingEnv.join(', ')} — set them in Supabase project secrets`,
  )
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

// PostgREST via the service role — RLS is enabled with no policies, so ONLY
// this function can touch quiz_sessions/quiz_character_results (same
// isolation as users/sessions/rooms/chinese_characters).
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

// Session resolution (CYJ-7): the raw token lives in the httpOnly cookie;
// the DB stores its SHA-256 hash. The token -> user logic itself lives in
// the shared lib (src/lib/auth/session.ts resolveUserId) so the Edge
// Functions can't drift on expiry/rotation semantics — this closure is the
// PostgREST transport only.
async function lookupSession(
  tokenHash: string,
): Promise<{ expires_at: string; user_id: string } | null> {
  const res = await rest(`/sessions?token_hash=eq.${tokenHash}&select=expires_at,user_id`)
  if (!res.ok) {
    console.error(`char-quest: session lookup failed: HTTP ${res.status}`)
    return null
  }
  return ((await res.json()) as { expires_at: string; user_id: string }[])?.[0] ?? null
}

// In-memory sliding-window write throttle (room-authority precedent,
// CYJ-17/CYJ-23): per-isolate, so it bounds rather than hard-limits. The
// next-set budget exists because each LLM call costs money. Both checks run
// BEFORE the first PostgREST call of their handler, so an over-budget caller
// cannot generate unbudgeted backend reads; they count only requests that
// passed auth + body validation.
const RATE_WINDOW_MS = 60_000
const RESULT_MAX_PER_WINDOW = 10
const NEXT_SET_MAX_PER_WINDOW = 20
const resultHits = new Map<string, number[]>()
const nextSetHits = new Map<string, number[]>()

function writeThrottled(
  hits: Map<string, number[]>,
  userId: string,
  maxPerWindow: number,
  now = Date.now(),
): boolean {
  const cutoff = now - RATE_WINDOW_MS
  // Bound isolate memory: a one-shot user's entry is never revisited, so
  // sweep fully-stale entries once the map passes a small ceiling.
  if (hits.size >= 1024) {
    for (const [id, timestamps] of hits) {
      if (timestamps.every((t) => t <= cutoff)) hits.delete(id)
    }
  }
  const recent = (hits.get(userId) ?? []).filter((t) => t > cutoff)
  if (recent.length >= maxPerWindow) {
    hits.set(userId, recent)
    return true
  }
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

// Which of the submitted characters exist in chinese_characters. The whole
// in-list filter value is percent-encoded before interpolation (CYJ-23
// discipline: client-supplied values never reach the query string raw). A
// failed lookup is a loud 500 (CYJ-23), never a fake "unknown character" 400.
async function selectKnownCharacters(
  characters: string[],
): Promise<{ ok: true; known: Set<string> } | { ok: false }> {
  const inList = `(${characters.map((c) => `"${c}"`).join(',')})`
  const res = await rest(
    `/chinese_characters?select=character&character=in.${encodeURIComponent(inList)}`,
  )
  if (!res.ok) {
    console.error(`char-quest: character lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { character: string }[]
  return { ok: true, known: new Set(rows.map((r) => r.character)) }
}

async function insertQuizSession(
  userId: string,
  gameType: string,
  score: number,
  playedAt: string,
): Promise<{ ok: true; sessionId: string } | { ok: false }> {
  const res = await rest('/quiz_sessions', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(quizSessionInsertRow(userId, gameType, score, playedAt)),
  })
  if (!res.ok) {
    // Status only — PostgREST error bodies can echo constraint names/SQL
    // detail into edge-function logs (CYJ-24 review discipline).
    console.error(`char-quest: session insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { id: string }[]
  if (!rows?.[0]) {
    console.error('char-quest: session insert returned no representation')
    return { ok: false }
  }
  return { ok: true, sessionId: rows[0].id }
}

// One insert for the whole outcome set: parseResultBody caps results at
// MAX_RESULTS (200), well inside PostgREST's payload comfort zone, so no
// chunking. There is no cross-PostgREST transaction: an outcome-insert
// failure after the session insert is surfaced loudly as a 500 (rule 12) —
// the residual is a session row with missing outcomes, visible in the data,
// never a silent partial success (CYJ-24 precedent).
async function insertQuizOutcomes(
  sessionId: string,
  results: { character: string; correct: boolean }[],
): Promise<boolean> {
  const res = await rest('/quiz_character_results', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(
      results.map((r) => ({ session_id: sessionId, character: r.character, correct: r.correct })),
    ),
  })
  if (!res.ok) {
    console.error(`char-quest: outcome insert failed: HTTP ${res.status}`)
    return false
  }
  return true
}

// The caller's last 5 sessions with their per-character outcomes embedded —
// one round trip. The path comes from the shared recentSessionsPath builder:
// userId is server-derived (session row), the filter is always
// user_id=eq.<caller>, and the scoping is Vitest-covered in src/lib
// (AC #9).
async function selectRecentSessions(
  userId: string,
): Promise<{ ok: true; sessions: SessionHistoryEntry[] } | { ok: false }> {
  const res = await rest(recentSessionsPath(userId))
  if (!res.ok) {
    console.error(`char-quest: history lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as {
    id: string
    quiz_character_results: { character: string; correct: boolean }[]
  }[]
  return {
    ok: true,
    sessions: rows.map((row) => ({ sessionId: row.id, results: row.quiz_character_results })),
  }
}

async function selectCharacterPool(): Promise<{ ok: true; pool: CharacterPoolRow[] } | { ok: false }> {
  const res = await rest('/chinese_characters?select=character,pinyin,complexity')
  if (!res.ok) {
    console.error(`char-quest: character pool lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  return { ok: true, pool: (await res.json()) as CharacterPoolRow[] }
}

// The ONLY paid call in this function. Any failure — network error, timeout,
// non-2xx, unexpected shape — returns null and the decision layer degrades
// to the deterministic fallback (AC #7); failures are logged status-only
// (the response body can echo request detail into logs). The LLM never
// writes: its output is validated against chinese_characters in the decision
// layer before use. The wire format is the Anthropic Messages API, which
// Kimi serves compatibly — `anthropic-version` below is the protocol version
// header that endpoint expects, not Anthropic provider lock-in.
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
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      console.error(`char-quest: LLM request failed: HTTP ${res.status}`)
      return null
    }
    const data = (await res.json()) as { content?: { text?: unknown }[] }
    const text = data.content?.[0]?.text
    return typeof text === 'string' ? text : null
  } catch (err) {
    console.error(`char-quest: LLM request error: ${err instanceof Error ? err.name : 'unknown'}`)
    return null
  }
}

// POST /result: persist one finished round — one quiz_sessions row plus one
// quiz_character_results row per character outcome (AC #1). Auth boundary
// first: a session-less caller always gets 401 regardless of body shape, so
// validation behavior never leaks to unauthenticated callers.
async function handlePostResult(req: Request): Promise<Response> {
  const headers = withCors(new Headers())

  const session = await resolveUserId(
    req.headers.get('cookie'),
    req.headers.get('x-cyj-session'),
    lookupSession,
  )
  if (session.kind !== 'ok') {
    return json({ error: 'no session' }, 401, headers)
  }
  const userId = session.row.user_id

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: 'request body must be JSON' }, 400, headers)
  }
  const parsed = parseResultBody(body)
  if (!parsed.ok) {
    return json({ error: parsed.reason }, 400, headers)
  }

  // Throttle BEFORE the first PostgREST read: an over-budget caller must not
  // generate unbudgeted backend traffic. Counts requests that passed auth +
  // body validation (CYJ-23 discipline).
  if (writeThrottled(resultHits, userId, RESULT_MAX_PER_WINDOW)) {
    return json({ error: 'too many results submitted, try again in a minute' }, 429, headers)
  }

  // Existence is checked BEFORE any insert, so the character FK can never
  // fire on client input — an unknown character is a 400, never a 500 (AC #3).
  const known = await selectKnownCharacters(parsed.result.results.map((r) => r.character))
  if (!known.ok) {
    return json({ error: 'character lookup failed' }, 500, headers)
  }
  const unknownCharacters = parsed.result.results
    .map((r) => r.character)
    .filter((c) => !known.known.has(c))
  if (unknownCharacters.length > 0) {
    const decision = recordResultDecision({ unknownCharacters, inserted: null })
    return json(decision.body, decision.status, headers)
  }

  const insertedSession = await insertQuizSession(
    userId,
    parsed.result.gameType,
    parsed.result.score,
    parsed.result.timestamp,
  )
  if (!insertedSession.ok) {
    const decision = recordResultDecision({ unknownCharacters: [], inserted: null })
    return json(decision.body, decision.status, headers)
  }
  if (!(await insertQuizOutcomes(insertedSession.sessionId, parsed.result.results))) {
    // Loud 500 (rule 12) — never a silent partial write.
    const decision = recordResultDecision({ unknownCharacters: [], inserted: null })
    return json(decision.body, decision.status, headers)
  }
  const decision = recordResultDecision({
    unknownCharacters: [],
    inserted: { sessionId: insertedSession.sessionId },
  })
  return json(decision.body, decision.status, headers)
}

const DEFAULT_SET_SIZE = 10
const MAX_SET_SIZE = 50

// GET /next-set: the adaptive question set (AC #4/#5/#7). No history →
// deterministic complexity-1 set (no LLM call). With history → the LLM picks
// from the caller's last 5 sessions; any LLM failure degrades to the
// deterministic set with fallback: true — never an empty or silent response.
async function handleNextSet(req: Request): Promise<Response> {
  const headers = withCors(new Headers())

  const session = await resolveUserId(
    req.headers.get('cookie'),
    req.headers.get('x-cyj-session'),
    lookupSession,
  )
  if (session.kind !== 'ok') {
    return json({ error: 'no session' }, 401, headers)
  }
  const userId = session.row.user_id

  const sizeParam = new URL(req.url).searchParams.get('size')
  let size = DEFAULT_SET_SIZE
  if (sizeParam !== null) {
    if (!/^\d+$/.test(sizeParam)) {
      return json({ error: 'size must be an integer between 1 and 50' }, 400, headers)
    }
    size = Number(sizeParam)
    if (size < 1 || size > MAX_SET_SIZE) {
      return json({ error: 'size must be an integer between 1 and 50' }, 400, headers)
    }
  }

  // Throttle BEFORE the first PostgREST read: an over-budget caller must not
  // generate unbudgeted backend traffic (and the LLM route is the only paid
  // call). Counts requests that passed auth + size validation.
  if (writeThrottled(nextSetHits, userId, NEXT_SET_MAX_PER_WINDOW)) {
    return json({ error: 'too many next-set requests, try again in a minute' }, 429, headers)
  }

  const history = await selectRecentSessions(userId)
  if (!history.ok) {
    return json({ error: 'history lookup failed' }, 500, headers)
  }
  const pool = await selectCharacterPool()
  if (!pool.ok) {
    return json({ error: 'character pool lookup failed' }, 500, headers)
  }
  if (pool.pool.length === 0) {
    // AC #7's "never an empty response" is absolute: an empty dictionary is a
    // server misconfiguration — a loud 500 (rule 12), never a silent 200 with
    // characters: [].
    return json({ error: 'character pool is empty' }, 500, headers)
  }

  let llmOutput: string[] | null = null
  if (history.sessions.length > 0) {
    const raw = await callKimi(buildNextSetPrompt(history.sessions, size, pool.pool))
    llmOutput = raw === null ? null : parseLlmCharacterList(raw)
  }

  const decision = nextSetDecision({ history: history.sessions, pool: pool.pool, size, llmOutput })
  return json(decision.body, decision.status, headers)
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!configured) {
    return json({ error: 'char-quest not configured' }, 500, withCors(new Headers()))
  }

  const path = new URL(req.url).pathname
  if (req.method === 'OPTIONS') {
    const headers = withCors(new Headers())
    // x-cyj-session is a non-simple header on the client's cross-site fetch —
    // without this the browser preflight rejects it (CYJ-20, same allowance
    // as room-authority).
    headers.set('Access-Control-Allow-Headers', 'Content-Type, apikey, x-cyj-session')
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    return new Response(null, { status: 204, headers })
  }

  if (path.endsWith('/result')) {
    if (req.method !== 'POST') {
      return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    }
    return handlePostResult(req)
  }
  if (path.endsWith('/next-set')) {
    if (req.method !== 'GET') {
      return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    }
    return handleNextSet(req)
  }
  return json({ error: 'not found' }, 404, withCors(new Headers()))
})
