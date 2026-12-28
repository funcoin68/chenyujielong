// char-quest: Char Quest persistence + adaptive next-set selection (CYJ-45).
// Transport only — decision logic lives in src/lib/charquest/ (see
// supabase/functions/README.md): this file owns env checks, session-cookie
// resolution, PostgREST IO, the Kimi (Anthropic-compatible) Messages API
// call, and HTTP responses; src/lib/charquest/ owns every branch decision
// (400/401/201/200/500 mapping, set selection, fallback policy).
import { parseResultBody, GAME_TYPES } from '../../../src/lib/charquest/parseResultBody.ts'
import type { GameType } from '../../../src/lib/charquest/parseResultBody.ts'
import { recordResultDecision, gameResultInsertRow, clampResultTimestamp } from '../../../src/lib/charquest/recordResultDecision.ts'
import { awardXpDecision, sumXpAwarded } from '../../../src/lib/charquest/awardXpDecision.ts'
import type { XpAward } from '../../../src/lib/charquest/awardXpDecision.ts'
import { nextSetDecision, recentSessionsPath, gameResultRowToHistoryEntry } from '../../../src/lib/charquest/nextSetDecision.ts'
import type { GameResultRow, SessionHistoryEntry } from '../../../src/lib/charquest/nextSetDecision.ts'
import { QUEST_WINDOW_SIZE, REVIEW_ITEM_COUNT, selectTargetTier } from '../../../src/lib/charquest/complexityTier.ts'
import type { CharacterPoolRow } from '../../../src/lib/charquest/deterministicSet.ts'
import { buildNextSetPrompt, parseLlmCharacterList } from '../../../src/lib/charquest/llmPrompt.ts'
import { buildQuestionGenerationPrompt, parseGeneratedQuestions } from '../../../src/lib/charquest/questionGeneration.ts'
import { resolveUserId } from '../../../src/lib/auth/session.ts'
import { weekDaysFromRows } from '../../../src/lib/progress/weeklyCard.ts'
import type { WeeklyStatsRow } from '../../../src/lib/progress/weeklyCard.ts'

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
// this function can touch game_results (same isolation as users/sessions/
// rooms/chinese_characters).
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

