// reading-nook: Reading Nook 阅读小书屋 backend (CYJ-127).
// Transport only — tier resolution, story validation/selection, result
// validation, and XP pricing live in src/lib/readingNook.ts and
// src/lib/charquest/awardXpDecision.ts (shared verbatim with Vitest).
// Grading is client-side (same accepted tradeoff as CYJ-105): the served
// story carries correctIndex for immediate feedback; only finished rounds
// persist, as ONE atomic game_results row with no fixture fallback.
import { resolveUserId } from '../../../src/lib/auth/session.ts'
import { awardXpDecision, sumXpAwarded, type XpAward } from '../../../src/lib/charquest/awardXpDecision.ts'
import { clampResultTimestamp, gameResultInsertRow } from '../../../src/lib/charquest/recordResultDecision.ts'
import { recordResultDecision } from '../../../src/lib/wordfactory/recordResultDecision.ts'
import {
  QUESTION_COUNT_BY_TIER,
  parseReadingNookResultBody,
  pickStory,
  readingNookTierForXp,
  type ReadingStory,
} from '../../../src/lib/readingNook.ts'

const REQUIRED_ENV = ['APP_BASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
const missingEnv = REQUIRED_ENV.filter((name) => !Deno.env.get(name))
if (missingEnv.length > 0) {
  console.error(`FATAL reading-nook: missing env vars: ${missingEnv.join(', ')} — set them in Supabase project secrets`)
}
const configured = missingEnv.length === 0

const CONFIG = {
  appBaseUrl: (Deno.env.get('APP_BASE_URL') ?? '').replace(/\/+$/, ''),
  supabaseUrl: (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, ''),
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
}

// Service-role PostgREST: RLS is enabled with NO policies on reading_nook_*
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
    console.error(`reading-nook: session lookup failed: HTTP ${res.status}`)
    return null
  }
  return ((await res.json()) as { expires_at: string; user_id: string }[])?.[0] ?? null
}

// Per-user in-memory sliding-window throttle, checked BEFORE any DB read.
const RATE_WINDOW_MS = 60_000
const hitsByRoute = { story: new Map<string, number[]>(), result: new Map<string, number[]>() }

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

interface StoryRow {
  id: string
  title: string
  body: string
  tier: number
}

interface QuestionRow {
  story_id: string
  position: number
  prompt: string
  options: string[]
  correct_index: number
}

async function selectStoryPool(tier: number): Promise<StoryRow[] | null> {
  const res = await rest(`/reading_nook_stories?tier=eq.${tier}&select=id,title,body,tier`)
  if (!res.ok) return null
  return (await res.json()) as StoryRow[]
}

async function selectQuestionsFor(storyIds: string[]): Promise<QuestionRow[] | null> {
  const inList = `(${storyIds.map((id) => `"${id}"`).join(',')})`
  const res = await rest(
    `/reading_nook_questions?story_id=in.${encodeURIComponent(inList)}&select=story_id,position,prompt,options,correct_index&order=position.asc`,
  )
  if (!res.ok) return null
  return (await res.json()) as QuestionRow[]
}

// CYJ-127: one game_results insert per finished round. set_key is the story
// id, so the partial first-award unique index (user_id, game_enum, set_key
// WHERE xp_awarded > 0) makes a re-read of the same story a 23505 duplicate;
// the reload/Retry path re-inserts with 0 XP instead of double-awarding
// (dictation-pro precedent).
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
    body: JSON.stringify(gameResultInsertRow(userId, 'reading_nook', timestamp, result, score, award)),
  })
  if (!res.ok) {
    if (res.status === 409) {
      const err = (await res.json().catch(() => null)) as { code?: unknown } | null
      if (err?.code === '23505') return { ok: false, duplicate: true }
    }
    console.error(`reading-nook: game_results insert failed: HTTP ${res.status}`)
    return { ok: false }
  }
  const rows = (await res.json()) as { id: string }[]
  if (!rows?.[0]) {
    console.error('reading-nook: game_results insert returned no representation')
    return { ok: false }
  }
  return { ok: true, resultId: rows[0].id }
}

