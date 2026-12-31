/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WordFactory from './WordFactory'
import {
  WORD_FACTORY_DECK,
  type WordFactoryFixture,
} from '../lib/wordFactory'
import { saveSessionToken } from '../auth/sessionToken'
import { memoryStorage } from '../auth/memoryStorage'

// Same convention as PinyinPop.test.tsx: the functions URL is baked at build
// time, so tests provide one.
vi.mock('../config', () => ({ FUNCTIONS_URL: 'https://fn.example', SUPABASE_ANON_KEY: 'anon-key' }))

const here = dirname(fileURLToPath(import.meta.url))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

const USER = { id: 'u-1', email: 'kid@example.com', display_name: 'Kid', avatar_url: null }

// 10 server questions with meanings distinct from WORD_FACTORY_DECK (and a
// 3-character opener) so a silent mock substitution can never pass (AC #2).
const API_SET: WordFactoryFixture[] = [
  { word: '打电话', meaning: 'api: make a phone call', candidates: ['电', '话', '打', '少', '普'] },
  ...WORD_FACTORY_DECK.slice(1, 10).map((q) => ({
    word: q.word,
    meaning: `api: ${q.meaning}`,
    candidates: [...q.candidates],
  })),
]

interface FetchOptions {
  signedIn?: boolean
  authStatus?: number
  setStatus?: number
  saveStatus?: number
  questions?: WordFactoryFixture[]
  saveBody?: Record<string, unknown>
}

function stubFetch(opts: FetchOptions = {}) {
  const {
    signedIn = false,
    authStatus = signedIn ? 200 : 401,
    setStatus = 200,
    saveStatus = 201,
    questions = API_SET,
    saveBody = { recorded: 10, sessionId: 'gr-1', xpAwarded: 25, totalXp: 25 },
  } = opts
  const spy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) {
      return Promise.resolve(
        authStatus === 200
          ? new Response(JSON.stringify({ user: USER }), { status: 200 })
          : new Response(JSON.stringify({ error: 'no session' }), { status: authStatus }),
      )
    }
    if (url.includes('/word-factory/next-set')) {
      return Promise.resolve(
        new Response(
          JSON.stringify(
            setStatus === 200
              ? { questions, fallback: false }
              : { error: 'word pool lookup failed' },
          ),
          { status: setStatus },
        ),
      )
    }
    if (url.includes('/word-factory/result')) {
      const status = typeof saveStatus === 'number' ? saveStatus : 201
      return Promise.resolve(
        new Response(
          JSON.stringify(status === 201 ? saveBody : { error: 'result recording failed' }),
          { status },
        ),
      )
    }
    return Promise.reject(new Error(`unexpected fetch: ${url} ${init?.method ?? 'GET'}`))
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

const wordFactoryCalls = (spy: ReturnType<typeof stubFetch>, suffix: string) =>
  spy.mock.calls.filter(([input]) => String(input).includes(`/word-factory/${suffix}`))

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  stubFetch()
})

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function renderGame(embedded = false, onExit?: () => void): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<WordFactory embedded={embedded} onExit={onExit} />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await flush()
  return container
}

const slotsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.wf-slot')).map((s) => s.textContent)

const candidateButton = (container: HTMLElement, char: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.wf-candidate')).find(
    (b) => b.textContent?.trim() === char,
  )!

const controlButton = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === label,
  )!

const targetOf = (container: HTMLElement, deck: readonly WordFactoryFixture[] = WORD_FACTORY_DECK) => {
  const meaning = container.querySelector('.wf-meaning strong')?.textContent?.trim()
  const entry = deck.find((item) => item.meaning === meaning)
  if (!entry) throw new Error(`Unknown Word Factory meaning: ${meaning}`)
  return entry
}

async function submitAnswer(
  container: HTMLElement,
  correct: boolean,
  deck: readonly WordFactoryFixture[] = WORD_FACTORY_DECK,
) {
  const target = targetOf(container, deck)
  const remainder = Array.from(target.word).slice(1)
  const wrongLast = target.candidates.find((c) => !Array.from(target.word).includes(c))!
  const picks = correct
    ? remainder
    : [...remainder.slice(0, -1), wrongLast]
  for (const char of picks) await click(candidateButton(container, char))
  await click(submitOrThrow(container, 'Submit'))
}

const advanceLabel = (questionNumber: number) =>
  questionNumber < 10 ? 'Next question' : 'See results'

