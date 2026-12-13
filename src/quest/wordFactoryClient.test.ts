import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  fetchWordFactorySet,
  saveWordFactoryResult,
  type SaveWordFactoryResultPayload,
} from './wordFactoryClient'
import { saveSessionToken } from '../auth/sessionToken'
import { memoryStorage } from '../auth/memoryStorage'
import { WORD_FACTORY_DECK } from '../lib/wordFactory'

// Same convention as questClient.test.ts: the functions URL is baked at build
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

const QUESTIONS = WORD_FACTORY_DECK.slice(0, 10).map((q) => ({ ...q, candidates: [...q.candidates] }))

const okSetResponse = () =>
  Promise.resolve(
    new Response(JSON.stringify({ questions: QUESTIONS, fallback: false }), { status: 200 }),
  )

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  configState.functionsUrl = 'https://fn.example'
})

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()))

describe('fetchWordFactorySet (CYJ-100)', () => {
  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(okSetResponse)
    const res = await fetchWordFactorySet()
    expect(res).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests /word-factory/next-set with the size, cookie credentials, and session token', async () => {
    saveSessionToken('tok-wf')
    const spy = mockFetch(okSetResponse)
    const res = await fetchWordFactorySet(10)
    expect(res).toEqual({ kind: 'ok', questions: QUESTIONS })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/word-factory/next-set?size=10')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-wf')
  })

  it('maps a 401 to the unauthorized result (session expired)', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchWordFactorySet()).toEqual({ kind: 'unauthorized' })
  })

  it('maps a non-ok response to an error carrying the server message', async () => {
    mockFetch(() =>
      Promise.resolve(
        new Response('{"error":"too many next-set requests, try again in a minute"}', { status: 429 }),
      ),
    )
    expect(await fetchWordFactorySet()).toEqual({
      kind: 'error',
      message: 'could not load the next word set: too many next-set requests, try again in a minute',
    })
  })

  it('maps a thrown fetch (offline) to an error result', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await fetchWordFactorySet()
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  it.each([
    ['missing questions', '{"nope":true}'],
    ['non-JSON body', 'not json'],
    [
      'short 9-question set',
      JSON.stringify({ questions: QUESTIONS.slice(0, 9), fallback: false }),
    ],
    [
      'duplicate words',
      JSON.stringify({ questions: [...QUESTIONS.slice(0, 9), QUESTIONS[0]], fallback: false }),
    ],
    [
      'malformed question row',
      JSON.stringify({
        questions: [{ ...QUESTIONS[0], candidates: [5, '校'] }, ...QUESTIONS.slice(1)],
      }),
    ],
  ])('treats an invalid payload (%s) as an error, never fixture data', async (_label, body) => {
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })))
    const res = await fetchWordFactorySet()
    expect(res.kind).toBe('error')
  })
})

describe('saveWordFactoryResult (CYJ-100)', () => {
  const PAYLOAD: SaveWordFactoryResultPayload = {
    timestamp: '2026-12-13T12:00:00.000Z',
    result: Object.fromEntries(QUESTIONS.map((q, i) => [q.word, i < 7 ? 'y' : 'n'])),
    score: '7/10',
  }

  const okSaveResponse = () =>
    Promise.resolve(
      new Response('{"recorded":10,"sessionId":"gr-1","xpAwarded":15,"totalXp":15}', { status: 201 }),
    )

  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(okSaveResponse)
    const res = await saveWordFactoryResult(PAYLOAD)
    expect(res).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('POSTs { timestamp, result, score } (no game_type) to /word-factory/result with credentials + token', async () => {
    saveSessionToken('tok-wf')
    const spy = mockFetch(okSaveResponse)
    const res = await saveWordFactoryResult(PAYLOAD)
    expect(res).toEqual({ kind: 'ok', recorded: 10, xpAwarded: 15 })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/word-factory/result')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-wf')
    expect(JSON.parse(init.body as string)).toEqual(PAYLOAD)
    expect(JSON.parse(init.body as string)).not.toHaveProperty('game_type')
  })

  it('returns recorded without xpAwarded when the server omits XP fields', async () => {
    mockFetch(() => Promise.resolve(new Response('{"recorded":10}', { status: 201 })))
    expect(await saveWordFactoryResult(PAYLOAD)).toEqual({ kind: 'ok', recorded: 10 })
  })

  it('maps a 401 to the unauthorized result', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await saveWordFactoryResult(PAYLOAD)).toEqual({ kind: 'unauthorized' })
  })

  it('maps a 500 and a network throw to error results', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 })))
    expect(await saveWordFactoryResult(PAYLOAD)).toEqual({
      kind: 'error',
      message: 'could not save the round result: result recording failed',
    })
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const res = await saveWordFactoryResult(PAYLOAD)
    expect(res.kind).toBe('error')
    expect((res as { message: string }).message).toContain('network error')
  })

  it('treats a 2xx with a missing/invalid recorded count or negative xpAwarded as an error', async () => {
    mockFetch(() => Promise.resolve(new Response('{"ok":true}', { status: 201 })))
    expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('error')
    mockFetch(() => Promise.resolve(new Response('{"recorded":10,"xpAwarded":-5}', { status: 201 })))
    expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('error')
  })

  it('dispatches cyj:progress-changed only when a successful save awards XP', async () => {
    const onChanged = vi.fn()
    window.addEventListener('cyj:progress-changed', onChanged)
    try {
      mockFetch(okSaveResponse)
      expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('ok')
      expect(onChanged).toHaveBeenCalledTimes(1)

      mockFetch(() => Promise.resolve(new Response('{"recorded":10,"xpAwarded":0}', { status: 201 })))
      expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('ok')
      expect(onChanged).toHaveBeenCalledTimes(1)

      mockFetch(() => Promise.resolve(new Response('{"recorded":10}', { status: 201 })))
      expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('ok')
      expect(onChanged).toHaveBeenCalledTimes(1)

      mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
      expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('unauthorized')
      expect(onChanged).toHaveBeenCalledTimes(1)

      mockFetch(() => Promise.resolve(new Response('{"error":"down"}', { status: 500 })))
      expect((await saveWordFactoryResult(PAYLOAD)).kind).toBe('error')
      expect(onChanged).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('cyj:progress-changed', onChanged)
    }
  })
})
