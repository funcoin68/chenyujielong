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
let historyRows: { id: string; score: string; result: Record<string, string> }[] = []
let poolRows: { character: string; pinyin: string[]; complexity: number }[] = []
let kimiPrompts: string[] = []
let kimiReply = '[]'
let kimiStatus = 200
let characterInsertStatus = 201
let insertedCharacterRows: { character: string; pinyin: string[]; complexity: number }[] = []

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
  if (url.startsWith(`${ENV.KIMI_BASE_URL}/v1/messages`)) {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
    kimiPrompts.push(body.messages[0].content)
    if (kimiStatus !== 200) return jsonResponse({ error: 'kimi down' }, kimiStatus)
    return jsonResponse({ content: [{ text: kimiReply }] })
  }
  if (url.startsWith(`${SUPABASE_URL}/rest/v1/chinese_characters`)) {
    if (init?.method === 'POST') {
      if (characterInsertStatus !== 201) return jsonResponse({ error: 'insert failed' }, characterInsertStatus)
      const rows = JSON.parse(String(init.body)) as typeof insertedCharacterRows
      const fresh = rows.filter((r) => !poolRows.some((p) => p.character === r.character))
      poolRows.push(...fresh)
      insertedCharacterRows.push(...fresh)
      return jsonResponse(fresh, 201)
    }
    if (url.includes('select=character,pinyin,complexity')) return jsonResponse(poolRows)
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
    if (url.includes('select=id,result,score')) return jsonResponse(historyRows)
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
  historyRows = []
  poolRows = []
  kimiPrompts = []
  kimiReply = '[]'
  kimiStatus = 200
  characterInsertStatus = 201
  insertedCharacterRows = []
})

describe('char-quest edge GET /next-set retakes (CYJ-93)', () => {
  it('calls Kimi with the 33%/66% caps and enforces 1 correct + 2 incorrect when Kimi echoes the prior run', async () => {
    sessionUserId = 'user-retake-pq'
    poolRows = ['一', '二', '三', '四', '五'].map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 }))
    historyRows = [{ id: 'h1', score: '2/4', result: { 一: 'y', 二: 'y', 三: 'n', 四: 'n' } }]
    kimiReply = '["一","二","三"]'

    const res = await handler!(request('/next-set?size=3&game=pinyin_quest'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(kimiPrompts).toHaveLength(1)
    expect(kimiPrompts[0]).toContain('at most 1')
    expect(kimiPrompts[0]).toContain('at most 2')
    expect(body.fallback).toBe(true)
    expect(body.based_on_sessions).toEqual(['h1'])
    const chars = body.characters.map((r: { character: string }) => r.character)
    expect(chars.filter((c: string) => c === '一' || c === '二')).toHaveLength(1)
    expect(chars.filter((c: string) => c === '三' || c === '四')).toHaveLength(2)
  })

  it('first-time next-set skips Kimi and returns 3 complexity-1 rows', async () => {
    sessionUserId = 'user-first-pq'
    poolRows = ['一', '二', '三', '四'].map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 }))
    const res = await handler!(request('/next-set?size=3&game=pinyin_quest'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(kimiPrompts).toHaveLength(0)
    expect(body.fallback).toBe(false)
    expect(body.characters).toHaveLength(3)
  })
})

