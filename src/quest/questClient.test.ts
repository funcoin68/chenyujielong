import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  fetchLearnerProgress,
  fetchNextSet,
  fetchWeeklyProgress,
  saveResult,
  type SaveResultPayload,
} from './questClient'
import { saveSessionToken } from '../auth/sessionToken'
import { memoryStorage } from '../auth/memoryStorage'

// Same convention as roomClient.test.ts: the functions URL is baked at build
// time; tests provide one and can flip it to '' to exercise the guard.
const configState = vi.hoisted(() => ({ functionsUrl: 'https://fn.example' }))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
}))

function mockFetch(impl: () => Promise<Response>) {
  const spy = vi.fn(impl)
  vi.stubGlobal('fetch', spy)
  return spy
}

const ROWS = [
  { character: '一', pinyin: ['yī'], complexity: 1 },
  { character: '好', pinyin: ['hǎo', 'hào'], complexity: 2 },
]

const okResponse = () =>
  Promise.resolve(
    new Response(
      JSON.stringify({ characters: ROWS, based_on_sessions: [], fallback: false }),
      { status: 200 },
    ),
  )

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  configState.functionsUrl = 'https://fn.example'
})

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()))

describe('fetchNextSet (CYJ-43)', () => {
  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(okResponse)
    const res = await fetchNextSet(10)
    expect(res).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests the next-set endpoint with the requested size and resolves the rows on a 200', async () => {
    const spy = mockFetch(okResponse)
    const res = await fetchNextSet(10)
    expect(res).toEqual({ kind: 'ok', characters: ROWS })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    // CYJ-49: the game param defaults to char_quest (the server's own default
    // for old clients), so the hero quiz sends its own enum explicitly.
    expect(url).toBe('https://fn.example/char-quest/next-set?size=10&game=char_quest')
    expect(init.credentials).toBe('include')
  })

  // CYJ-49 (AC #8): the pinyin → character quiz scopes its next-set history
  // to its own enum value.
  it('passes an explicit game param through to the next-set URL', async () => {
    const spy = mockFetch(okResponse)
    await fetchNextSet(10, 'pinyin_quest')
    const [url] = spy.mock.calls[0] as unknown as [string]
    expect(url).toBe('https://fn.example/char-quest/next-set?size=10&game=pinyin_quest')
  })

  it('sends the stored session token as x-cyj-session', async () => {
    saveSessionToken('tok-abc')
    const spy = mockFetch(okResponse)
    await fetchNextSet(10)
    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-abc')
  })

  it('maps a 401 to the unauthorized result (no session)', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchNextSet(10)).toEqual({ kind: 'unauthorized' })
  })

  it('maps a non-ok response to an error result carrying the server message', async () => {
    mockFetch(() =>
      Promise.resolve(
        new Response('{"error":"too many next-set requests, try again in a minute"}', {
          status: 429,
        }),
      ),
    )
    expect(await fetchNextSet(10)).toEqual({
      kind: 'error',
      message:
        'could not load the next character set: too many next-set requests, try again in a minute',
    })
  })

  it('maps a thrown fetch (offline) to an error result', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await fetchNextSet(10)
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  it('treats a 200 without a characters array as an error, never partial data', async () => {
    mockFetch(() => Promise.resolve(new Response('{"nope":true}', { status: 200 })))
    expect(await fetchNextSet(10)).toEqual({
      kind: 'error',
      message: 'game server returned an invalid response',
    })
  })

  it('treats an empty characters array as an error (the server contract is never-empty)', async () => {
    mockFetch(() => Promise.resolve(new Response('{"characters":[]}', { status: 200 })))
    expect(await fetchNextSet(10)).toEqual({
      kind: 'error',
      message: 'game server returned an invalid response',
    })
  })

  it.each([
    ['non-string character', { character: 5, pinyin: ['yī'], complexity: 1 }],
    ['empty pinyin array', { character: '一', pinyin: [], complexity: 1 }],
    ['non-string pinyin entry', { character: '一', pinyin: [7], complexity: 1 }],
    ['missing complexity', { character: '一', pinyin: ['yī'] }],
  ])('treats a malformed row (%s) as an error, never partial data', async (_label, row) => {
    mockFetch(() =>
      Promise.resolve(new Response(JSON.stringify({ characters: [row] }), { status: 200 })),
    )
    expect(await fetchNextSet(10)).toEqual({
      kind: 'error',
      message: 'game server returned an invalid response',
    })
  })
})

