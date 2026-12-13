/**
 * CYJ-99: executes the REAL supabase/functions/word-factory/index.ts under
 * Node (Deno.env / Deno.serve stubbed, PostgREST + Kimi fetch routed by URL)
 * to verify auth isolation, eligibility, 4+6 selection, Kimi fallback, and
 * single-batch round recording feeding subsequent next-sets.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface DenoLike {
  env: { get(name: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): void
}
declare global {
  var Deno: DenoLike
}

const SUPABASE_URL = 'https://supabase.example.com'
const KIMI_BASE_URL = 'https://kimi.example.com'
const ENV: Record<string, string> = {
  APP_BASE_URL: 'https://app.example.com',
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  KIMI_API_KEY: 'test-kimi-key',
  KIMI_MODEL: 'test-model',
  KIMI_BASE_URL,
}

type CapturedHandler = (req: Request) => Response | Promise<Response>
let handler: CapturedHandler | null = null
let sessionUserId: string | null = 'user-1'
let gameResultRows: { user_id: string; xp_awarded: number }[] = []
let poolRows: { word: string; meaning: string; candidates: string[]; complexity: number }[] = []
let answerRows: { user_id: string; word: string; correct: boolean; answered_at: string }[] = []
let insertStatus = 201
let gameResultInsertStatus = 201
let gameResultRowsInserted: Record<string, unknown>[] = []
let historyReads = 0
let insertedBatches: Record<string, unknown>[][] = []
let kimiPrompts: string[] = []
let kimiReply = '[]'
let kimiStatus = 200

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/sessions`)) {
    return sessionUserId
      ? jsonResponse([{ user_id: sessionUserId, expires_at: '2999-01-01T00:00:00.000Z' }])
      : jsonResponse([])
  }
  if (url.startsWith(`${KIMI_BASE_URL}/v1/messages`)) {
    kimiPrompts.push(JSON.parse(String(init?.body)).messages[0].content)
    return kimiStatus !== 200 ? jsonResponse({ error: 'down' }, kimiStatus) : jsonResponse({ content: [{ text: kimiReply }] })
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/game_results`)) {
    if (init?.method === 'POST') {
      const row = JSON.parse(String(init.body)) as Record<string, unknown>
      if (gameResultInsertStatus === 409 && Number(row.xp_awarded) > 0) return jsonResponse({ code: '23505' }, 409)
      if (gameResultInsertStatus !== 201 && gameResultInsertStatus !== 409) return jsonResponse({ error: 'db down' }, gameResultInsertStatus)
      gameResultRowsInserted.push(row)
      gameResultRows.push({ user_id: String(row.user_id), xp_awarded: Number(row.xp_awarded) })
      return jsonResponse([{ id: `gr-${gameResultRowsInserted.length}` }], 201)
    }
    return jsonResponse(gameResultRows.filter((r) => r.user_id === sessionUserId))
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/word_factory_words`)) {
    if (url.includes('word=in.')) {
      const decoded = decodeURIComponent(url.split('word=in.')[1])
      const requested = decoded.slice(1, -1).split(',').map((s) => s.replace(/^"|"$/g, ''))
      return jsonResponse(poolRows.filter((p) => requested.includes(p.word)).map((p) => ({ word: p.word, complexity: p.complexity })))
    }
    return jsonResponse(poolRows)
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/word_factory_answers`)) {
    if (init?.method === 'POST') {
      if (insertStatus !== 201) return jsonResponse({ error: 'db down' }, insertStatus)
      const batch = JSON.parse(String(init.body)) as Record<string, unknown>[]
      insertedBatches.push(batch)
      answerRows.push(...(batch as typeof answerRows))
      return jsonResponse(batch.map((_, i) => ({ id: `a-${answerRows.length - batch.length + i}` })), 201)
    }
    historyReads++
    return jsonResponse(answerRows.filter((r) => r.user_id === sessionUserId).sort((a, b) => b.answered_at.localeCompare(a.answered_at)))
  }
  throw new Error(`unexpected fetch: ${url}`)
}

const request = (path: string, init: RequestInit = {}, authed = true) => {
  const headers = new Headers(init.headers)
  if (authed) headers.set('x-cyj-session', 'valid-token')
  return new Request(`${SUPABASE_URL}/functions/v1/word-factory${path}`, { ...init, headers })
}
const resultRequest = (body: unknown, authed = true) =>
  request('/result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, authed)

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => ENV[k] }, serve: (h: CapturedHandler) => { handler = h } })
  vi.stubGlobal('fetch', vi.fn(mockFetch))
  await import('../../../supabase/functions/word-factory/index.ts')
  if (!handler) throw new Error('Deno.serve stub never captured handler')
})

const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const w = (n: number) => `${['学', '习', '玩'][Math.floor((n - 1) / 10)]}${NUMS[(n - 1) % 10]}`

beforeEach(() => {
  sessionUserId = 'user-1'
  gameResultRows = []
  poolRows = Array.from({ length: 30 }, (_, i) => ({
    word: w(i + 1),
    meaning: `word ${i + 1}`,
    candidates: ['的', '是', '在'],
    complexity: i < 20 ? 1 : 2,
  }))
  answerRows = []
  insertStatus = 201
  gameResultInsertStatus = 201
  gameResultRowsInserted = []
  historyReads = 0
  insertedBatches = []
  kimiPrompts = []
  kimiReply = '[]'
  kimiStatus = 200
})

describe('CYJ-99 word-factory edge auth + selection + recording', () => {
  it('rejects unauthenticated GET /next-set and POST /result with 401 before any history read or write', async () => {
    const get = await handler!(request('/next-set', {}, false))
    const post = await handler!(resultRequest({ timestamp: 'x' }, false))
    expect(get.status).toBe(401)
    expect(post.status).toBe(401)
    expect(historyReads).toBe(0)
    expect(insertedBatches).toHaveLength(0)
  })

  it('first-time learner skips Kimi and gets 10 unique complexity-1 questions', async () => {
    const res = await handler!(request('/next-set'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(kimiPrompts).toHaveLength(0)
    expect(body.fallback).toBe(false)
    expect(body.questions).toHaveLength(10)
    expect(new Set(body.questions.map((q: { word: string }) => q.word)).size).toBe(10)
    expect(body.questions.every((q: { word: string }) => poolRows.find((p) => p.word === q.word)!.complexity === 1)).toBe(true)
  })

  it('calls Kimi with history, accepts a valid 4+6 reply, and falls back cleanly on Kimi failure', async () => {
    gameResultRows = [{ user_id: 'user-1', xp_awarded: 120 }] // eligible [1, 2]
    answerRows = [1, 2, 3, 4].map((n) => ({
      user_id: 'user-1',
      word: w(n),
      correct: false,
      answered_at: `2026-12-${10 + n}T00:00:00Z`,
    }))
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      // Fisher-Yates (rand=0) over [w1..w4] (or reversed DB order) samples all 4.
      const unseen = poolRows.slice(4, 10).map((x) => x.word)
      kimiReply = JSON.stringify([w(1), w(2), w(3), w(4), ...unseen])
      const ok = await handler!(request('/next-set'))
      const okBody = await ok.json()
      expect(kimiPrompts).toHaveLength(1)
      expect(kimiPrompts[0]).toContain('Include these 4 reinforcement words')
      expect(okBody.fallback).toBe(false)
      expect(new Set(okBody.questions.slice(0, 4).map((q: { word: string }) => q.word))).toEqual(
        new Set([w(1), w(2), w(3), w(4)]),
      )
      expect(okBody.questions.slice(4).map((q: { word: string }) => q.word)).toEqual(unseen)

      kimiStatus = 500
      const fallback = await handler!(request('/next-set'))
      const fbBody = await fallback.json()
      expect(fbBody.fallback).toBe(true)
      expect(fbBody.questions).toHaveLength(10)
      expect(new Set(fbBody.questions.slice(0, 4).map((q: { word: string }) => q.word))).toEqual(
        new Set([w(1), w(2), w(3), w(4)]),
      )
    } finally {
      rand.mockRestore()
    }
  })

  it('clamps the reinforcement target to eligible seen history and accepts a 2+8 reply', async () => {
    answerRows = [
      { user_id: 'user-1', word: w(1), correct: false, answered_at: '2026-12-10T00:00:00Z' },
      { user_id: 'user-1', word: w(2), correct: true, answered_at: '2026-12-09T00:00:00Z' },
    ]
    const unseen = poolRows.slice(2, 10).map((x) => x.word)
    kimiReply = JSON.stringify([w(1), w(2), ...unseen])
    const res = await handler!(request('/next-set'))
    const body = await res.json()
    expect(kimiPrompts[0]).toContain('Include these 2 reinforcement words')
    expect(body.fallback).toBe(false)
    expect(body.questions.map((q: { word: string }) => q.word)).toEqual([w(1), w(2), ...unseen])
  })

  it('records a 10-word run in ONE batch insert with session user_id, saves game_results + XP, then reinforces those mistakes', async () => {
    const result = Object.fromEntries(poolRows.slice(0, 10).map((x, i) => [x.word, i < 2 ? 'n' : 'y']))
    const post = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '8/10' }))
    expect(post.status).toBe(201)
    expect(await post.json()).toEqual({
      recorded: 10,
      sessionId: 'gr-1',
      xpAwarded: 15,
      totalXp: 15,
    })
    // CYJ-100: the XP-bearing game_results row lands BEFORE the answer batch.
    expect(gameResultRowsInserted).toHaveLength(1)
    expect(gameResultRowsInserted[0]).toMatchObject({
      user_id: 'user-1',
      game_enum: 'word_factory',
      score: '8/10',
      set_difficulty: 'easy',
      xp_awarded: 15,
    })
    expect(gameResultRowsInserted[0].set_key).toEqual(
      poolRows.slice(0, 10).map((p) => p.word).sort().join(','),
    )
    expect(insertedBatches).toHaveLength(1)
    expect(insertedBatches[0]).toHaveLength(10)
    expect(insertedBatches[0].every((r) => r.user_id === 'user-1')).toBe(true)

    kimiReply = '[]' // invalid LLM reply → deterministic fallback uses recorded outcomes
    const next = await handler!(request('/next-set'))
    const words = (await next.json()).questions.map((q: { word: string }) => q.word)
    const seenBefore = new Set(poolRows.slice(0, 10).map((p) => p.word))
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words).toContain(w(1))
    expect(words).toContain(w(2))
    expect(words.filter((word: string) => seenBefore.has(word))).toHaveLength(4)
    expect(words.filter((word: string) => !seenBefore.has(word))).toHaveLength(6)
  })

  it('prices complexity-2 and complexity-3 word sets at 25 and 40 XP (CYJ-100)', async () => {
    for (const row of poolRows) row.complexity = 2
    const result = Object.fromEntries(poolRows.slice(0, 10).map((x) => [x.word, 'y']))
    const post = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '10/10' }))
    expect(post.status).toBe(201)
    expect(await post.json()).toMatchObject({ xpAwarded: 25, totalXp: 25 })
    expect(gameResultRowsInserted[0]).toMatchObject({ set_difficulty: 'medium', xp_awarded: 25 })

    gameResultRows = []
    gameResultRowsInserted = []
    for (const row of poolRows) row.complexity = 3
    const hard = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '10/10' }))
    expect(hard.status).toBe(201)
    expect(await hard.json()).toMatchObject({ xpAwarded: 40, totalXp: 40 })
    expect(gameResultRowsInserted[0]).toMatchObject({ set_difficulty: 'hard', xp_awarded: 40 })
  })

  it('inserts game_results BEFORE answers: a game_results failure skips the answer batch; a retry after answer-batch failure dedupes XP via 23505 (CYJ-100)', async () => {
    const result = Object.fromEntries(poolRows.slice(0, 10).map((x) => [x.word, 'y']))
    // 1) game_results insert fails → 500, no answer batch written.
    gameResultInsertStatus = 500
    const failedGr = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '10/10' }))
    expect(failedGr.status).toBe(500)
    expect(insertedBatches).toHaveLength(0)

    // 2) game_results succeeds (15 XP) but the answer batch fails → loud 500.
    gameResultInsertStatus = 201
    insertStatus = 500
    const failedBatch = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '10/10' }))
    expect(failedBatch.status).toBe(500)
    expect(gameResultRowsInserted).toHaveLength(1)
    expect(gameResultRows[0].xp_awarded).toBe(15)

    // 3) Client Retry save: game_results hits 23505 → re-inserts with 0 XP,
    // then the answer batch succeeds — XP is never double-awarded.
    insertStatus = 201
    gameResultInsertStatus = 409
    const retried = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '10/10' }))
    expect(retried.status).toBe(201)
    expect(await retried.json()).toEqual({
      recorded: 10,
      sessionId: 'gr-2',
      xpAwarded: 0,
      totalXp: 15,
    })
    expect(gameResultRowsInserted).toHaveLength(2)
    expect(gameResultRowsInserted[1]).toMatchObject({ game_enum: 'word_factory', xp_awarded: 0 })
    expect(insertedBatches).toHaveLength(1)
  })

  it('maps unknown words to 400 and failed batch inserts to a loud 500', async () => {
    const result = { ...Object.fromEntries(poolRows.slice(0, 9).map((w) => [w.word, 'y'])), 未知词: 'n' }
    expect((await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result, score: '9/10' }))).status).toBe(400)
    insertStatus = 500
    const valid = Object.fromEntries(poolRows.slice(0, 10).map((w) => [w.word, 'y']))
    expect((await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result: valid, score: '10/10' }))).status).toBe(500)
  })
})
