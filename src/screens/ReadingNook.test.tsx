// @vitest-environment jsdom
// CYJ-127: Reading Nook is a REAL backed quest — the old AC #8 "never
// touches the network" suite inverts: fetch is mocked (vi.stubGlobal) and
// every suite asserts FETCHED content renders, the result POSTs exactly
// once with the q1..qN map, and guests get a sign-in panel with zero
// story/result traffic.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ReadingNook from './ReadingNook'
import { QUESTION_COUNT_BY_TIER } from '../lib/readingNook'
import { memoryStorage } from '../auth/memoryStorage'

const configState = vi.hoisted(() => ({ functionsUrl: 'https://fn.example' }))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
  SUPABASE_ANON_KEY: 'anon-key',
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
let fetchSpy: ReturnType<typeof vi.fn>

/** The signed-in /auth/me response body. */
const USER = { id: 'u1', email: 'jane@example.com', display_name: 'Jane', avatar_url: null }

const STORY_ID = '11111111-2222-3333-4444-555555555555'

function question(position: number, correctAnswer: string, wrong: string[]) {
  return {
    position,
    prompt: `第${position}个问题`,
    options: [correctAnswer, ...wrong],
    correctIndex: 0,
  }
}

/** A valid tier-2 story: three questions (tier 2 count), deterministic correct answers. */
const STORY_T3 = {
  id: STORY_ID,
  title: '小明的学校',
  body: '小明早上去学校。小明最喜欢上语文课。放学后，小明和小红一起踢足球。',
  tier: 2,
  questions: [
    question(1, '小明', ['小红', '小刚', '小燕']),
    question(2, '语文课', ['数学课', '英语课', '体育课']),
    question(3, '踢足球', ['看书', '画画', '唱歌']),
  ],
}

const STORIES_BY_TIER: Record<number, unknown> = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].map((tier) => {
    const count = QUESTION_COUNT_BY_TIER[tier as keyof typeof QUESTION_COUNT_BY_TIER]
    return [
      tier,
      {
        id: STORY_ID,
        title: '分层故事',
        body: '这是一个按照等级编写的小故事，内容只适合对应的等级。',
        tier,
        questions: Array.from({ length: count }, (_, i) =>
          question(i + 1, `正确答案${i + 1}`, [`干扰项${i + 1}甲`, `干扰项${i + 1}乙`, `干扰项${i + 1}丙`]),
        ),
      },
    ]
  }),
)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

/** Default signed-in fetch router: /auth/me 200, story → STORY_T3, result → 201. */
function signedInFetch(story: unknown = STORY_T3) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ user: USER }))
    if (url.endsWith('/reading-nook/story')) return Promise.resolve(jsonResponse({ story }))
    if (url.endsWith('/reading-nook/result')) {
      return Promise.resolve(jsonResponse({ recorded: 3, sessionId: 'gr-1', xpAwarded: 15, totalXp: 75 }, 201))
    }
    return Promise.reject(new Error(`unexpected request: ${url}`))
  })
}