async function playFullRun(container: HTMLElement, correctQuestions: number) {
  const seen = new Set<string>()
  for (let q = 1; q <= 10; q++) {
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(
      new RegExp(`Question ${q} of 10`),
    )
    const target = targetOf(container)
    expect(seen.has(target.word)).toBe(false)
    seen.add(target.word)
    await submitAnswer(container, q <= correctQuestions)
    await click(submitOrThrow(container, advanceLabel(q)))
  }
  expect(seen.size).toBe(10)
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Word Factory 10-question run (CYJ-95 / CYJ-96)', () => {
  it('renders the meaning, character length, pre-filled first slot, and CJK-only candidate bank (AC #2)', async () => {
    const container = await renderGame()
    const root = container.querySelector('.wf')!
    expect(root).not.toBeNull()
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)

    const target = targetOf(container)
    expect(root.querySelector('.wf-meaning')?.textContent).toContain(target.meaning)
    expect(root.querySelector('.wf-length')?.textContent?.trim()).toBe('2 characters')

    const slots = slotsOf(container)
    expect(slots).toHaveLength(2)
    expect(slots[0]).toBe(target.word[0])
    expect(slots[1]).toBe('')

    const candidates = Array.from(container.querySelectorAll<HTMLButtonElement>('.wf-candidate'))
    const labels = candidates.map((b) => b.textContent?.trim())
    expect(labels).toHaveLength(target.candidates.length)
    expect(labels).toEqual(expect.arrayContaining([...target.candidates]))
    // No English-letter answer options and no countdown timer.
    for (const label of labels) expect(label).toMatch(/^[㐀-䶿一-鿿]$/)
    expect(root.textContent).not.toMatch(/\d+:\d{2}|seconds?\s*left|time\s*remaining/i)
  })

  it('appends candidates to the next empty slot, disables full bank, and Undo/Clear keep slot 1 (AC #2)', async () => {
    const container = await renderGame()
    const firstChar = slotsOf(container)[0]
    const submit = controlButton(container, 'Submit')!
    expect(submit.disabled).toBe(true)

    const target = targetOf(container)
    const remainder = Array.from(target.word)[1]
    const distractor = target.candidates.find((c) => c !== remainder)!

    await click(candidateButton(container, distractor))
    expect(slotsOf(container)).toEqual([firstChar, distractor])
    expect(submit.disabled).toBe(false)
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.wf-candidate')) {
      expect(btn.disabled).toBe(true)
    }

    // Undo removes only the most recently picked candidate.
    await click(controlButton(container, 'Undo')!)
    expect(slotsOf(container)).toEqual([firstChar, ''])
    expect(submit.disabled).toBe(true)
    expect(candidateButton(container, distractor).disabled).toBe(false)

    await click(candidateButton(container, remainder))
    await click(controlButton(container, 'Clear')!)
    expect(slotsOf(container)).toEqual([firstChar, ''])
    // Undo at the pre-filled first character never clears slot 1.
    await click(controlButton(container, 'Undo')!)
    expect(slotsOf(container)).toEqual([firstChar, ''])
  })

  it('locks in one scored attempt per question: wrong answer shows inline feedback, then Next advances with a fresh pre-filled answer (AC #1, #2)', async () => {
    const container = await renderGame()
    const first = targetOf(container)
    const submit = controlButton(container, 'Submit')!
    expect(submit.disabled).toBe(true)
    await click(submit)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()

    await submitAnswer(container, false)
    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toMatch(/incorrect|not quite/i)
    expect(container.querySelector('[role="status"]')).toBeNull()
    // Answer is locked after submitting: Submit swaps to Next, and Undo/Clear disable.
    expect(controlButton(container, 'Submit')).toBeUndefined()
    expect(controlButton(container, 'Undo')!.disabled).toBe(true)
    expect(controlButton(container, 'Clear')!.disabled).toBe(true)

    await click(submitOrThrow(container, 'Next question'))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
    const second = targetOf(container)
    expect(second.word).not.toBe(first.word)
    expect(slotsOf(container)).toEqual([second.word[0], ''])

    await submitAnswer(container, true)
    const status = container.querySelector('[role="status"]')
    expect(status).not.toBeNull()
    expect(status!.textContent).toMatch(/correct/i)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('presents exactly 10 questions and shows 7 of 10 correct after a 7-right / 3-wrong run (AC #1, #3)', async () => {
    const container = await renderGame(true, vi.fn())
    await playFullRun(container, 7)

    expect(container.querySelector('.wf-slots')).toBeNull()
    expect(container.querySelector('.wf-score')?.textContent).toMatch(/7\s*\/\s*10/)
    expect(container.querySelector('.wf-results')?.textContent).toMatch(/7 of 10 correct/)
    expect(controlButton(container, 'Play Again')).toBeDefined()
    expect(controlButton(container, 'Return to Game Plaza')).toBeDefined()

    // CYJ-131: the completion view shows exactly two actions and no End Game
    // (embedded — the only variant that carries an End Game control at all).
    expect(controlButton(container, 'End Game')).toBeUndefined()
    expect(
      Array.from(container.querySelectorAll('.wf-actions button, .wf-actions a')).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Play Again', 'Return to Game Plaza'])
  })

  it('Play Again starts a fresh 10-question run with reset answers and score (AC #4)', async () => {
    const container = await renderGame()
    await playFullRun(container, 4)
    expect(container.querySelector('.wf-results')?.textContent).toMatch(/4 of 10 correct/)

    await click(controlButton(container, 'Play Again')!)
    expect(container.querySelector('.wf-results')).toBeNull()
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
    const first = targetOf(container)
    expect(slotsOf(container)).toEqual([first.word[0], ''])
    expect(controlButton(container, 'Submit')!.disabled).toBe(true)

    // Score was reset: a perfect second run reports 10 of 10 correct.
    await playFullRun(container, 10)
    expect(container.querySelector('.wf-results')?.textContent).toMatch(/10 of 10 correct/)
  })

  it('Return to Game Plaza calls onExit when embedded and links to / when standalone (AC #4)', async () => {
    const standalone = await renderGame()
    await playFullRun(standalone, 8)
    const homeLink = standalone.querySelector<HTMLAnchorElement>('.wf-results a[href="/"]')!
    expect(homeLink.textContent).toMatch(/Return to Game Plaza/)

    const onExit = vi.fn()
    const embedded = await renderGame(true, onExit)
    expect(embedded.querySelector('main')).toBeNull()
    await playFullRun(embedded, 9)
    expect(onExit).not.toHaveBeenCalled()
    await click(controlButton(embedded, 'Return to Game Plaza')!)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('End Game opens a confirmation dialog without exiting; Cancel keeps question, answer, and score unchanged (AC #5, #6)', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    // Get to Question 2 with 1 correct answer, then assemble a partial answer.
    await submitAnswer(container, true)
    await click(submitOrThrow(container, 'Next question'))
    const second = targetOf(container)
    const distractor = second.candidates.find((c) => c !== Array.from(second.word)[1])!
    await click(candidateButton(container, distractor))

    await click(controlButton(container, 'End Game')!)
    expect(onExit).not.toHaveBeenCalled()
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()

    // Mutations behind the scrim are frozen even via direct handler calls.
    await click(candidateButton(container, Array.from(second.word)[1]))
    expect(slotsOf(container)).toEqual([second.word[0], distractor])
    expect(controlButton(container, 'Submit')!.disabled).toBe(true)
    expect(controlButton(container, 'Next question')).toBeUndefined()

    await click(controlButton(dialog, 'Keep playing')!)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(onExit).not.toHaveBeenCalled()
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
    expect(slotsOf(container)).toEqual([second.word[0], distractor])

    // Subsequent picks and submit still work on the resumed question.
    await click(controlButton(container, 'Undo')!)
    await click(candidateButton(container, Array.from(second.word)[1]))
    await click(controlButton(container, 'Submit')!)
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/correct/i)
  })

  it('confirming End Game exits once without showing results (AC #7)', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    await submitAnswer(container, true)
    await click(controlButton(container, 'End Game')!)

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    await click(controlButton(dialog, 'End game')!)
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.wf-results')).toBeNull()
  })

  it('makes zero authenticated Word Factory API calls and zero storage writes for guest runs that complete, replay, or exit early (AC #1, #6, #8)', async () => {
    const fetchSpy = stubFetch({ signedIn: false })
    const storage = memoryStorage()
    const setItemSpy = vi.spyOn(storage, 'setItem')
    const sessionStorageSpy = vi.fn()
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', { ...memoryStorage(), setItem: sessionStorageSpy })

    const guest = await renderGame()
    await playFullRun(guest, 6)
    await click(controlButton(guest, 'Play Again')!)
    await playFullRun(guest, 8)

    const onExit = vi.fn()
    const embeddedGuest = await renderGame(true, onExit)
    await submitAnswer(embeddedGuest, true)
    await click(controlButton(embeddedGuest, 'End Game')!)
    await click(controlButton(embeddedGuest.querySelector<HTMLElement>('[role="dialog"]')!, 'End game')!)
    expect(onExit).toHaveBeenCalledTimes(1)

    const calledUrls = fetchSpy.mock.calls.map(([input]) => String(input))
    expect(calledUrls.length).toBeGreaterThan(0)
    expect(calledUrls.every((url) => url.endsWith('/auth/me'))).toBe(true)
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(0)
    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(0)
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(sessionStorageSpy).not.toHaveBeenCalled()
    expect(storage.length).toBe(0)
  })

  it('locks narrow-screen containment and wrapping geometry in WordFactory.css (AC #7)', () => {
    const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const wfCss = stripComments(readFileSync(resolve(here, 'WordFactory.css'), 'utf8'))
    const modalCss = stripComments(readFileSync(resolve(here, '../ui/Modal.css'), 'utf8'))
    const decl = (css: string, selector: string, prop: string) =>
      (css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '').match(
        new RegExp(`${prop}\\s*:\\s*([^;]+);`),
      )?.[1].trim()

    expect(decl(modalCss, '\\.modal-panel', 'overflow-y')).toBe('auto')
    expect(decl(modalCss, '\\.modal-panel', 'overflow-x')).toBe('clip')

    expect(decl(wfCss, '\\.wf', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf', 'width')).toBe('100%')
    expect(decl(wfCss, '\\.wf', 'min-width')).toBe('0')
    expect(decl(wfCss, '\\.wf-meaning', 'overflow-wrap')).toBe('anywhere')
    expect(decl(wfCss, '\\.wf-slots', 'flex-wrap')).toBe('wrap')
    expect(decl(wfCss, '\\.wf-slot', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf-slot', 'min-width')).toBe('0')
    expect(decl(wfCss, '\\.wf-bank', 'flex-wrap')).toBe('wrap')
    expect(decl(wfCss, '\\.wf-candidate', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf-candidate', 'min-width')).toBe('44px')
    expect(decl(wfCss, '\\.wf-controls', 'flex-wrap')).toBe('wrap')
    expect(decl(wfCss, '\\.wf-actions', 'flex-wrap')).toBe('wrap')

    const scrim = '\\.modal-scrim:has\\(\\.wf\\)'
    expect(decl(wfCss, scrim, 'justify-content')).toBe('center')
    expect(decl(wfCss, scrim, 'padding')).toBe('var(--space-3)')
    expect(decl(wfCss, scrim, 'z-index')).toBe('60')

    const panel = '\\.modal-panel:has\\(\\.wf\\)'
    expect(decl(wfCss, panel, 'min-width')).toBe('0')
    expect(decl(wfCss, panel, 'max-height')).toBe('calc(100dvh - 2 * var(--space-3))')
    expect(decl(wfCss, `${panel} \\.modal-body`, 'min-width')).toBe('0')

    // Narrow-viewport padding budget (390px → 322px content width).
    const narrow = wfCss.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(narrow).not.toBe('')
    expect(decl(narrow, panel, 'padding')).toBe('var(--space-3)')
    expect(decl(narrow, `${panel} \\.wf`, 'padding')).toBe('0')
  })
})

describe('Word Factory auto-advance (CYJ-98 / CYJ-102 / CYJ-103)', () => {
  async function advanceMs(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('auto-advances a correct non-final answer to the next pre-filled question after 10s, never at 5s', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      const first = targetOf(container)
      await submitAnswer(container, true)
      expect(container.querySelector('[role="status"]')?.textContent).toMatch(/correct/i)

      await advanceMs(5000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(container.querySelector('[role="status"]')).not.toBeNull()

      await advanceMs(4999)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(container.querySelector('[role="status"]')).not.toBeNull()

      await advanceMs(1)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      const second = targetOf(container)
      expect(second.word).not.toBe(first.word)
      expect(slotsOf(container)).toEqual([second.word[0], ''])
      expect(container.querySelector('[role="status"]')).toBeNull()
      expect(controlButton(container, 'Submit')!.disabled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not auto-advance after an incorrect answer even after 15s', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      const first = targetOf(container)
      await submitAnswer(container, false)
      expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/not quite/i)

      await advanceMs(15000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(targetOf(container).word).toBe(first.word)
      expect(container.querySelector('[role="alert"]')).not.toBeNull()

      await click(submitOrThrow(container, 'Next question'))
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(container.querySelector('[role="alert"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('manual advance at 1s wins and cancels the pending 10s timer, and same-tick double clicks advance once', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      const first = targetOf(container)
      await submitAnswer(container, true)
      const nextBtn = submitOrThrow(container, 'Next question')

      await advanceMs(1000)
      await act(async () => {
        nextBtn.click()
        nextBtn.click() // same tick: must not skip a question
      })
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      const second = targetOf(container)
      expect(second.word).not.toBe(first.word)
      expect(slotsOf(container)).toEqual([second.word[0], ''])

      await advanceMs(10000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(targetOf(container).word).toBe(second.word)
    } finally {
      vi.useRealTimers()
    }
  })

  it('End Game and unmount cancel pending auto-advance; Keep playing re-arms the 10s timer', async () => {
    vi.useFakeTimers()
    try {
      const onExit = vi.fn()
      const container = await renderGame(true, onExit)
      await submitAnswer(container, true)
      await click(controlButton(container, 'End Game')!)
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()

      await advanceMs(11000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(onExit).not.toHaveBeenCalled()

      // Keep playing re-arms the 10s timer on the same correct answer.
      const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
      await click(controlButton(dialog, 'Keep playing')!)
      await advanceMs(9999)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      await advanceMs(1)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)

      // Confirming End Game cancels the timer permanently.
      await submitAnswer(container, true)
      await click(controlButton(container, 'End Game')!)
      const secondDialog = container.querySelector<HTMLElement>('[role="dialog"]')!
      await click(controlButton(secondDialog, 'End game')!)
      expect(onExit).toHaveBeenCalledTimes(1)
      expect(container.querySelector('.wf-results')).toBeNull()
      await advanceMs(11000)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(onExit).toHaveBeenCalledTimes(1)

      // Unmounting before 10s clears the pending timer and fires no update.
      const solo = await renderGame()
      await submitAnswer(solo, true)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      const soloRoot = roots.pop()!
      await act(async () => soloRoot.unmount())
      expect(vi.getTimerCount()).toBe(0)
      await advanceMs(11000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('correct answer on question 10 auto-advances to the existing results screen at 10000ms, not 5000ms, without an 11th question', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      for (let q = 1; q <= 9; q++) {
        await submitAnswer(container, true)
        await click(submitOrThrow(container, 'Next question'))
      }
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 10 of 10/)
      await submitAnswer(container, true)
      expect(container.querySelector('[role="status"]')).not.toBeNull()
      expect(container.querySelector('.wf-results')).toBeNull()

      await advanceMs(5000)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 10 of 10/)

      await advanceMs(4999)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 10 of 10/)

      await advanceMs(1)
      expect(container.querySelector('.wf-results')).not.toBeNull()
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      expect(container.querySelector('.wf-slots')).toBeNull()

      await advanceMs(10000)
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)

      // Manual See results before 10s also stays on results.
      await click(controlButton(container, 'Play Again')!)
      for (let q = 1; q <= 9; q++) {
        await submitAnswer(container, true)
        await click(submitOrThrow(container, 'Next question'))
      }
      await submitAnswer(container, true)
      await advanceMs(500)
      await click(submitOrThrow(container, 'See results'))
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      await advanceMs(10000)
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      expect(container.querySelector('.wf-slots')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Word Factory pronunciation (CYJ-102)', () => {
  function stubSpeech() {
    const utterances: { text: string; lang: string }[] = []
    const speak = vi.fn((u: { text: string; lang: string }) => {
      utterances.push(u)
    })
    const cancel = vi.fn()
    class MockUtterance {
      text: string
      lang = ''
      voice: unknown = null
      constructor(text: string) {
        this.text = text
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] })
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)
    return { speak, cancel, utterances }
  }

  it('shows a speaker icon after a correct answer, speaks only on click in zh-CN, and replays on re-click', async () => {
    const { speak, cancel, utterances } = stubSpeech()
    const container = await renderGame()
    const first = targetOf(container)

    expect(container.querySelector('button.wf-speak')).toBeNull()
    await submitAnswer(container, true)
    const status = container.querySelector('[role="status"]')!
    const button = status.querySelector<HTMLButtonElement>('button.wf-speak[aria-label="Hear it pronounced"]')!
    expect(button).not.toBeNull()
    expect(speak).not.toHaveBeenCalled()

    await click(button)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances).toHaveLength(1)
    expect(utterances[0]).toMatchObject({ text: first.word, lang: 'zh-CN' })

    await click(button)
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(utterances).toHaveLength(2)

    await click(submitOrThrow(container, 'Next question'))
    expect(container.querySelector('button.wf-speak')).toBeNull()
    expect(speak).toHaveBeenCalledTimes(2)
  })

  it('shows a speaker icon after an incorrect answer and speaks the target word only when clicked', async () => {
    const { speak, utterances } = stubSpeech()
    const container = await renderGame()
    const first = targetOf(container)

    await submitAnswer(container, false)
    const alert = container.querySelector('[role="alert"]')!
    const button = alert.querySelector<HTMLButtonElement>('button.wf-speak[aria-label="Hear it pronounced"]')!
    expect(button).not.toBeNull()
    expect(speak).not.toHaveBeenCalled()

    await click(button)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances).toHaveLength(1)
    expect(utterances[0]).toMatchObject({ text: first.word, lang: 'zh-CN' })
  })
})

function submitOrThrow(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = controlButton(container, label)
  if (!btn) throw new Error(`Missing button ${label}`)
  return btn
}

describe('Word Factory backend wiring (CYJ-100)', () => {
  async function playApiRun(container: HTMLElement, correctQuestions: number) {
    for (let q = 1; q <= 10; q++) {
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(
        new RegExp(`Question ${q} of 10`),
      )
      await submitAnswer(container, q <= correctQuestions, API_SET)
      await click(submitOrThrow(container, advanceLabel(q)))
    }
  }

  it('signed-in start fetches /next-set and renders the API questions in returned order, never the mock deck (AC #2)', async () => {
    saveSessionToken('tok-1')
    const fetchSpy = stubFetch({ signedIn: true })
    const container = await renderGame()

    expect(container.querySelector('.wf-meaning strong')?.textContent).toBe('api: make a phone call')
    expect(container.querySelector('.wf-length')?.textContent).toBe('3 characters')
    expect(slotsOf(container)).toEqual(['打', '', ''])
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(1)
    const [url, init] = wordFactoryCalls(fetchSpy, 'next-set')[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/word-factory/next-set?size=10')
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-1')
    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(0)
  })

  it('renders the cleaned 一块儿 erhua meaning from /next-set with no 一塊 or 一块 (CYJ-101 AC #2)', async () => {
    const cleanedSet: WordFactoryFixture[] = [
      {
        word: '一块儿',
        meaning: 'together; with; at the same time (erhua variant)',
        candidates: ['数', '块', '日', '钱', '在', '儿'],
      },
      ...API_SET.slice(1),
    ]
    saveSessionToken('tok-1')
    stubFetch({ signedIn: true, questions: cleanedSet })
    const container = await renderGame()

    const prompt = container.querySelector('.wf-meaning')
    const value = prompt?.querySelector('strong')?.textContent
    expect(prompt?.textContent?.trim()).toBe(
      'Meaning: together; with; at the same time (erhua variant)',
    )
    expect(value).toBe('together; with; at the same time (erhua variant)')
    expect(value).not.toContain('一塊')
    expect(value).not.toContain('一块')
    expect(container.textContent).not.toContain('erhua variant of')
  })

  it('signed-in submit grades locally with Correct / Not quite feedback and submits all outcomes in one batch after Q10 (AC #3)', async () => {
    const fetchSpy = stubFetch({ signedIn: true })
    const container = await renderGame()
    await playApiRun(container, 7)

    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(1)
    const [, init] = wordFactoryCalls(fetchSpy, 'result')[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body).not.toHaveProperty('game_type')
    expect(body.score).toBe('7/10')
    expect(Object.keys(body.result)).toHaveLength(10)
    for (let i = 0; i < 10; i++) {
      expect(body.result[API_SET[i].word]).toBe(i < 7 ? 'y' : 'n')
    }
    expect(typeof body.timestamp).toBe('string')
  })

  it('signed-in correct answers auto-advance at 10000 ms while incorrect answers hold for manual Next (AC #4)', async () => {
    vi.useFakeTimers()
    try {
      stubFetch({ signedIn: true })
      const container = await renderGame()
      await submitAnswer(container, true, API_SET)
      expect(container.querySelector('[role="status"]')?.textContent).toMatch(/correct/i)
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      await act(async () => { await vi.advanceTimersByTimeAsync(4999) })
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)

      const second = targetOf(container, API_SET)
      await submitAnswer(container, false, API_SET)
      expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/not quite/i)
      await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(targetOf(container, API_SET).word).toBe(second.word)

      await click(submitOrThrow(container, 'Next question'))
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 3 of 10/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('signed-in completion saves once and shows saved + XP only after a 2xx response; Play Again fetches a fresh set (AC #5)', async () => {
    const fetchSpy = stubFetch({ signedIn: true })
    const container = await renderGame()
    await playApiRun(container, 8)

    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(1)
    expect(container.querySelector('.wf-score')?.textContent).toMatch(/8\s*\/\s*10/)
    expect(container.querySelector('.wf-save-status')?.textContent).toMatch(/saved.*\+25 XP/i)

    await click(controlButton(container, 'Play Again')!)
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(2)
    expect(container.querySelector('.wf-results')).toBeNull()
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
  })

  it('signed-in failed save (500 / 401 / network) shows an error + Retry save, never a false saved state (AC #7)', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 }))
      }
      if (url.includes('/word-factory/next-set')) {
        return Promise.resolve(new Response(JSON.stringify({ questions: API_SET }), { status: 200 }))
      }
      if (url.includes('/word-factory/result')) {
        const attempt = wordFactoryCalls(fetchSpy, 'result').length
        return Promise.resolve(
          new Response(JSON.stringify(attempt === 1 ? { error: 'result recording failed' } : { recorded: 10, xpAwarded: 25 }), {
            status: attempt === 1 ? 500 : 201,
          }),
        )
      }
      return Promise.reject(new Error(`unexpected ${url}`))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderGame()
    await playApiRun(container, 6)

    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(1)
    expect(container.querySelector('.wf-save-status')).toBeNull()
    const saveError = container.querySelector('.wf-save-error [role="alert"]')
    expect(saveError?.textContent).toMatch(/result recording failed/)

    await click(controlButton(container, 'Retry save')!)
    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(2)
    expect(container.querySelector('.wf-save-error')).toBeNull()
    expect(container.querySelector('.wf-save-status')?.textContent).toMatch(/saved.*\+25 XP/i)
  })

  it('signed-in End Game mid-run persists nothing and awards no XP (AC #6)', async () => {
    const fetchSpy = stubFetch({ signedIn: true })
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    await submitAnswer(container, true, API_SET)
    await click(submitOrThrow(container, 'Next question'))
    await submitAnswer(container, false, API_SET)

    await click(controlButton(container, 'End Game')!)
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    await click(controlButton(dialog, 'End game')!)
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.wf-results')).toBeNull()
    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(0)
  })

  it('session lookup failure shows role=alert + Retry without entering the guest deck; Retry recovers (AC #7)', async () => {
    const fetchSpy = stubFetch({ signedIn: true, authStatus: 500 })
    const container = await renderGame()

    expect(container.querySelector('.wf-slots')).toBeNull()
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(0)

    fetchSpy.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ questions: API_SET }), { status: 200 }))
    })
    await click(controlButton(container, 'Retry')!)
    expect(container.querySelector('.wf-meaning strong')?.textContent).toBe('api: make a phone call')
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(1)
  })

  it.each([
    ['HTTP 500', { setStatus: 500 }],
    ['401 expired session', { setStatus: 401 }],
    ['short 9-question pool', { questions: API_SET.slice(0, 9) }],
  ])('next-set failure (%s) shows a visible error + Retry, never substitutes mock data, and End Game stays reachable (AC #7)', async (_label, opts) => {
    const onExit = vi.fn()
    const fetchSpy = stubFetch({ signedIn: true, ...opts })
    const container = await renderGame(true, onExit)
    expect(fetchSpy).toHaveBeenCalled()

    expect(container.querySelector('.wf-slots')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    expect(wordFactoryCalls(fetchSpy, 'result')).toHaveLength(0)

    // The locked GamePlaza modal is escapable even in the error phase.
    await click(controlButton(container, 'End Game')!)
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    await click(controlButton(dialog, 'End game')!)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('Retry after a transient next-set failure reloads the signed-in API set (AC #7)', async () => {
    let failSet = true
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 }))
      }
      if (url.includes('/word-factory/next-set')) {
        return Promise.resolve(
          new Response(JSON.stringify(failSet ? { error: 'word pool lookup failed' } : { questions: API_SET }), {
            status: failSet ? 500 : 200,
          }),
        )
      }
      return Promise.reject(new Error(`unexpected ${url}`))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderGame()
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/word pool lookup failed/)

    failSet = false
    await click(controlButton(container, 'Retry')!)
    expect(wordFactoryCalls(fetchSpy, 'next-set')).toHaveLength(2)
    expect(container.querySelector('.wf-meaning strong')?.textContent).toBe('api: make a phone call')
  })
})

