import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  clearPendingDictationSave,
  fetchDictationSet,
  readPendingDictationSave,
  saveDictationResult,
  writePendingDictationSave,
  type SaveDictationResultPayload,
} from './dictationProClient'
import { saveSessionToken } from '../auth/sessionToken'
import { memoryStorage } from '../auth/memoryStorage'
import { DICTATION_DECK } from '../lib/dictationPro'
import { parseResultBody as parseWordResultBody } from '../lib/wordfactory/parseResultBody'

const configState = vi.hoisted(() => ({ functionsUrl: 'https://fn.example' }))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
}))

const QUESTIONS = DICTATION_DECK.map((q) => ({ word: q.word, characters: [...q.characters] }))
const PAYLOAD: SaveDictationResultPayload = {
  timestamp: '2026-12-13T12:00:00.000Z',
  result: Object.fromEntries(QUESTIONS.map((q, i) => [q.word, i < 7 ? 'y' : 'n'])),
  score: '7/10',
}

function mockFetch(impl: () => Promise<Response>) {
  const spy = vi.fn(impl)
  vi.stubGlobal('fetch', spy)
  return spy
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  configState.functionsUrl = 'https://fn.example'
})

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('sessionStorage', memoryStorage())
})

describe('fetchDictationSet (CYJ-105)', () => {
  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(() => Promise.reject(new Error('no fetch')))
    expect(await fetchDictationSet()).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests /dictation-pro/next-set with cookie credentials + session token and validates the bank', async () => {
    saveSessionToken('tok-dp')
    const spy = mockFetch(() =>
      Promise.resolve(new Response(JSON.stringify({ questions: QUESTIONS }), { status: 200 })),
    )
    expect(await fetchDictationSet()).toEqual({ kind: 'ok', questions: QUESTIONS })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/dictation-pro/next-set')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-dp')
  })

  it('maps 401, 500, and network throws to explicit results', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchDictationSet()).toEqual({ kind: 'unauthorized' })

    mockFetch(() => Promise.resolve(new Response('{"error":"fewer than 10 eligible words"}', { status: 500 })))
    expect(await fetchDictationSet()).toEqual({
      kind: 'error',
      message: 'could not load the next dictation set: fewer than 10 eligible words',
    })

    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect((await fetchDictationSet()).kind).toBe('error')
  })

  it.each([
    ['missing questions', '{"nope":true}'],
    ['non-JSON body', 'not json'],
    ['short 9-question set', JSON.stringify({ questions: QUESTIONS.slice(0, 9) })],
    ['duplicate words', JSON.stringify({ questions: [...QUESTIONS.slice(0, 9), QUESTIONS[0]] })],
    ['missing doubled char copy', JSON.stringify({ questions: [{ word: '谢谢', characters: ['谢', '你', '不', '客'] }, ...QUESTIONS.slice(1)] })],
  ])('rejects an invalid set (%s) as an error, never fixture data', async (_label, body) => {
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })))
    expect((await fetchDictationSet()).kind).toBe('error')
  })
})

describe('saveDictationResult + pending-save checkpoint (CYJ-105)', () => {
  it('matches the server contract: word-factory parseResultBody accepts the payload with no game_type and multi-char words', () => {
    writePendingDictationSave(PAYLOAD)
    const checkpoint = readPendingDictationSave()
    expect(checkpoint).not.toBeNull()
    expect(parseWordResultBody(checkpoint)).toEqual({ ok: true, result: PAYLOAD })
  })

  it('POSTs { timestamp, result, score } to /dictation-pro/result and dispatches progress only for fresh XP', async () => {
    saveSessionToken('tok-dp')
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const onChanged = vi.fn()
    win.addEventListener('cyj:progress-changed', onChanged)

    const spy = mockFetch(() =>
      Promise.resolve(new Response('{"recorded":10,"sessionId":"gr-1","xpAwarded":15,"totalXp":15}', { status: 201 })),
    )
    expect(await saveDictationResult(PAYLOAD)).toEqual({ kind: 'ok', recorded: 10, xpAwarded: 15 })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/dictation-pro/result')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-dp')
    expect(JSON.parse(init.body as string)).toEqual(PAYLOAD)
    expect(onChanged).toHaveBeenCalledTimes(1)

    // Reload / repeat finalization returns xpAwarded: 0 → no second progress event.
    mockFetch(() => Promise.resolve(new Response('{"recorded":10,"sessionId":"gr-2","xpAwarded":0}', { status: 201 })))
    expect(await saveDictationResult(PAYLOAD)).toEqual({ kind: 'ok', recorded: 10, xpAwarded: 0 })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('maps 401, 500, and malformed 2xx responses to errors without dispatching progress', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const onChanged = vi.fn()
    win.addEventListener('cyj:progress-changed', onChanged)

    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await saveDictationResult(PAYLOAD)).toEqual({ kind: 'unauthorized' })
    mockFetch(() => Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 })))
    expect(await saveDictationResult(PAYLOAD)).toEqual({
      kind: 'error',
      message: 'could not save the round result: result recording failed',
    })
    mockFetch(() => Promise.resolve(new Response('{"ok":true}', { status: 201 })))
    expect((await saveDictationResult(PAYLOAD)).kind).toBe('error')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('round-trips, validates, and clears the sessionStorage pending-save checkpoint', () => {
    expect(readPendingDictationSave()).toBeNull()
    writePendingDictationSave(PAYLOAD)
    expect(readPendingDictationSave()).toEqual(PAYLOAD)
    clearPendingDictationSave()
    expect(readPendingDictationSave()).toBeNull()

    sessionStorage.setItem('cyj.dictationPro.pendingSave', '{bad json')
    expect(readPendingDictationSave()).toBeNull()
    sessionStorage.setItem('cyj.dictationPro.pendingSave', JSON.stringify({ ...PAYLOAD, score: '9/10' }))
    expect(readPendingDictationSave()).toBeNull()
  })
})