describe('saveResult (CYJ-44)', () => {
  const PAYLOAD: SaveResultPayload = {
    game_type: 'char_quest',
    timestamp: '2026-12-08T12:00:00.000Z',
    result: { 一: 'y', 好: 'n' },
    score: '1/2',
  }

  const okResponse = () =>
    Promise.resolve(new Response('{"sessionId":"s1"}', { status: 201 }))

  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(okResponse)
    const res = await saveResult(PAYLOAD)
    expect(res).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('POSTs the payload verbatim to the result endpoint with credentials', async () => {
    const spy = mockFetch(okResponse)
    const res = await saveResult(PAYLOAD)
    expect(res).toEqual({ kind: 'ok' })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/char-quest/result')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual(PAYLOAD)
  })

  // CYJ-49: the widened game_type carries the new enum through verbatim.
  it('POSTs a pinyin_quest payload verbatim', async () => {
    const spy = mockFetch(okResponse)
    const payload: SaveResultPayload = { ...PAYLOAD, game_type: 'pinyin_quest' }
    const res = await saveResult(payload)
    expect(res).toEqual({ kind: 'ok' })
    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual(payload)
  })

  it('sends the stored session token as x-cyj-session', async () => {
    saveSessionToken('tok-abc')
    const spy = mockFetch(okResponse)
    await saveResult(PAYLOAD)
    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-abc')
  })

  it('maps a 401 to the unauthorized result (no session)', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await saveResult(PAYLOAD)).toEqual({ kind: 'unauthorized' })
  })

  it('maps a non-ok response to an error result carrying the server message', async () => {
    mockFetch(() =>
      Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 })),
    )
    expect(await saveResult(PAYLOAD)).toEqual({
      kind: 'error',
      message: 'could not save the round result: result recording failed',
    })
  })

  it('maps a thrown fetch (offline) to an error result', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await saveResult(PAYLOAD)
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  // CYJ-84 AC #6: saving a new result notifies mounted progress panels.
  it('dispatches cyj:progress-changed on window only after a successful save', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const onChanged = vi.fn()
    win.addEventListener('cyj:progress-changed', onChanged)

    mockFetch(okResponse)
    expect(await saveResult(PAYLOAD)).toEqual({ kind: 'ok' })
    expect(onChanged).toHaveBeenCalledTimes(1)

    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await saveResult(PAYLOAD)).toEqual({ kind: 'unauthorized' })
    expect(onChanged).toHaveBeenCalledTimes(1)

    mockFetch(() => Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 })))
    expect((await saveResult(PAYLOAD)).kind).toBe('error')
    expect(onChanged).toHaveBeenCalledTimes(1)

    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect((await saveResult(PAYLOAD)).kind).toBe('error')
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})

describe('fetchLearnerProgress (CYJ-84 AC #6/#7)', () => {
  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(() => Promise.resolve(new Response('{}')))
    expect(await fetchLearnerProgress()).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests GET /char-quest/progress with credentials + session token and resolves totalXp', async () => {
    saveSessionToken('tok-abc')
    const spy = mockFetch(() => Promise.resolve(new Response('{"totalXp":60}', { status: 200 })))
    expect(await fetchLearnerProgress()).toEqual({ kind: 'ok', totalXp: 60 })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/char-quest/progress')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-abc')
  })

  it('maps 401 to the unauthorized result', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchLearnerProgress()).toEqual({ kind: 'unauthorized' })
  })

  it('maps a 500 to a visible error result', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"progress lookup failed"}', { status: 500 })))
    const res = await fetchLearnerProgress()
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('progress lookup failed')
  })

  it('maps a network failure to an error result', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await fetchLearnerProgress()
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  it.each([
    ['missing totalXp', '{"nope":1}'],
    ['negative totalXp', '{"totalXp":-5}'],
    ['string totalXp', '{"totalXp":"60"}'],
    ['non-JSON body', 'not json'],
  ])('treats a malformed 200 (%s) as an error, never silent 0 XP', async (_label, body) => {
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })))
    expect(await fetchLearnerProgress()).toEqual({
      kind: 'error',
      message: 'game server returned an invalid response',
    })
  })
})