describe('char-quest edge GET /next-set 10-question Pinyin Quest (CYJ-94)', () => {
  const POOL_CHARS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '人', '口']
  const makePool = (chars: string[], complexity = 1) =>
    chars.map((c, i) => ({ character: c, pinyin: [`p${i}-${c}`], complexity }))
  const generatedReply = (chars: string[], complexity = 1) =>
    JSON.stringify(chars.map((c, i) => ({ character: c, pinyin: [`p${i}-${c}`], complexity })))
  const charsOf = (body: { characters: { character: string }[] }) => body.characters.map((r) => r.character)

  it('GET /next-set?size=10&game=pinyin_quest returns 10 rows with 3 correct + 7 incorrect from the latest stored pinyin_quest row', async () => {
    sessionUserId = 'user-cyj94-retake'
    poolRows = makePool(POOL_CHARS)
    historyRows = [
      { id: 'h2', score: '4/12', result: { 一: 'y', 二: 'y', 三: 'y', 四: 'y', 五: 'n', 六: 'n', 七: 'n', 八: 'n', 九: 'n', 十: 'n', 人: 'n', 口: 'n' } },
      { id: 'h1', score: '1/1', result: { 手: 'y' } },
    ]
    kimiReply = '["一","二","三","五","六","七","八","九","十","人"]'

    const res = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(kimiPrompts).toHaveLength(1)
    expect(kimiPrompts[0]).toMatch(/exactly 3 characters they got right/)
    expect(body.fallback).toBe(false)
    expect(body.based_on_sessions).toEqual(['h2', 'h1'])
    expect(body.characters).toHaveLength(10)
    expect(new Set(charsOf(body)).size).toBe(10)
    expect(charsOf(body).filter((c) => ['一', '二', '三', '四'].includes(c))).toHaveLength(3)
    expect(charsOf(body).filter((c) => ['五', '六', '七', '八', '九', '十', '人', '口'].includes(c))).toHaveLength(7)
  })

  it('short first-time and retake pools call Kimi generation, POST new rows to /chinese_characters, and return 10 distinct questions with no repeats', async () => {
    // First-time: only 3 complexity-1 rows (+ 2 harder rows that must not pad a beginner).
    sessionUserId = 'user-cyj94-first'
    poolRows = [...makePool(['一', '二', '三']), ...makePool(['学', '爱'], 4)]
    kimiReply = generatedReply(['四', '五', '六', '七', '八', '九', '十', '人'])
    const first = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(first.status).toBe(200)
    const firstBody = await first.json()
    expect(kimiPrompts).toHaveLength(1)
    expect(insertedCharacterRows).toHaveLength(8)
    expect(firstBody.fallback).toBe(false)
    expect(charsOf(firstBody)).toHaveLength(10)
    expect(new Set(charsOf(firstBody)).size).toBe(10)
    expect(firstBody.characters.every((r: { complexity: number }) => r.complexity === 1)).toBe(true)

    // Retake: 4 eligible rows + 6 generated → 10 distinct rows from a single Kimi call.
    sessionUserId = 'user-cyj94-retake-short'
    poolRows = makePool(['一', '二', '三', '四'])
    insertedCharacterRows = []
    historyRows = [{ id: 'h1', score: '2/4', result: { 一: 'y', 二: 'y', 三: 'n', 四: 'n' } }]
    kimiReply = generatedReply(['五', '六', '七', '八', '九', '十'])
    const retake = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(retake.status).toBe(200)
    const retakeBody = await retake.json()
    expect(kimiPrompts).toHaveLength(2)
    expect(insertedCharacterRows).toHaveLength(6)
    expect(retakeBody.fallback).toBe(true)
    expect(charsOf(retakeBody)).toHaveLength(10)
    expect(new Set(charsOf(retakeBody)).size).toBe(10)
  })

  it('Kimi generation failure, malformed generation JSON, failed character insert, or a pool still <10 after generation returns 503 (never a short 200)', async () => {
    // 1. Kimi HTTP failure
    sessionUserId = 'user-cyj94-fail-http'
    poolRows = makePool(['一', '二'])
    kimiStatus = 500
    let res = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(res.status).toBe(503)
    expect(insertedCharacterRows).toHaveLength(0)

    // 2. Malformed generation JSON
    sessionUserId = 'user-cyj94-fail-json'
    kimiStatus = 200
    kimiReply = 'Sorry, here are some characters'
    res = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(res.status).toBe(503)
    expect(insertedCharacterRows).toHaveLength(0)

    // 3. Failed character insert
    sessionUserId = 'user-cyj94-fail-insert'
    kimiReply = generatedReply(['三', '四', '五', '六', '七', '八', '九', '十', '人', '口'])
    characterInsertStatus = 500
    res = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(res.status).toBe(503)
    expect(insertedCharacterRows).toHaveLength(0)

    // 4. Generation succeeds + insert succeeds, but eligible pool is still <10
    sessionUserId = 'user-cyj94-fail-short'
    characterInsertStatus = 201
    kimiReply = generatedReply(['三', '四'])
    res = await handler!(request('/next-set?size=10&game=pinyin_quest'))
    expect(res.status).toBe(503)
    expect(insertedCharacterRows).toHaveLength(2)
  })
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

  it('awards server-derived XP for a completed pinyin_pop round and reflects it in GET /progress (CYJ-88 AC #1/#2)', async () => {
    sessionUserId = 'user-pop-complete'
    gameResultRows = [{ user_id: 'user-pop-complete', xp_awarded: 15 }]
    knownCharacters = [
      { character: '二', complexity: 5 },
      { character: '一', complexity: 5 },
      { character: '三', complexity: 4 },
    ]
    const res = await handler!(resultRequest(round(['二', '一', '三'], 'pinyin_pop')))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ sessionId: expect.any(String), xpAwarded: 25, totalXp: 40 })
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-pop-complete',
      game_enum: 'pinyin_pop',
      set_key: '一,三,二',
      set_difficulty: 'medium',
      xp_awarded: 25,
    })

    const progress = await handler!(request('/progress'))
    expect(progress.status).toBe(200)
    expect(await progress.json()).toEqual({ totalXp: 40 })
  })

  it('records an incomplete pinyin_pop round with 0 XP, NULL set metadata, and an unchanged total XP (CYJ-88 AC #3)', async () => {
    sessionUserId = 'user-pop-incomplete'
    gameResultRows = [{ user_id: 'user-pop-incomplete', xp_awarded: 25 }]
    knownCharacters = [
      { character: '一', complexity: 1 },
      { character: '二', complexity: 1 },
    ]
    const incomplete = {
      game_type: 'pinyin_pop',
      timestamp: '2026-12-10T12:00:00.000Z',
      result: { 一: 'y', 二: 'n' },
      score: '1/2',
    }
    const res = await handler!(resultRequest(incomplete))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ sessionId: expect.any(String), xpAwarded: 0, totalXp: 25 })
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-pop-incomplete',
      game_enum: 'pinyin_pop',
      set_key: null,
      set_difficulty: null,
      xp_awarded: 0,
    })

    const progress = await handler!(request('/progress'))
    expect(progress.status).toBe(200)
    expect(await progress.json()).toEqual({ totalXp: 25 })
  })

  it('leaves a pre-fix pinyin_pop row with xp_awarded = 0 untouched and uncounted (CYJ-88 AC #4)', async () => {
    sessionUserId = 'user-pop-legacy'
    gameResultRows = [{ user_id: 'user-pop-legacy', xp_awarded: 0 }]
    knownCharacters = [{ character: '一', complexity: 1 }]

    const before = await handler!(request('/progress'))
    expect(before.status).toBe(200)
    expect(await before.json()).toEqual({ totalXp: 0 })

    // A legacy 0-XP row has no first-award set_key, so a later completed
    // round for the same character still earns its first-time-set XP.
    const res = await handler!(resultRequest(round(['一'], 'pinyin_pop')))
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ xpAwarded: 15, totalXp: 15 })
    expect(gameResultRows[0]).toEqual({ user_id: 'user-pop-legacy', xp_awarded: 0 })
    expect(insertedRows.every((r) => r.user_id === 'user-pop-legacy')).toBe(true)
  })

  it('re-inserts a duplicate completed pinyin_pop set with 0 XP on 23505 instead of double-awarding (CYJ-88 AC #1)', async () => {
    sessionUserId = 'user-pop-duplicate'
    knownCharacters = [{ character: '龘', complexity: 10 }]
    duplicateNextInsert = true
    const res = await handler!(resultRequest(round(['龘'], 'pinyin_pop')))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ sessionId: expect.any(String), xpAwarded: 0, totalXp: 0 })
    expect(insertedRows).toHaveLength(2)
    expect(insertedRows[0]).toMatchObject({
      user_id: 'user-pop-duplicate',
      game_enum: 'pinyin_pop',
      set_key: '龘',
      set_difficulty: 'hard',
      xp_awarded: 40,
    })
    expect(insertedRows[1]).toMatchObject({
      user_id: 'user-pop-duplicate',
      game_enum: 'pinyin_pop',
      set_key: '龘',
      set_difficulty: 'hard',
      xp_awarded: 0,
    })

    const progress = await handler!(request('/progress'))
    expect(await progress.json()).toEqual({ totalXp: 0 })
  })
})
