import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  clearPendingReadingNookSave,
  fetchReadingStory,
  readPendingReadingNookSave,
  saveReadingNookResult,
  writePendingReadingNookSave,
  type SaveReadingNookResultPayload,
} from './readingNookClient'
import { parseReadingNookResultBody } from '../lib/readingNook'
import { saveSessionToken } from '../auth/sessionToken'
import { memoryStorage } from '../auth/memoryStorage'

const configState = vi.hoisted(() => ({ functionsUrl: 'https://fn.example' }))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
}))

const STORY_ID = '11111111-2222-3333-4444-555555555555'
const STORY = {
  id: STORY_ID,
  title: '小明的学校',
  body: '小明早上去学校。小明最喜欢上语文课。放学后，小明和小红一起踢足球。',
  tier: 2,
  questions: [
    { position: 1, prompt: '谁早上去学校？', options: ['小明', '小红', '小刚', '小燕'], correctIndex: 0 },
    { position: 2, prompt: '小明最喜欢什么课？', options: ['数学课', '语文课', '英语课', '体育课'], correctIndex: 1 },
    { position: 3, prompt: '放学后小明做什么？', options: ['看书', '画画', '踢足球', '唱歌'], correctIndex: 2 },
  ],
}
const PAYLOAD: SaveReadingNookResultPayload = {
  story_id: STORY_ID,
  timestamp: '2026-12-30T12:00:00.000Z',
  result: { q1: 'y', q2: 'n', q3: 'y' },
  score: '2/3',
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

describe('fetchReadingStory (CYJ-127)', () => {
  it('returns an error result without a network call when FUNCTIONS_URL is not configured', async () => {
    configState.functionsUrl = ''
    const spy = mockFetch(() => Promise.reject(new Error('no fetch')))
    expect(await fetchReadingStory()).toEqual({ kind: 'error', message: 'game server is not configured' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('requests /reading-nook/story with cookie credentials + session token and validates the story', async () => {
    saveSessionToken('tok-rn')
    const spy = mockFetch(() => Promise.resolve(new Response(JSON.stringify({ story: STORY }), { status: 200 })))
    const result = await fetchReadingStory()
    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') expect(result.story.tier).toBe(2)
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/reading-nook/story')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-rn')
  })

  it('maps 401, 500, and network throws to explicit results', async () => {
    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await fetchReadingStory()).toEqual({ kind: 'unauthorized' })

    mockFetch(() => Promise.resolve(new Response('{"error":"no stories available for tier 2"}', { status: 500 })))
    expect(await fetchReadingStory()).toEqual({
      kind: 'error',
      message: 'could not load the next story: no stories available for tier 2',
    })

    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect((await fetchReadingStory()).kind).toBe('error')
  })

  it.each([
    ['missing story', '{"nope":true}'],
    ['non-JSON body', 'not json'],
    ['wrong tier question count', JSON.stringify({ story: { ...STORY, questions: STORY.questions.slice(0, 2) } })],
    ['Latin in the body', JSON.stringify({ story: { ...STORY, body: '小明 goes to school.' } })],
    ['three options', JSON.stringify({ story: { ...STORY, questions: [{ ...STORY.questions[0], options: ['小明', '小红', '小刚'] }, ...STORY.questions.slice(1)] } })],
  ])('rejects an invalid story (%s) as an error, never partial fixture data', async (_label, body) => {
    mockFetch(() => Promise.resolve(new Response(body, { status: 200 })))
    expect((await fetchReadingStory()).kind).toBe('error')
  })
})

describe('saveReadingNookResult + pending-save checkpoint (CYJ-127)', () => {
  it('matches the server contract: parseReadingNookResultBody accepts the checkpoint payload', () => {
    writePendingReadingNookSave(PAYLOAD)
    const checkpoint = readPendingReadingNookSave()
    expect(checkpoint).not.toBeNull()
    expect(parseReadingNookResultBody(checkpoint, 3)).toEqual({ ok: true, result: PAYLOAD })
    expect(parseReadingNookResultBody(checkpoint, 4).ok).toBe(false)
  })

  it('POSTs { story_id, timestamp, result, score } to /reading-nook/result and dispatches progress only for fresh XP', async () => {
    saveSessionToken('tok-rn')
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const onChanged = vi.fn()
    win.addEventListener('cyj:progress-changed', onChanged)

    const spy = mockFetch(() =>
      Promise.resolve(new Response('{"recorded":3,"sessionId":"gr-1","xpAwarded":25,"totalXp":85}', { status: 201 })),
    )
    expect(await saveReadingNookResult(PAYLOAD)).toEqual({ kind: 'ok', recorded: 3, xpAwarded: 25 })
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/reading-nook/result')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-rn')
    expect(JSON.parse(init.body as string)).toEqual(PAYLOAD)
    expect(onChanged).toHaveBeenCalledTimes(1)

    // Reload / repeat finalization returns xpAwarded: 0 → no second progress event.
    mockFetch(() => Promise.resolve(new Response('{"recorded":3,"sessionId":"gr-2","xpAwarded":0}', { status: 201 })))
    expect(await saveReadingNookResult(PAYLOAD)).toEqual({ kind: 'ok', recorded: 3, xpAwarded: 0 })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('maps 401, 500, and malformed 2xx responses to errors without dispatching progress', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    const onChanged = vi.fn()
    win.addEventListener('cyj:progress-changed', onChanged)

    mockFetch(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 })))
    expect(await saveReadingNookResult(PAYLOAD)).toEqual({ kind: 'unauthorized' })
    mockFetch(() => Promise.resolve(new Response('{"error":"unknown story_id"}', { status: 400 })))
    expect(await saveReadingNookResult(PAYLOAD)).toEqual({
      kind: 'error',
      message: 'could not save the round result: unknown story_id',
    })
    mockFetch(() => Promise.resolve(new Response('{"ok":true}', { status: 201 })))
    expect((await saveReadingNookResult(PAYLOAD)).kind).toBe('error')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('round-trips, validates, and clears the sessionStorage pending-save checkpoint', () => {
    expect(readPendingReadingNookSave()).toBeNull()
    writePendingReadingNookSave(PAYLOAD)
    expect(readPendingReadingNookSave()).toEqual(PAYLOAD)
    clearPendingReadingNookSave()
    expect(readPendingReadingNookSave()).toBeNull()

    sessionStorage.setItem('cyj.readingNook.pendingSave', '{bad json')
    expect(readPendingReadingNookSave()).toBeNull()
    // Score that contradicts the y count.
    sessionStorage.setItem(
      'cyj.readingNook.pendingSave',
      JSON.stringify({ ...PAYLOAD, score: '3/3' }),
    )
    expect(readPendingReadingNookSave()).toBeNull()
    // Non-uuid story id.
    sessionStorage.setItem(
      'cyj.readingNook.pendingSave',
      JSON.stringify({ ...PAYLOAD, story_id: 'not-a-uuid' }),
    )
    expect(readPendingReadingNookSave()).toBeNull()
    // Gapped keys (q1, q2, q4).
    sessionStorage.setItem(
      'cyj.readingNook.pendingSave',
      JSON.stringify({ ...PAYLOAD, result: { q1: 'y', q2: 'n', q4: 'y' }, score: '2/3' }),
    )
    expect(readPendingReadingNookSave()).toBeNull()
  })
})