describe('fetchWeeklyProgress (CYJ-122)', () => {
  const DAYS = [
    null,
    { char_quest: { rounds: 1, correct: 3, answers: 4 } },
    null,
    null,
    null,
    null,
    null,
  ]
  const okBody = () =>
    Promise.resolve(new Response(JSON.stringify({ days: DAYS, todayIndex: 3 }), { status: 200 }))

  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(okBody)
    expect(await fetchWeeklyProgress()).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests GET /char-quest/weekly with credentials + session token and resolves days/todayIndex', async () => {
    saveSessionToken('tok-abc')
    const spy = mockFetch(okBody)
    expect(await fetchWeeklyProgress()).toEqual({ kind: 'ok', days: DAYS, todayIndex: 3 })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/char-quest/weekly')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-abc')
  })

  it('maps 401 to the unauthorized result', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchWeeklyProgress()).toEqual({ kind: 'unauthorized' })
  })

  it('maps a 500 to a visible error result carrying the server message', async () => {
    mockFetch(() =>
      Promise.resolve(new Response('{"error":"weekly lookup failed"}', { status: 500 })),
    )
    const res = await fetchWeeklyProgress()
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('weekly lookup failed')
  })

  it('maps a thrown fetch (offline) to an error result', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await fetchWeeklyProgress()
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  const SEVEN_NULLS = [null, null, null, null, null, null, null]
  it.each([
    ['missing days', '{"todayIndex":3}'],
    ['missing todayIndex', `{"days":${JSON.stringify(SEVEN_NULLS)}}`],
    ['wrong day count', '{"days":[null,null],"todayIndex":3}'],
    ['bad todayIndex', `{"days":${JSON.stringify(SEVEN_NULLS)},"todayIndex":9}`],
    ['non-object day entry', '{"days":[42,null,null,null,null,null,null],"todayIndex":3}'],
    ['malformed tally', '{"days":[{"char_quest":{"rounds":"1","correct":1,"answers":1}},null,null,null,null,null,null],"todayIndex":3}'],
    ['negative tally', '{"days":[{"char_quest":{"rounds":-1,"correct":0,"answers":0}},null,null,null,null,null,null],"todayIndex":3}'],
    ['correct > answers', '{"days":[{"char_quest":{"rounds":1,"correct":5,"answers":4}},null,null,null,null,null,null],"todayIndex":3}'],
    ['unknown game enum', '{"days":[{"idiom_chain":{"rounds":1,"correct":1,"answers":1}},null,null,null,null,null,null],"todayIndex":3}'],
    ['non-JSON body', 'not json'],
  ])('treats a malformed 200 (%s) as an error, never silent defaults', async (_label, body) => {
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })))
    expect(await fetchWeeklyProgress()).toEqual({
      kind: 'error',
      message: 'game server returned an invalid response',
    })
  })

  it('accepts aggregated-but-undisplayed quest types (pinyin_quest, word_factory) in day slots', async () => {
    const days = [
      { pinyin_quest: { rounds: 1, correct: 1, answers: 2 } },
      null,
      { word_factory: { rounds: 2, correct: 3, answers: 4 } },
      null,
      null,
      null,
      null,
    ]
    mockFetch(() =>
      Promise.resolve(new Response(JSON.stringify({ days, todayIndex: 5 }), { status: 200 })),
    )
    expect(await fetchWeeklyProgress()).toEqual({ kind: 'ok', days, todayIndex: 5 })
  })

  it('CYJ-126: appends ?weeks_back=N to the weekly URL only when N > 0', async () => {
    const spy = mockFetch(okBody)
    await fetchWeeklyProgress(1)
    expect((spy.mock.calls[0] as unknown as [string])[0]).toBe(
      'https://fn.example/char-quest/weekly?weeks_back=1',
    )

    spy.mockClear()
    await fetchWeeklyProgress(0)
    expect((spy.mock.calls[0] as unknown as [string])[0]).toBe('https://fn.example/char-quest/weekly')

    spy.mockClear()
    await fetchWeeklyProgress()
    expect((spy.mock.calls[0] as unknown as [string])[0]).toBe('https://fn.example/char-quest/weekly')
  })

  it.each([[-1], [9], [1.5], [Number.NaN]])(
    'CYJ-126: rejects an out-of-range weeksBack (%s) with an error result and no network call',
    async (weeksBack) => {
      const spy = mockFetch(okBody)
      const res = await fetchWeeklyProgress(weeksBack)
      expect(res.kind).toBe('error')
      expect((res as { message: string }).message).toContain('weeksBack must be an integer between 0 and 8')
      expect(spy).not.toHaveBeenCalled()
    },
  )
})