beforeEach(() => {
  configState.functionsUrl = 'https://fn.example'
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('sessionStorage', memoryStorage())
  fetchSpy = signedInFetch()
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderGame(embedded = true, onExit?: () => void): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<ReadingNook embedded={embedded} onExit={onExit} />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  return container
}

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

const button = (root: ParentNode, label: string): HTMLButtonElement =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!

const progressOf = (container: HTMLElement) =>
  container.querySelector('.rn-progress')?.textContent ?? ''

function storyRequests() {
  return fetchSpy.mock.calls.filter(([input]) => String(input).endsWith('/reading-nook/story'))
}

function resultRequests() {
  return fetchSpy.mock.calls.filter(
    ([input, init]) => String(input).endsWith('/reading-nook/result') && (init as RequestInit)?.method === 'POST',
  )
}

async function startReading(container: HTMLElement) {
  await click(button(container, 'Start reading'))
  expect(storyRequests().length).toBeGreaterThan(0)
}

/** Answers the full round: every question correct except the indices in `miss`.
 *  Test stories always carry the correct answer at option index 0. */
async function answerFullRound(container: HTMLElement, questionCount: number, miss: number[] = []) {
  for (let i = 0; i < questionCount; i++) {
    const options = Array.from(container.querySelectorAll('.rn-option')) as HTMLElement[]
    await click(miss.includes(i) ? options[1] : options[0])
    await click(button(container, i + 1 >= questionCount ? 'See results' : 'Next question'))
  }
}

describe('CYJ-127 Reading Nook screen (fetched content)', () => {
  it('boots signed-in, shows the intro, and Start reading renders the fetched passage above question 1', async () => {
    const container = await renderGame()
    expect(button(container, 'Start reading')).toBeDefined()

    await startReading(container)

    // The fetched passage renders FIRST (AC #4), directly above the question.
    const passage = container.querySelector('.rn-passage')!
    expect(passage).not.toBeNull()
    expect(passage.querySelector('.rn-passage-title')?.textContent).toBe('小明的学校')
    expect(passage.querySelector('.rn-passage-text')?.textContent).toContain('小明早上去学校')
    expect(
      passage.compareDocumentPosition(container.querySelector('.rn-question')!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(progressOf(container)).toContain('Question 1 of 3')
    expect(container.querySelector('.rn-prompt')?.textContent).toBe('第1个问题')
  })

  it.each([1, 2, 3, 4, 5, 6] as const)(
    'a tier %i story renders question 1 of its tier question count',
    async (tier) => {
      const count = QUESTION_COUNT_BY_TIER[tier]
      fetchSpy = signedInFetch(STORIES_BY_TIER[tier])
      vi.stubGlobal('fetch', fetchSpy)
      const container = await renderGame()

      await startReading(container)

      expect(progressOf(container)).toContain(`Question 1 of ${count}`)
      expect(container.querySelectorAll('.rn-option')).toHaveLength(4)
    },
  )

  it('a full round issues exactly one POST /result with the q1..qN map and matching score; results show the review + saved state', async () => {
    const container = await renderGame()
    await startReading(container)

    await answerFullRound(container, 3, [1])

    // Exactly one save with the exact payload contract.
    expect(resultRequests()).toHaveLength(1)
    const [url, init] = resultRequests()[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/reading-nook/result')
    expect(new Headers(init.headers).get('x-cyj-session')).toBeNull() // no stored token; cookie only
    expect(JSON.parse(init.body as string)).toEqual({
      story_id: STORY_ID,
      timestamp: expect.any(String),
      result: { q1: 'y', q2: 'n', q3: 'y' },
      score: '2/3',
    })

    expect(container.querySelector('.rn-score')?.textContent?.trim()).toBe('2 / 3')
    const items = container.querySelectorAll('.rn-review-item')
    expect(items).toHaveLength(3)
    expect(items[0].textContent).toContain('✓')
    expect(items[1].textContent).toContain('✗')
    expect(items[1].textContent).toContain('语文课')
    expect(container.querySelector('.rn-save-status')?.textContent).toContain('Results saved')
    expect(container.querySelector('.rn-save-status')?.textContent).toContain('+15 XP')
  })

  it('save failure shows the error with Retry save, and retrying re-submits the same payload', async () => {
    let resultCalls = 0
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ user: USER }))
      if (url.endsWith('/reading-nook/story')) return Promise.resolve(jsonResponse({ story: STORY_T3 }))
      if (url.endsWith('/reading-nook/result')) {
        resultCalls += 1
        return Promise.resolve(
          resultCalls === 1
            ? jsonResponse({ error: 'result recording failed' }, 500)
            : jsonResponse({ recorded: 3, sessionId: 'gr-2', xpAwarded: 0 }, 201),
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const container = await renderGame()
    await startReading(container)
    await answerFullRound(container, 3)

    expect(container.querySelector('.rn-save-error [role="alert"]')?.textContent).toContain(
      'could not save the round result',
    )
    await click(button(container, 'Retry save'))

    expect(resultRequests()).toHaveLength(2)
    expect(container.querySelector('.rn-save-status')?.textContent).toContain('Results saved')
  })

  it('a story fetch failure shows a visible error, and Retry loads a fresh story', async () => {
    let storyCalls = 0
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ user: USER }))
      if (url.endsWith('/reading-nook/story')) {
        storyCalls += 1
        return Promise.resolve(
          storyCalls === 1
            ? jsonResponse({ error: 'story pool lookup failed' }, 500)
            : jsonResponse({ story: STORY_T3 }),
        )
      }
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const container = await renderGame()
    await click(button(container, 'Start reading'))

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'could not load the next story: story pool lookup failed',
    )

    // Retry re-runs the boot; the recovered session lands on the intro, and
    // the next Start reading draws the fresh story.
    await click(button(container, 'Retry'))
    expect(button(container, 'Start reading')).toBeDefined()
    await startReading(container)
    expect(progressOf(container)).toContain('Question 1 of 3')
  })

  it('an expired session on the story fetch says to sign in again and never starts a round', async () => {
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ user: USER }))
      if (url.endsWith('/reading-nook/story')) return Promise.resolve(jsonResponse({ error: 'no session' }, 401))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const container = await renderGame()
    await click(button(container, 'Start reading'))

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('sign in again')
    expect(container.querySelector('.rn-passage')).toBeNull()
    expect(storyRequests()).toHaveLength(1)
  })

  it('session lookup failure is a visible error with Retry, never a silent fallback', async () => {
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const container = await renderGame()
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach the game server")
    expect(container.querySelector('.rn-passage')).toBeNull()
    expect(storyRequests()).toHaveLength(0)
  })

  it('guest session renders the sign-in panel and makes zero story/result requests', async () => {
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ error: 'no session' }, 401))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const container = await renderGame()
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.textContent).toContain('Sign in to read stories and earn XP')
    expect(button(container, 'Sign in with Google')).toBeDefined()
    expect(container.querySelector('.rn-passage')).toBeNull()
    expect(storyRequests()).toHaveLength(0)
    expect(resultRequests()).toHaveLength(0)
  })

  it('an incorrect answer alerts and immediately reveals the correct answer, story still above', async () => {
    const container = await renderGame()
    await startReading(container)

    const options = Array.from(container.querySelectorAll('.rn-option')) as HTMLElement[]
    await click(options[1]) // wrong on purpose (correct is index 0)

    const feedback = container.querySelector('.rn-feedback')!
    expect(feedback.getAttribute('role')).toBe('alert')
    expect(feedback.textContent).toContain('the answer is')
    expect(feedback.textContent).toContain('小明')
    expect(container.querySelector('.rn-passage')).not.toBeNull()
    expect(progressOf(container)).toContain('Question 1 of 3')
  })

  it('Play Again fetches a fresh story and resets to question 1 (CYJ-131 labels)', async () => {
    const container = await renderGame(true, vi.fn())
    await startReading(container)
    await answerFullRound(container, 3)

    // CYJ-131: the completion view shows exactly two actions and no End Game.
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'End Game',
      ),
    ).toBe(false)
    expect(
      Array.from(container.querySelectorAll('.rn-actions button, .rn-actions a')).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Play Again', 'Return to Game Plaza'])

    await click(button(container, 'Play Again'))
    expect(storyRequests().length).toBe(2)
    expect(progressOf(container)).toContain('Question 1 of 3')
    expect(container.querySelector('.rn-review')).toBeNull()
  })

  it('Return to Game Plaza calls onExit when embedded', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    await startReading(container)
    await answerFullRound(container, 3)

    await click(button(container, 'Return to Game Plaza'))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('End Game confirmation exits via onExit from the guest phase (locked modal can never trap)', async () => {
    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return Promise.resolve(jsonResponse({ error: 'no session' }, 401))
      return Promise.reject(new Error(`unexpected request: ${url}`))
    })
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    await click(button(container, 'End Game'))
    const dialogs = container.querySelectorAll('[role="dialog"]')
    expect(dialogs).toHaveLength(1)
    await click(button(dialogs[0], 'End game'))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('non-embedded renders a <main> landmark with a plaza link', async () => {
    const container = await renderGame(false)
    expect(container.querySelector('main.rn')).not.toBeNull()
    expect(container.querySelector('a[href="/"]')?.textContent).toContain('Plaza')
  })
})