// Which of the submitted characters exist in chinese_characters, mapped to
// their server-authoritative complexity (CYJ-84 AC #5 — never client input).
// The whole in-list filter value is percent-encoded before interpolation
// (CYJ-23 discipline: client-supplied values never reach the query string
// raw). A failed lookup is a loud 500 (CYJ-23), never a fake "unknown
// character" 400.
async function selectKnownCharacters(
  characters: string[],
): Promise<{ ok: true; complexities: Map<string, number> } | { ok: false }> {
  const inList = `(${characters.map((c) => `"${c}"`).join(',')})`
  const res = await rest(
    `/chinese_characters?select=character,complexity&character=in.${encodeURIComponent(inList)}`,
  )
  if (!res.ok) {
    console.error(`char-quest: character lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { character: string; complexity: number }[]
  return {
    ok: true,
    complexities: new Map(rows.map((r) => [r.character, r.complexity])),
  }
}

// ONE insert per finished round (CYJ-45 AC #2) — the CYJ-41 cross-PostgREST
// partial-write hazard (session row without outcome rows) is gone with the
// two-table schema. A failed insert is a loud 500 (rule 12), never a silent
// partial write. CYJ-84: a unique-violation (23505) on the partial
// first-award index is reported as duplicate: true so the caller can record
// the completed round with 0 XP instead of double-awarding.
async function insertGameResult(
  userId: string,
  gameEnum: string,
  timestamp: string,
  result: Record<string, 'y' | 'n'>,
  score: string,
  award: XpAward,
): Promise<{ ok: true; resultId: string } | { ok: false; duplicate?: boolean }> {
  const res = await rest('/game_results', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(gameResultInsertRow(userId, gameEnum, timestamp, result, score, award)),
  })
  if (!res.ok) {
    if (res.status === 409) {
      const err = (await res.json().catch(() => null)) as { code?: unknown } | null
      if (err?.code === '23505') return { ok: false, duplicate: true }
    }
    // Status only — PostgREST error bodies can echo constraint names/SQL
    // detail into edge-function logs (CYJ-24 review discipline).
    console.error(`char-quest: result insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { id: string }[]
  if (!rows?.[0]) {
    console.error('char-quest: result insert returned no representation')
    return { ok: false }
  }
  return { ok: true, resultId: rows[0].id }
}

// Sum the caller's xp_awarded across game_results (CYJ-84). userId is always
// the session-derived id, so one learner can never read another's XP.
async function selectTotalXp(
  userId: string,
): Promise<{ ok: true; totalXp: number } | { ok: false }> {
  const res = await rest(
    `/game_results?user_id=eq.${encodeURIComponent(userId)}&select=xp_awarded`,
  )
  if (!res.ok) {
    console.error(`char-quest: XP sum lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { xp_awarded: unknown }[]
  const totalXp = Array.isArray(rows) ? sumXpAwarded(rows) : null
  if (totalXp === null) {
    console.error('char-quest: XP sum lookup returned an invalid xp_awarded total')
    return { ok: false }
  }
  return { ok: true, totalXp }
}

// The caller's last 10 game_results rows for ONE game — one round trip. The
// path (user scoping, CYJ-49 game_enum scoping, timestamp ordering, limit=10)
// comes from the shared recentSessionsPath builder and the jsonb→history
// mapping from gameResultRowToHistoryEntry; both are Vitest-covered in
// src/lib, so userId is always the server-derived session row id and the
// query can only return the caller's rows for the requested game.
async function selectRecentSessions(
  userId: string,
  gameType: GameType,
): Promise<{ ok: true; sessions: SessionHistoryEntry[] } | { ok: false }> {
  const res = await rest(recentSessionsPath(userId, gameType))
  if (!res.ok) {
    console.error(`char-quest: history lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as GameResultRow[]
  return { ok: true, sessions: rows.map(gameResultRowToHistoryEntry).slice(0, QUEST_WINDOW_SIZE) }
}

// CYJ-107: full-quest seen + latest-10 review aggregation runs INSIDE
// Postgres via one single-row RPC — never streaming unbounded game_results
// rows to the Edge Function. Both user_id and game_enum are server-derived,
// and EXECUTE is granted only to service_role.
interface QuestSetContextRow {
  seen_characters: string[]
  review_characters: string[]
}

async function selectQuestSetContext(
  userId: string,
  gameType: GameType,
): Promise<{ ok: true; context: QuestSetContextRow } | { ok: false }> {
  const res = await rest('/rpc/quest_set_context', {
    method: 'POST',
    body: JSON.stringify({
      p_user_id: userId,
      p_game_type: gameType,
      p_window_limit: QUEST_WINDOW_SIZE,
    }),
  })
  if (!res.ok) {
    console.error(`char-quest: quest context lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as QuestSetContextRow[]
  const row = rows?.[0]
  if (!row || !Array.isArray(row.seen_characters) || !Array.isArray(row.review_characters)) {
    console.error('char-quest: quest context lookup returned an invalid shape')
    return { ok: false }
  }
  return { ok: true, context: row }
}

async function selectCharacterPool(): Promise<{ ok: true; pool: CharacterPoolRow[] } | { ok: false }> {
  const res = await rest('/chinese_characters?select=character,pinyin,complexity')
  if (!res.ok) {
    console.error(`char-quest: character pool lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  return { ok: true, pool: (await res.json()) as CharacterPoolRow[] }
}

// CYJ-94 AC #5: persist validated LLM-generated dictionary rows. Concurrent
// learners generating the same character are deduped by the PK; the returned
// representation holds only the rows this call actually inserted.
async function insertGeneratedCharacters(
  rows: CharacterPoolRow[],
): Promise<{ ok: true; inserted: CharacterPoolRow[] } | { ok: false }> {
  const res = await rest('/chinese_characters', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(rows),
  })
  if (!res.ok) {
    console.error(`char-quest: generated character insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  return { ok: true, inserted: (await res.json()) as CharacterPoolRow[] }
}

// The ONLY paid call in this function. Any failure — network error, timeout,
// non-2xx, unexpected shape — returns null and the decision layer degrades
// to the deterministic fallback (AC #7); failures are logged status-only
// (the response body can echo request detail into logs). Selection output is
// checked against chinese_characters in the decision layer; CYJ-94 generation
// output is validated in src/lib and persisted via insertGeneratedCharacters.
// The wire format is the Anthropic Messages API, which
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
        // CYJ-58: pin Kimi (anthropic-compatible) to its non-thinking setting —
        // a no-op on non-thinking models. Thinking mode needlessly slows
        // next-set selection.
        thinking: { type: 'disabled' },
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

// POST /result: persist one finished round as ONE game_results row (CYJ-45
// AC #2). Auth boundary first: a session-less caller always gets 401
// regardless of body shape, so validation behavior never leaks to
// unauthenticated callers.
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

  // Existence is checked BEFORE the insert: the jsonb result column has no
  // FK to chinese_characters, so this pre-check is the ONLY guard keeping an
  // unknown character a 400, never a 500 (AC #3).
  const characters = Object.keys(parsed.result.result)
  const known = await selectKnownCharacters(characters)
  if (!known.ok) {
    return json({ error: 'character lookup failed' }, 500, headers)
  }
  const unknownCharacters = characters.filter((c) => !known.complexities.has(c))
  if (unknownCharacters.length > 0) {
    const decision = recordResultDecision({ unknownCharacters, inserted: null })
    return json(decision.body, decision.status, headers)
  }

  // CYJ-84 AC #5 / CYJ-88: set difficulty, XP, and completion (every result
  // entry is 'y', i.e. a cleared grid) are derived server-side from the
  // validated result map and looked-up character complexities — never from
  // client input.
  const award = awardXpDecision({
    gameType: parsed.result.gameType,
    completed: characters.every((c) => parsed.result.result[c] === 'y'),
    characters,
    complexities: characters.map((c) => known.complexities.get(c)!),
  })
  const timestamp = clampResultTimestamp(parsed.result.timestamp)

  let inserted = await insertGameResult(
    userId,
    parsed.result.gameType,
    timestamp,
    parsed.result.result,
    parsed.result.score,
    award,
  )
  let effectiveAward = award
  if (!inserted.ok && inserted.duplicate) {
    // Concurrent duplicate submit (double-click / retry race): the first
    // insert already earned XP; record this completed round with 0 XP.
    effectiveAward = { setKey: award.setKey, setDifficulty: award.setDifficulty, xpAwarded: 0 }
    inserted = await insertGameResult(
      userId,
      parsed.result.gameType,
      timestamp,
      parsed.result.result,
      parsed.result.score,
      effectiveAward,
    )
  }
  if (!inserted.ok) {
    // Loud 500 (rule 12) — never a silent partial write.
    const decision = recordResultDecision({ unknownCharacters: [], inserted: null })
    return json(decision.body, decision.status, headers)
  }
  const total = await selectTotalXp(userId)
  const decision = recordResultDecision({
    unknownCharacters: [],
    // The round IS saved; if the follow-up sum read failed, omit totalXp
    // rather than falsely reporting the saved round as a 500.
    inserted: {
      sessionId: inserted.resultId,
      xpAwarded: effectiveAward.xpAwarded,
      ...(total.ok ? { totalXp: total.totalXp } : {}),
    },
  })
  return json(decision.body, decision.status, headers)
}

// GET /progress (CYJ-84 AC #6/#7): the session caller's summed XP.
async function handleGetProgress(req: Request): Promise<Response> {
  const headers = withCors(new Headers())

  const session = await resolveUserId(
    req.headers.get('cookie'),
    req.headers.get('x-cyj-session'),
    lookupSession,
  )
  if (session.kind !== 'ok') {
    return json({ error: 'no session' }, 401, headers)
  }
  const total = await selectTotalXp(session.row.user_id)
  if (!total.ok) {
    return json({ error: 'progress lookup failed' }, 500, headers)
  }
  return json({ totalXp: total.totalXp }, 200, headers)
}

// CYJ-122/126: the session caller's quest aggregates for the current-UTC-week
// (weeksBack 0) or a past Mon–Sun window (weeksBack 1+). The
// weekly_quest_stats RPC reads ONLY the daily_quest_stats aggregate table
// (one narrow row per user/day/quest) — never an unbounded game_results
// scan. Row→week mapping and validation live in the shared lib
// (weekDaysFromRows), so this closure is PostgREST transport only; a
// malformed RPC result is a loud 500 (rule 12), never a partial card.
async function selectWeeklyStats(
  userId: string,
  weeksBack: number,
): Promise<{ ok: true; days: unknown[]; todayIndex: number } | { ok: false }> {
  const res = await rest('/rpc/weekly_quest_stats', {
    method: 'POST',
    body: JSON.stringify({ p_user_id: userId, p_weeks_back: weeksBack }),
  })
  if (!res.ok) {
    console.error(`char-quest: weekly stats lookup failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rawRows = (await res.json()) as Record<string, unknown>[]
  if (!Array.isArray(rawRows)) {
    console.error('char-quest: weekly stats lookup returned a non-array')
    return { ok: false }
  }
  // PostgREST returns SQL column names; the shared lib speaks camelCase
  // (same Row → Entry mapping discipline as gameResultRowToHistoryEntry).
  // weekDaysFromRows validates every value below.
  const rows: WeeklyStatsRow[] = rawRows.map((r) => ({
    dayIndex: r.day_index,
    game: r.game_enum,
    rounds: r.rounds,
    correct: r.correct,
    answers: r.answers,
    todayIndex: r.today_index,
  })) as WeeklyStatsRow[]
  const week = weekDaysFromRows(rows)
  if (!week.ok) {
    console.error('char-quest: weekly stats lookup returned an invalid shape')
    return { ok: false }
  }
  return { ok: true, days: week.days, todayIndex: week.todayIndex }
}

// GET /weekly (CYJ-122, CYJ-126): the signed-in learner's "This week" card
// data, or — with ?weeks_back=N — the report for the Nth prior Mon–Sun UTC
// window. A missing param defaults to the current week (pre-CYJ-126 clients
// keep their exact behavior); a non-integer or out-of-range value is a 400,
// never a PostgREST error (the same discipline as the size param below).
const WEEKS_BACK_MIN = 0
const WEEKS_BACK_MAX = 8

async function handleGetWeekly(req: Request): Promise<Response> {
  const headers = withCors(new Headers())

  const session = await resolveUserId(
    req.headers.get('cookie'),
    req.headers.get('x-cyj-session'),
    lookupSession,
  )
  if (session.kind !== 'ok') {
    return json({ error: 'no session' }, 401, headers)
  }

  const weeksBackParam = new URL(req.url).searchParams.get('weeks_back')
  let weeksBack = 0
  if (weeksBackParam !== null) {
    if (!/^\d+$/.test(weeksBackParam)) {
      return json({ error: 'weeks_back must be an integer between 0 and 8' }, 400, headers)
    }
    weeksBack = Number(weeksBackParam)
    if (weeksBack < WEEKS_BACK_MIN || weeksBack > WEEKS_BACK_MAX) {
      return json({ error: 'weeks_back must be an integer between 0 and 8' }, 400, headers)
    }
  }

  const week = await selectWeeklyStats(session.row.user_id, weeksBack)
  if (!week.ok) {
    return json({ error: 'weekly lookup failed' }, 500, headers)
  }
  return json({ days: week.days, todayIndex: week.todayIndex }, 200, headers)
}

const DEFAULT_SET_SIZE = 10
const MAX_SET_SIZE = 50

// GET /next-set: the adaptive question set (AC #4/#5/#7). No history →
// deterministic complexity-1 set (no LLM call). With history → the latest
// <=10 sets + the single-row quest_set_context RPC determine the target tier
// and up to 2 review items; any LLM failure or off-target reply degrades to
// the deterministic fallback with fallback: true.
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

  // CYJ-49: which game's history scopes the set. A missing param defaults to
  // 'char_quest' so already-deployed pre-CYJ-49 clients keep their exact
  // behavior; an unknown value is a 400 (never a PostgREST filter error).
  const gameParam = new URL(req.url).searchParams.get('game')
  let gameType: GameType = 'char_quest'
  if (gameParam !== null) {
    if (!(GAME_TYPES as readonly string[]).includes(gameParam)) {
      return json({ error: `game must be one of: ${GAME_TYPES.join(', ')}` }, 400, headers)
    }
    gameType = gameParam as GameType
  }

  // Throttle BEFORE the first PostgREST read: an over-budget caller must not
  // generate unbudgeted backend traffic (and the LLM route is the only paid
  // call). Counts requests that passed auth + size validation.
  if (writeThrottled(nextSetHits, userId, NEXT_SET_MAX_PER_WINDOW)) {
    return json({ error: 'too many next-set requests, try again in a minute' }, 429, headers)
  }

  const [history, contextResult] = await Promise.all([
    selectRecentSessions(userId, gameType),
    selectQuestSetContext(userId, gameType),
  ])
  if (!history.ok || !contextResult.ok) {
    return json({ error: 'history lookup failed' }, 500, headers)
  }
  const { context } = contextResult
  const pool = await selectCharacterPool()
  if (!pool.ok) {
    return json({ error: 'character pool lookup failed' }, 500, headers)
  }
  if (pool.pool.length === 0 && gameType !== 'pinyin_quest') {
    // AC #7's "never an empty response" is absolute: an empty dictionary is a
    // server misconfiguration — a loud 500 (rule 12), never a silent 200 with
    // characters: []. Pinyin Quest instead tries LLM pool refill below.
    return json({ error: 'character pool is empty' }, 500, headers)
  }

  const targetTier = selectTargetTier({
    history: history.sessions,
    pool: pool.pool,
    seenCharacters: context.seen_characters,
  })
  const reviewSet = new Set(context.review_characters)
  const eligibleCount = (rows: CharacterPoolRow[]) =>
    rows.filter(
      (r) =>
        r.pinyin.length > 0 &&
        (history.sessions.length === 0
          ? r.complexity === 1
          : r.complexity >= targetTier || reviewSet.has(r.character)),
    ).length

  // CYJ-94 AC #5/#6 + CYJ-107: refill a short Pinyin Quest pool once via Kimi
  // at the learner's targetTier, persist the new rows, and fail loudly (503)
  // if the eligible pool is still < size.
  let poolRows = pool.pool
  let generated = false
  if (gameType === 'pinyin_quest' && eligibleCount(poolRows) < size) {
    generated = true
    const needed = size - eligibleCount(poolRows)
    const complexity = targetTier
    const raw = await callKimi(
      buildQuestionGenerationPrompt(poolRows.map((r) => r.character), needed, complexity),
    )
    if (raw === null) {
      return json({ error: 'question generation failed' }, 503, headers)
    }
    const newRows = parseGeneratedQuestions(
      raw,
      new Set(poolRows.map((r) => r.character)),
      needed,
      complexity,
    )
    if (newRows === null) {
      return json({ error: 'question generation returned invalid questions' }, 503, headers)
    }
    if (newRows.length > 0) {
      const inserted = await insertGeneratedCharacters(newRows)
      if (!inserted.ok) {
        return json({ error: 'generated questions could not be saved' }, 503, headers)
      }
      poolRows = [...poolRows, ...inserted.inserted]
    }
    const eligible = eligibleCount(poolRows)
    if (eligible < size) {
      return json({ error: `only ${eligible} of ${size} questions are available` }, 503, headers)
    }
  }

  let llmOutput: string[] | null = null
  if (!generated && history.sessions.length > 0) {
    // When generation already ran, compose deterministically from the
    // augmented pool so the request costs at most one Kimi round trip.
    const raw = await callKimi(
      buildNextSetPrompt(history.sessions, size, poolRows, {
        targetTier,
        requiredReview: context.review_characters.slice(0, Math.min(REVIEW_ITEM_COUNT, size)),
        seenCharacters: context.seen_characters,
        game: gameType,
      }),
    )
    llmOutput = raw === null ? null : parseLlmCharacterList(raw)
  }

  const decision = nextSetDecision({
    history: history.sessions,
    pool: poolRows,
    size,
    llmOutput,
    game: gameType,
    seenCharacters: context.seen_characters,
    reviewCharacters: context.review_characters,
  })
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
  if (path.endsWith('/progress')) {
    if (req.method !== 'GET') {
      return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    }
    return handleGetProgress(req)
  }
  if (path.endsWith('/weekly')) {
    if (req.method !== 'GET') {
      return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    }
    return handleGetWeekly(req)
  }
  return json({ error: 'not found' }, 404, withCors(new Headers()))
})