async function handleGetStory(req: Request): Promise<Response> {
  const headers = withCors(new Headers())
  const userId = await authenticate(req)
  if (!userId) return json({ error: 'no session' }, 401, headers)
  if (throttled(hitsByRoute.story, userId, 20)) {
    return json({ error: 'too many story requests, try again in a minute' }, 429, headers)
  }

  const totalXp = await selectTotalXp(userId)
  if (totalXp === null) {
    console.error('reading-nook: XP lookup failed')
    return json({ error: 'progress lookup failed' }, 500, headers)
  }
  const tier = readingNookTierForXp(totalXp)
  const pool = await selectStoryPool(tier)
  if (!pool) {
    console.error('reading-nook: story pool lookup failed')
    return json({ error: 'story pool lookup failed' }, 500, headers)
  }
  if (pool.length === 0) {
    console.error(`reading-nook: story pool for tier ${tier} is empty`)
    return json({ error: `no stories available for tier ${tier}` }, 500, headers)
  }
  const questions = await selectQuestionsFor(pool.map((s) => s.id))
  if (!questions) {
    console.error('reading-nook: question lookup failed')
    return json({ error: 'question lookup failed' }, 500, headers)
  }
  const byStory = new Map<string, QuestionRow[]>()
  for (const q of questions) {
    byStory.set(q.story_id, [...(byStory.get(q.story_id) ?? []), q])
  }
  const candidates = pool.map((s) => ({
    id: s.id,
    title: s.title,
    body: s.body,
    tier: s.tier,
    questions: (byStory.get(s.id) ?? []).map((q) => ({
      position: q.position,
      prompt: q.prompt,
      options: q.options,
      correctIndex: q.correct_index,
    })),
  }))
  try {
    const story: ReadingStory = pickStory(candidates, tier)
    return json({ story }, 200, headers)
  } catch (err) {
    // A seeded pool that fails validation is a server-side bug, never a
    // learner-facing 200 with a null/partial story (rule 12).
    console.error(`reading-nook: story selection failed: ${err instanceof Error ? err.message : 'unknown'}`)
    return json({ error: 'story selection failed' }, 500, headers)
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
  const storyId = (body as Record<string, unknown> | null)?.story_id
  if (typeof storyId !== 'string' || storyId.length === 0) {
    return json({ error: 'story_id must be a story uuid' }, 400, headers)
  }

  // Verify the story BEFORE parsing the result so the expected question
  // count comes from the DB row, never from the client payload.
  const storyRes = await rest(`/reading_nook_stories?id=eq.${encodeURIComponent(storyId)}&select=id,tier`)
  if (!storyRes.ok) {
    console.error(`reading-nook: story lookup failed: HTTP ${storyRes.status}`)
    return json({ error: 'story lookup failed' }, 500, headers)
  }
  const storyRows = (await storyRes.json()) as { id: string; tier: number }[]
  const storyRow = storyRows?.[0]
  if (!storyRow) {
    return json({ error: 'unknown story_id' }, 400, headers)
  }
  const expectedByTier = QUESTION_COUNT_BY_TIER[storyRow.tier as keyof typeof QUESTION_COUNT_BY_TIER]
  const questionRes = await rest(
    `/reading_nook_questions?story_id=eq.${encodeURIComponent(storyId)}&select=position`,
  )
  if (!questionRes.ok) {
    console.error(`reading-nook: question count lookup failed: HTTP ${questionRes.status}`)
    return json({ error: 'question lookup failed' }, 500, headers)
  }
  const questionCount = ((await questionRes.json()) as { position: number }[]).length
  if (questionCount !== expectedByTier) {
    // DB drift between the tier table and the seeded rows is a loud 500,
    // never a silently mis-keyed result payload (rule 12).
    console.error(`reading-nook: story ${storyId} has ${questionCount} questions, tier ${storyRow.tier} expects ${expectedByTier}`)
    return json({ error: 'story data is inconsistent' }, 500, headers)
  }

  const parsed = parseReadingNookResultBody(body, questionCount)
  if (!parsed.ok) return json({ error: parsed.reason }, 400, headers)
  if (throttled(hitsByRoute.result, userId, 10)) {
    return json({ error: 'too many results submitted, try again in a minute' }, 429, headers)
  }

  const answeredAt = clampResultTimestamp(parsed.result.timestamp)
  const award = awardXpDecision({
    gameType: 'reading_nook',
    completed: true,
    characters: [],
    complexities: [],
    storyId: parsed.result.story_id,
    storyTier: storyRow.tier,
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
      recorded: Object.keys(parsed.result.result).length,
      sessionId: inserted.resultId,
      xpAwarded: effectiveAward.xpAwarded,
      ...(totalXp !== null ? { totalXp } : {}),
    },
  })
  return json(decision.body, decision.status, headers)
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (!configured) {
    return json({ error: 'reading-nook not configured' }, 500, withCors(new Headers()))
  }
  const path = new URL(req.url).pathname
  if (req.method === 'OPTIONS') {
    const headers = withCors(new Headers())
    headers.set('Access-Control-Allow-Headers', 'Content-Type, apikey, x-cyj-session')
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    return new Response(null, { status: 204, headers })
  }
  if (path.endsWith('/story')) {
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    return handleGetStory(req)
  }
  if (path.endsWith('/result')) {
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, withCors(new Headers()))
    return handlePostResult(req)
  }
  return json({ error: 'not found' }, 404, withCors(new Headers()))
})