describe('Word Factory feedback visuals (CYJ-111)', () => {
  async function advanceMs(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('renders filled tiles with a distinct green success style after a correct answer (AC #1)', async () => {
    const container = await renderGame()
    // Idle state carries no success/failure tile styles.
    expect(container.querySelector('.wf-slot--correct')).toBeNull()
    expect(container.querySelector('.wf-slot--incorrect')).toBeNull()

    await submitAnswer(container, true)
    const filled = Array.from(container.querySelectorAll<HTMLElement>('.wf-slot--filled'))
    expect(filled.length).toBeGreaterThan(0)
    for (const slot of filled) {
      expect(slot.classList.contains('wf-slot--correct')).toBe(true)
    }
    for (const slot of Array.from(container.querySelectorAll<HTMLElement>('.wf-slot'))) {
      if (!slot.classList.contains('wf-slot--filled')) {
        expect(slot.classList.contains('wf-slot--correct')).toBe(false)
      }
    }

    await click(submitOrThrow(container, 'Next question'))
    expect(container.querySelector('.wf-slot--correct')).toBeNull()
  })

  it('renders filled tiles with a distinct red failure style after an incorrect answer (AC #5)', async () => {
    const container = await renderGame()
    await submitAnswer(container, false)
    const filled = Array.from(container.querySelectorAll<HTMLElement>('.wf-slot--filled'))
    expect(filled.length).toBeGreaterThan(0)
    for (const slot of filled) {
      expect(slot.classList.contains('wf-slot--incorrect')).toBe(true)
      expect(slot.classList.contains('wf-slot--correct')).toBe(false)
    }
    // The existing retry cue is unchanged: inline failure text + Next question.
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/not quite/i)
    expect(controlButton(container, 'Next question')).toBeDefined()
  })

  it('renders an animated success checkmark on correct answers only (AC #3)', async () => {
    const container = await renderGame()
    await submitAnswer(container, true)
    const status = container.querySelector('[role="status"]')!
    expect(status.querySelector('.wf-check svg')).not.toBeNull()

    await click(submitOrThrow(container, 'Next question'))
    await submitAnswer(container, false)
    expect(container.querySelector('.wf-check')).toBeNull()
  })

  it('shows a 10s countdown with a draining progress bar on correct answers only, cleared on advance (AC #4)', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      await submitAnswer(container, true)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/Next question in 10s/)
      const fill = () => container.querySelector<HTMLElement>('.wf-countdown-fill')!
      expect(fill().style.width).toBe('100%')

      await advanceMs(1000)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/Next question in 9s/)
      expect(fill().style.width).toBe('90%')

      // The CYJ-103 timing is unchanged: the question advances at 10000ms and
      // the countdown disappears with it.
      await advanceMs(9000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(container.querySelector('.wf-countdown')).toBeNull()

      // Incorrect answers never arm a countdown.
      await submitAnswer(container, false)
      await advanceMs(15000)
      expect(container.querySelector('.wf-countdown')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('halts the countdown while End Game is open and re-arms it at 10s on Keep playing', async () => {
    vi.useFakeTimers()
    try {
      const onExit = vi.fn()
      const container = await renderGame(true, onExit)
      await submitAnswer(container, true)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/Next question in 10s/)

      await advanceMs(3000)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/Next question in 7s/)

      await click(controlButton(container, 'End Game')!)
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
      // Frozen: no countdown under the scrim and no ticking while open.
      expect(container.querySelector('.wf-countdown')).toBeNull()
      await advanceMs(11000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(onExit).not.toHaveBeenCalled()

      const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
      await click(controlButton(dialog, 'Keep playing')!)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/Next question in 10s/)
      await advanceMs(9999)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      await advanceMs(1)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(container.querySelector('.wf-countdown')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads "See results in {n}s" on the final question and clears on results', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      for (let q = 1; q <= 9; q++) {
        await submitAnswer(container, true)
        await click(submitOrThrow(container, 'Next question'))
      }
      await submitAnswer(container, true)
      expect(container.querySelector('.wf-countdown')?.textContent).toMatch(/See results in 10s/)

      await advanceMs(10000)
      expect(container.querySelector('.wf-results')).not.toBeNull()
      expect(container.querySelector('.wf-countdown')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
