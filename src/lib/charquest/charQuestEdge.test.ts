/**
 * CYJ-84: executes the REAL supabase/functions/char-quest/index.ts Deno
 * entry file under Node (Deno.env / Deno.serve stubbed, PostgREST fetch
 * routed by URL) to verify GET /progress and server-derived XP awards +
 * 23505 duplicate handling on POST /result.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface DenoLike {
  env: { get(name: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): void
}
declare global {
  var Deno: DenoLike
}

const APP_BASE_URL = 'https://app.example.com'
const SUPABASE_URL = 'https://supabase.example.com'
const ENV: Record<string, string> = {
  APP_BASE_URL,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  KIMI_API_KEY: 'test-kimi-key',
  KIMI_MODEL: 'test-model',
  KIMI_BASE_URL: 'https://kimi.example.com',
}

type CapturedHandler = (req: Request) => Response | Promise<Response>

let handler: CapturedHandler | null = null
let sessionUserId = 'user-1'
let knownCharacters: { character: string; complexity: number }[] = []
let gameResultRows: { user_id: string; xp_awarded: number }[] = []
let progressLookupStatus = 200
let duplicateNextInsert = false
let insertedRows: Record<string, unknown>[] = []

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/sessions`)) {
    return jsonResponse([{ user_id: sessionUserId, expires_at: '2999-01-01T00:00:00.000Z' }])
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/chinese_characters`)) {
    return jsonResponse(knownCharacters)
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/game_results`)) {
    if (init?.method === 'POST') {
      const row = JSON.parse(String(init.body)) as Record<string, unknown>
      insertedRows.push(row)
      if (duplicateNextInsert) {
        duplicateNextInsert = false
        return jsonResponse(
          { code: '23505', message: 'duplicate key value violates unique constraint' },
          409,
        )
      }
      gameResultRows.push({ user_id: String(row.user_id), xp_awarded: Number(row.xp_awarded) })
      return jsonResponse([{ id: `result-${insertedRows.length}` }], 201)
    }
    if (progressLookupStatus !== 200) return jsonResponse({ error: 'db down' }, progressLookupStatus)
    return jsonResponse(gameResultRows.filter((r) => r.user_id === sessionUserId))
  }
  throw new Error(`unexpected fetch in char-quest edge test: ${url}`)
}

function request(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers)
  headers.set('x-cyj-session', 'valid-token')
  return new Request(`${SUPABASE_URL}/functions/v1/char-quest${path}`, { ...init, headers })
}

function resultRequest(body: unknown): Request {
  return request('/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => ENV[name] },
    serve: (h: CapturedHandler) => {
      handler = h
    },
  })
  vi.stubGlobal('fetch', vi.fn(mockFetch))
  await import('../../../supabase/functions/char-quest/index.ts')
  if (!handler) throw new Error('Deno.serve stub never captured the request handler')
})

beforeEach(() => {
  sessionUserId = 'user-1'
  knownCharacters = []
  gameResultRows = []
  progressLookupStatus = 200
  duplicateNextInsert = false
  insertedRows = []
})

describe('char-quest edge GET /progress (CYJ-84 AC #6/#7)', () => {
  it('rejects a session-less caller with 401', async () => {
    const res = await handler!(new Request(`${SUPABASE_URL}/functions/v1/char-quest/progress`))
    expect(res.status).toBe(401)
  })

  it('sums the session caller xp_awarded across game_results', async () => {
    gameResultRows = [
      { user_id: 'user-1', xp_awarded: 15 },
      { user_id: 'user-1', xp_awarded: 40 },
      { user_id: 'user-2', xp_awarded: 400 },
    ]
    const res = await handler!(request('/progress'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ totalXp: 55 })
  })

  it('maps a PostgREST failure to a loud 500 (rule 12)', async () => {
    progressLookupStatus = 500
    const res = await handler!(request('/progress'))
    expect(res.status).toBe(500)
  })
})

describe('char-quest edge POST /result XP awards (CYJ-84 AC #5)', () => {
  const round = (chars: string[], gameType = 'char_quest') => ({
    game_type: gameType,
    timestamp: '2026-12-10T12:00:00.000Z',
    result: Object.fromEntries(chars.map((c) => [c, 'y'])),
    score: `${chars.length}/${chars.length}`,
  })

  it('awards 15 XP for a first-time easy set and returns sessionId, xpAwarded, totalXp', async () => {
    knownCharacters = [
      { character: '一', complexity: 1 },
      { character: '二', complexity: 1 },
    ]
    const res = await handler!(resultRequest(round(['一', '二'])))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ sessionId: expect.any(String), xpAwarded: 15, totalXp: 15 })
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-1',
      set_difficulty: 'easy',
      xp_awarded: 15,
    })
    expect(typeof insertedRows[0].set_key).toBe('string')
  })

  it('on a 23505 unique-conflict race re-inserts the round with 0 XP instead of failing or double-awarding', async () => {
    sessionUserId = 'user-race'
    knownCharacters = [{ character: '龘', complexity: 10 }]
    duplicateNextInsert = true
    const res = await handler!(resultRequest(round(['龘'])))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ sessionId: expect.any(String), xpAwarded: 0, totalXp: 0 })
    expect(insertedRows).toHaveLength(2)
    expect(insertedRows[0].xp_awarded).toBe(40)
    expect(insertedRows[1]).toMatchObject({ user_id: 'user-race', xp_awarded: 0 })
  })

  it('records pinyin_quest rounds with 0 XP and no set key', async () => {
    sessionUserId = 'user-pinyin'
    knownCharacters = [{ character: '一', complexity: 1 }]
    const res = await handler!(resultRequest(round(['一'], 'pinyin_quest')))
    expect(res.status).toBe(201)
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-pinyin',
      game_enum: 'pinyin_quest',
      set_key: null,
      set_difficulty: null,
      xp_awarded: 0,
    })
  })
})
