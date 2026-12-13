/**
 * CYJ-105: executes the REAL supabase/functions/dictation-pro/index.ts under
 * Node (Deno.env / Deno.serve stubbed, PostgREST fetch routed by URL) to
 * verify cookie auth isolation, 10-word launch validation, Dictation Pro-only
 * history reinforcement, and atomic single-row finalization with 23505 dedupe.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateDictationSet } from '../dictationPro.ts'

interface DenoLike {
  env: { get(name: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): void
}
declare global {
  var Deno: DenoLike
}

const SUPABASE_URL = 'https://supabase.example.com'
const ENV: Record<string, string> = {
  APP_BASE_URL: 'https://app.example.com',
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
}

type CapturedHandler = (req: Request) => Response | Promise<Response>
let handler: CapturedHandler | null = null
let sessionUserId: string | null = 'user-1'
let poolRows: { word: string; meaning: string; candidates: string[]; complexity: number }[] = []
let gameResultRows: {
  user_id: string
  game_enum: string
  timestamp: string
  result: Record<string, 'y' | 'n'>
  xp_awarded: number
}[] = []
let gameResultInsertStatus = 201
let insertedRows: Record<string, unknown>[] = []
let historyReads: string[] = []
let poolReads = 0

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/sessions`)) {
    return sessionUserId
      ? jsonResponse([{ user_id: sessionUserId, expires_at: '2999-01-01T00:00:00.000Z' }])
      : jsonResponse([])
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/game_results`)) {
    if (init?.method === 'POST') {
      const row = JSON.parse(String(init.body)) as Record<string, unknown>
      if (gameResultInsertStatus === 409 && Number(row.xp_awarded) > 0) return jsonResponse({ code: '23505' }, 409)
      if (gameResultInsertStatus !== 201 && gameResultInsertStatus !== 409) {
        return jsonResponse({ error: 'db down' }, gameResultInsertStatus)
      }
      insertedRows.push(row)
      gameResultRows.push(row as (typeof gameResultRows)[number])
      return jsonResponse([{ id: `gr-${insertedRows.length}` }], 201)
    }
    if (url.includes('game_enum=eq.dictation_pro')) {
      historyReads.push(url)
      return jsonResponse(gameResultRows.filter((r) => r.user_id === sessionUserId && r.game_enum === 'dictation_pro'))
    }
    return jsonResponse(gameResultRows.filter((r) => r.user_id === sessionUserId).map((r) => ({ xp_awarded: r.xp_awarded })))
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/word_factory_words`)) {
    poolReads++
    if (url.includes('word=in.')) {
      const decoded = decodeURIComponent(url.split('word=in.')[1])
      const requested = decoded.slice(1, -1).split(',').map((s) => s.replace(/^"|"$/g, ''))
      return jsonResponse(poolRows.filter((p) => requested.includes(p.word)).map((p) => ({ word: p.word, complexity: p.complexity })))
    }
    return jsonResponse(poolRows)
  }
  throw new Error(`unexpected fetch: ${url}`)
}

const request = (path: string, init: RequestInit = {}, authed = true) => {
  const headers = new Headers(init.headers)
  if (authed) headers.set('x-cyj-session', 'valid-token')
  return new Request(`${SUPABASE_URL}/functions/v1/dictation-pro${path}`, { ...init, headers })
}
const resultRequest = (body: unknown, authed = true) =>
  request('/result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, authed)

const w = (n: number) => `词${String.fromCodePoint(0x4e00 + n * 10)}`

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => ENV[k] }, serve: (h: CapturedHandler) => { handler = h } })
  vi.stubGlobal('fetch', vi.fn(mockFetch))
  await import('../../../supabase/functions/dictation-pro/index.ts')
  if (!handler) throw new Error('Deno.serve stub never captured handler')
})

beforeEach(() => {
  sessionUserId = 'user-1'
  poolRows = Array.from({ length: 26 }, (_, i) => ({
    word: i === 0 ? '常常' : w(i),
    meaning: `word ${i + 1}`,
    candidates: [i === 0 ? '常' : w(i)[1], '的', '是'],
    complexity: i <= 10 ? 1 : 2,
  }))
  gameResultRows = []
  gameResultInsertStatus = 201
  insertedRows = []
  historyReads = []
  poolReads = 0
})

describe('CYJ-105 dictation-pro edge auth + launch + finalization', () => {
  it('rejects unauthenticated GET /next-set and POST /result with 401 before any DB read or write', async () => {
    const get = await handler!(request('/next-set', {}, false))
    const post = await handler!(resultRequest({ timestamp: 'x' }, false))
    expect(get.status).toBe(401)
    expect(post.status).toBe(401)
    expect(historyReads).toHaveLength(0)
    expect(poolReads).toBe(0)
    expect(insertedRows).toHaveLength(0)
  })

  it('launches a 10-question full-bank set scoped to Dictation Pro history (Word Factory rows ignored)', async () => {
    gameResultRows = [
      { user_id: 'user-1', game_enum: 'word_factory', timestamp: '2026-12-13T09:00:00Z', result: { [w(10)]: 'n' }, xp_awarded: 15 },
      { user_id: 'user-1', game_enum: 'dictation_pro', timestamp: '2026-12-12T09:00:00Z', result: { [w(1)]: 'n', [w(2)]: 'n' }, xp_awarded: 0 },
    ]
    const res = await handler!(request('/next-set'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.questions).toHaveLength(10)
    expect(historyReads).toHaveLength(1)
    expect(historyReads[0]).toContain('game_enum=eq.dictation_pro')
    const words = body.questions.map((q: { word: string }) => q.word)
    // The only seen words reinforced come from Dictation Pro history (w1, w2), never w10 (Word Factory miss).
    const seen = new Set([w(1), w(2), w(10)])
    expect(new Set(words.filter((word: string) => seen.has(word)))).toEqual(new Set([w(1), w(2)]))
    const validated = validateDictationSet(body.questions)
    const doubled = validated.find((q) => q.word === '常常')!
    expect(doubled.characters.filter((c) => c === '常')).toHaveLength(2)
  })

  it('returns a loud 500 instead of a partial set when fewer than 10 eligible words exist', async () => {
    poolRows = poolRows.slice(0, 9)
    const res = await handler!(request('/next-set'))
    expect(res.status).toBe(500)
    expect((await res.json()).questions).toBeUndefined()
  })

  it('persists ONE game_results row with DB-derived complexity/XP and awards XP once on 23505 retry', async () => {
    for (const row of poolRows) row.complexity = 2
    const result = Object.fromEntries(poolRows.slice(0, 10).map((p, i) => [p.word, i < 8 ? 'y' : 'n']))
    const payload = { timestamp: '2026-12-13T10:00:00Z', result, score: '8/10' }

    const post = await handler!(resultRequest(payload))
    expect(post.status).toBe(201)
    expect(await post.json()).toEqual({ recorded: 10, sessionId: 'gr-1', xpAwarded: 25, totalXp: 25 })
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-1',
      game_enum: 'dictation_pro',
      score: '8/10',
      set_difficulty: 'medium',
      xp_awarded: 25,
    })
    expect(insertedRows[0].set_key).toEqual(poolRows.slice(0, 10).map((p) => p.word).sort().join(','))

    // Repeat finalization (reload / Retry after timeout) hits the partial unique index.
    gameResultInsertStatus = 409
    const retry = await handler!(resultRequest(payload))
    expect(retry.status).toBe(201)
    expect(await retry.json()).toEqual({ recorded: 10, sessionId: 'gr-2', xpAwarded: 0, totalXp: 25 })
    expect(insertedRows).toHaveLength(2)
    expect(insertedRows[1]).toMatchObject({ game_enum: 'dictation_pro', xp_awarded: 0 })
    expect(gameResultRows.reduce((sum, r) => sum + r.xp_awarded, 0)).toBe(25)
  })

  it('maps <10 outcomes and unknown words to 400 with zero inserts, and DB insert failure to 500', async () => {
    const nine = Object.fromEntries(poolRows.slice(0, 9).map((p) => [p.word, 'y']))
    expect((await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result: nine, score: '9/9' }))).status).toBe(400)

    const unknown = { ...Object.fromEntries(poolRows.slice(0, 9).map((p) => [p.word, 'y'])), 未知词: 'n' }
    expect((await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result: unknown, score: '9/10' }))).status).toBe(400)
    expect(insertedRows).toHaveLength(0)

    gameResultInsertStatus = 500
    const ten = Object.fromEntries(poolRows.slice(0, 10).map((p) => [p.word, 'y']))
    const failed = await handler!(resultRequest({ timestamp: '2026-12-13T10:00:00Z', result: ten, score: '10/10' }))
    expect(failed.status).toBe(500)
    expect(insertedRows).toHaveLength(0)
  })
})
