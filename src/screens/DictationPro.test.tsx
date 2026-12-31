// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import DictationPro from './DictationPro'
import {
  DICTATION_ADVANCE_MS,
  DICTATION_DECK,
  DICTATION_QUESTIONS_PER_RUN,
  type DictationQuestion,
} from '../lib/dictationPro'
import { memoryStorage } from '../auth/memoryStorage'
import { saveSessionToken } from '../auth/sessionToken'
import { PROGRESS_CHANGED_EVENT } from '../quest/questClient'

// FUNCTIONS_URL is baked at build time; '' keeps guest tests offline while
// signed-in tests point at a stubbed Edge Functions origin.
const configState = vi.hoisted(() => ({ functionsUrl: '' }))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
  SUPABASE_ANON_KEY: 'anon-key',
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

interface UtteranceLike {
  text: string
  lang: string
  voice: unknown
}

function installSpeechMock() {
  const speak = vi.fn()
  const cancel = vi.fn()
  const utterances: UtteranceLike[] = []
  class MockUtterance {
    text: string
    lang = ''
    voice: unknown = null
    constructor(text: string) {
      this.text = text
      utterances.push(this)
    }
  }
  vi.stubGlobal('speechSynthesis', {
    speak,
    cancel,
    getVoices: () => [],
  })
  vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)
  return { speak, cancel, utterances }
}

let fetchSpy: ReturnType<typeof vi.fn>

// buildDictationRun shuffles question order and banks with the default
// Math.random; seed it so every run is layout-identical (the deck's palindrome
// '谢谢' otherwise lands at Question 1 ~1/10 of the time and breaks the
// reversed-order assertion in the bank-tile test).
function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

beforeEach(() => {
  configState.functionsUrl = ''
  vi.spyOn(Math, 'random').mockImplementation(mulberry32(116))
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('sessionStorage', memoryStorage())
  fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network request')))
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function advanceMs(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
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
          <Route path="/" element={<DictationPro embedded={embedded} onExit={onExit} />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  return container
}

const button = (root: ParentNode, label: string): HTMLButtonElement =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!

const progressOf = (container: HTMLElement) => container.querySelector('.dp-progress')?.textContent ?? ''

const slotsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.dp-slot')).map((s) => s.textContent ?? '')

// Asserts the prompt, answer slots, and feedback never expose the target word.
// (Whole-container textContent can coincidentally join adjacent shuffled bank tiles.)
function expectTargetHidden(container: HTMLElement, word: string) {
  expect(container.querySelector('.dp-prompt')?.textContent ?? '').not.toContain(word)
  expect(slotsOf(container).join('')).not.toBe(word)
  expect(container.querySelector('.dp-feedback')?.textContent ?? '').not.toContain(word)
}

const bankButtons = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.dp-candidate'))

function targetOf(container: HTMLElement, deck: readonly DictationQuestion[] = DICTATION_DECK) {
  const chars = bankButtons(container).map((b) => b.textContent?.trim() ?? '')
  const entry = deck.find((q) => {
    const bank = [...q.characters]
    return Array.from(q.word).every((c) => {
      const idx = bank.indexOf(c)
      if (idx === -1) return false
      bank.splice(idx, 1)
      return true
    }) && chars.length === q.characters.length && chars.every((c) => {
      const needed = chars.filter((x) => x === c).length
      return q.characters.filter((x) => x === c).length === needed
    })
  })
  if (!entry) throw new Error(`Could not identify target from bank: ${chars.join('')}`)
  return entry
}

async function pickWord(container: HTMLElement, word: string) {
  for (const char of Array.from(word)) {
    const tile = bankButtons(container).find(
      (b) => !b.disabled && b.textContent?.trim() === char,
    )!
    await click(tile)
  }
}

async function submit(container: HTMLElement) {
  await click(button(container, 'Submit'))
}

describe('CYJ-104 Dictation Pro mock listening game', () => {
  it('renders Question 1 of 10 with hidden target, empty slots, and click-only pronunciation', async () => {
    const { speak, utterances } = installSpeechMock()
    const container = await renderGame()
    const target = targetOf(container)

    expect(progressOf(container)).toContain('Question 1 of 10')
    expectTargetHidden(container, target.word)
    expect(slotsOf(container)).toEqual(Array.from(target.word).map(() => ''))
    expect(container.querySelector('.dp-length')?.textContent).toBe(
      `${Array.from(target.word).length} characters`,
    )
    expect(speak).not.toHaveBeenCalled()

    const speaker = container.querySelector<HTMLButtonElement>(
      'button.dp-speak[aria-label="Hear the word pronounced"]',
    )!
    expect(speaker).not.toBeNull()
    await click(speaker)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances[0]).toMatchObject({ text: target.word, lang: 'zh-CN' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('appends bank tiles to the answer area in selection order, supports Undo/Clear, and caps at word length', async () => {
    installSpeechMock()
    const container = await renderGame()
    const target = targetOf(container)
    const chars = Array.from(target.word)

    // Click bank tiles in reverse target order.
    for (const char of [...chars].reverse()) {
      await click(bankButtons(container).find((b) => b.textContent?.trim() === char)!)
    }
    expect(slotsOf(container)).toEqual([...chars].reverse())
    expectTargetHidden(container, target.word)
    // Once full, bank tiles are disabled so extra clicks cannot append.
    for (const tile of bankButtons(container)) expect(tile.disabled).toBe(true)

    await click(button(container, 'Undo'))
    expect(slotsOf(container)).toEqual([...chars].reverse().slice(0, -1).concat(''))
    await click(button(container, 'Clear'))
    expect(slotsOf(container)).toEqual(chars.map(() => ''))

    await pickWord(container, target.word)
    expect(slotsOf(container)).toEqual(chars)
    expect(container.querySelector('.dp-prompt')?.textContent).not.toContain(target.word)
  })

  it('1st and 2nd wrong submissions show retry alert without revealing the target and allow a correct retry', async () => {
    installSpeechMock()
    const container = await renderGame()
    const target = targetOf(container)
    const chars = Array.from(target.word)
    const distractor = target.characters.find((c) => !chars.includes(c))!

    for (let attempt = 1; attempt <= 2; attempt++) {
      await pickWord(container, [...chars.slice(0, -1), distractor].join(''))
      await submit(container)
      const alert = container.querySelector('[role="alert"]')
      expect(alert?.textContent).toContain(`Not quite — try again. Attempt ${attempt} of 3.`)
      expectTargetHidden(container, target.word)
      expect(progressOf(container)).toContain('Question 1 of 10')
      expect(slotsOf(container)).toEqual(chars.map(() => ''))
      expect(button(container, 'Submit').disabled).toBe(true)
    }

    await pickWord(container, target.word)
    await submit(container)
    expect(container.querySelector('[role="status"]')?.textContent).toContain(`Correct! ${target.word}`)
  })

  it('3rd wrong submission reveals the target and holds for manual Next with no auto-advance', async () => {
    installSpeechMock()
    vi.useFakeTimers()
    const container = await renderGame()
    const target = targetOf(container)
    const chars = Array.from(target.word)
    const distractor = target.characters.find((c) => !chars.includes(c))!

    for (let attempt = 1; attempt <= 3; attempt++) {
      await pickWord(container, [...chars.slice(0, -1), distractor].join(''))
      await submit(container)
    }
    expect(container.textContent).toContain(`The answer is ${target.word}`)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      `The answer is ${target.word}`,
    )
    expect(button(container, 'Next question')).toBeDefined()

    await advanceMs(15000)
    expect(progressOf(container)).toContain('Question 1 of 10')
    await click(button(container, 'Next question'))
    expect(progressOf(container)).toContain('Question 2 of 10')
  })

  it('correct submission on Q1 auto-advances at 10,000 ms; End Game pauses and Keep playing resumes the timer', async () => {
    const { speak } = installSpeechMock()
    vi.useFakeTimers()
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    const first = targetOf(container)
    await pickWord(container, first.word)
    await submit(container)

    expect(container.querySelector('[role="status"]')?.textContent).toContain(`Correct! ${first.word}`)
    await advanceMs(5000)
    await click(button(container, 'End Game'))
    await advanceMs(10000)
    expect(progressOf(container)).toContain('Question 1 of 10')
    expect(onExit).not.toHaveBeenCalled()

    await click(button(container, 'Keep playing'))
    await advanceMs(DICTATION_ADVANCE_MS - 1)
    expect(progressOf(container)).toContain('Question 1 of 10')
    await advanceMs(1)
    expect(progressOf(container)).toContain('Question 2 of 10')
    expect(targetOf(container).word).not.toBe(first.word)
    expect(speak).not.toHaveBeenCalled()
  })

  it('manual Next after a correct answer cancels the pending timer so it cannot skip a question', async () => {
    installSpeechMock()
    vi.useFakeTimers()
    const container = await renderGame()
    const first = targetOf(container)
    await pickWord(container, first.word)
    await submit(container)

    await advanceMs(1000)
    const next = button(container, 'Next question')
    await act(async () => {
      next.click()
      next.click()
    })
    expect(progressOf(container)).toContain('Question 2 of 10')
    const second = targetOf(container)
    await advanceMs(15000)
    expect(progressOf(container)).toContain('Question 2 of 10')
    expect(targetOf(container).word).toBe(second.word)
  })

  it('finishing Q10 by 3rd miss (manual See results) or correct answer shows completion with zero network writes and Play Again resets', async () => {
    installSpeechMock()
    vi.useFakeTimers()
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)

    // Q1–Q9: correct answers (advance manually to keep the test fast).
    for (let q = 1; q <= 9; q++) {
      expect(progressOf(container)).toContain(`Question ${q} of ${DICTATION_QUESTIONS_PER_RUN}`)
      const target = targetOf(container)
      await pickWord(container, target.word)
      await submit(container)
      await click(button(container, 'Next question'))
    }

    // Q10: 3 wrong submissions → reveal → manual See results.
    const last = targetOf(container)
    const chars = Array.from(last.word)
    const distractor = last.characters.find((c) => !chars.includes(c))!
    for (let attempt = 1; attempt <= 3; attempt++) {
      await pickWord(container, [...chars.slice(0, -1), distractor].join(''))
      await submit(container)
    }
    await click(button(container, 'See results'))

    expect(container.querySelector('.dp-score')?.textContent).toBe('9 / 10')
    expect(container.querySelector('.dp-results-line')?.textContent).toBe('9 of 10 correct')
    expect(container.textContent).not.toContain('Question 11')
    expect(fetchSpy).not.toHaveBeenCalled()

    // CYJ-131: the completion view shows exactly two actions and no End Game.
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'End Game',
      ),
    ).toBe(false)
    expect(
      Array.from(container.querySelectorAll('.dp-actions button')).map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Play Again', 'Return to Game Plaza'])

    await click(button(container, 'Play Again'))
    expect(progressOf(container)).toContain('Question 1 of 10')
    expect(slotsOf(container)).toEqual(Array.from(targetOf(container).word).map(() => ''))
    expect(fetchSpy).not.toHaveBeenCalled()

    await click(button(container, 'End Game'))
    await click(button(container, 'End game'))
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('finishing Q10 with a correct answer via 10s auto-advance also completes locally', async () => {
    installSpeechMock()
    vi.useFakeTimers()
    const container = await renderGame()
    for (let q = 1; q <= 10; q++) {
      const target = targetOf(container)
      await pickWord(container, target.word)
      await submit(container)
      await advanceMs(DICTATION_ADVANCE_MS)
    }
    expect(container.querySelector('.dp-score')?.textContent).toBe('10 / 10')
    expect(container.querySelector('.dp-results-line')?.textContent).toBe('10 of 10 correct')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// 10 server questions distinct from DICTATION_DECK so fixture substitution fails.
const API_SET: DictationQuestion[] = [
  '苹果', '香蕉', '电脑', '电视', '电话', '汽车', '火车', '飞机', '医生', '医院',
].map((word) => ({ word, characters: [...Array.from(word), '的', '是'] }))

const USER = { id: 'u-1', email: 'kid@example.com', display_name: 'Kid', avatar_url: null }

interface SignedInOptions {
  setStatus?: number
  saveStatus?: number
  questions?: DictationQuestion[]
  saveBody?: Record<string, unknown>
}

function stubSignedInFetch(opts: SignedInOptions = {}) {
  const spy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) {
      return Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 }))
    }
    if (url.endsWith('/dictation-pro/next-set')) {
      const status = opts.setStatus ?? 200
      return Promise.resolve(
        new Response(
          JSON.stringify(status === 200 ? { questions: opts.questions ?? API_SET } : { error: 'fewer than 10 eligible words' }),
          { status },
        ),
      )
    }
    if (url.endsWith('/dictation-pro/result')) {
      const status = opts.saveStatus ?? 201
      return Promise.resolve(
        new Response(
          JSON.stringify(
            status === 201
              ? (opts.saveBody ?? { recorded: 10, sessionId: 'gr-1', xpAwarded: 15, totalXp: 15 })
              : { error: 'result recording failed' },
          ),
          { status },
        ),
      )
    }
    return Promise.reject(new Error(`unexpected fetch: ${url} ${init?.method ?? 'GET'}`))
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

const callsTo = (spy: ReturnType<typeof stubSignedInFetch>, suffix: string) =>
  spy.mock.calls.filter(([input]) => String(input).endsWith(suffix))

async function completeRun(container: HTMLElement, deck: DictationQuestion[]) {
  for (let q = 1; q <= 9; q++) {
    const target = targetOf(container, deck)
    await pickWord(container, target.word)
    await submit(container)
    await click(button(container, 'Next question'))
  }
  const last = targetOf(container, deck)
  const wrong = [...Array.from(last.word).slice(0, -1), '的'].join('')
  for (let attempt = 1; attempt <= 3; attempt++) {
    await pickWord(container, wrong)
    await submit(container)
  }
  await click(button(container, 'See results'))
}

describe('CYJ-105 Dictation Pro backend wiring (signed-in)', () => {
  beforeEach(() => {
    configState.functionsUrl = 'https://fn.example'
    saveSessionToken('tok-dp')
  })

  it('launches from the API bank; misses 1–2 hide the target and miss 3 reveals with manual Next', async () => {
    installSpeechMock()
    const spy = stubSignedInFetch()
    const container = await renderGame()
    expect(callsTo(spy, '/dictation-pro/next-set')).toHaveLength(1)

    const first = targetOf(container, API_SET)
    const wrong = [...Array.from(first.word).slice(0, -1), '的'].join('')
    for (let attempt = 1; attempt <= 2; attempt++) {
      await pickWord(container, wrong)
      await submit(container)
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(`Attempt ${attempt} of 3.`)
      expectTargetHidden(container, first.word)
      expect(progressOf(container)).toContain('Question 1 of 10')
    }
    await pickWord(container, wrong)
    await submit(container)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(`The answer is ${first.word}`)
    expect(progressOf(container)).toContain('Question 1 of 10')
    await click(button(container, 'Next question'))
    expect(progressOf(container)).toContain('Question 2 of 10')
    expect(callsTo(spy, '/dictation-pro/result')).toHaveLength(0)
  })

  it('shows a visible error + Retry on launch failure (no fixture fallback), and End Game never traps the learner', async () => {
    installSpeechMock()
    const opts: SignedInOptions = { setStatus: 500 }
    const spy = stubSignedInFetch(opts)
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('fewer than 10 eligible words')
    expect(container.querySelectorAll('.dp-candidate')).toHaveLength(0)
    expect(container.textContent).not.toContain('Question 1 of 10')

    opts.setStatus = 200
    await click(button(container, 'Retry'))
    expect(progressOf(container)).toContain('Question 1 of 10')
    expect(targetOf(container, API_SET)).toBeDefined()

    await click(button(container, 'End Game'))
    await click(button(container, 'End game'))
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(callsTo(spy, '/dictation-pro/result')).toHaveLength(0)
  })

  it('End Game mid-run writes nothing, and completing 10 questions saves once with visible Retry save on failure', async () => {
    installSpeechMock()
    const opts: SignedInOptions = { saveStatus: 500 }
    const spy = stubSignedInFetch(opts)
    const onExit = vi.fn()
    let container = await renderGame(true, onExit)

    // End Game on Q1 discards the run with zero writes.
    const first = targetOf(container, API_SET)
    await pickWord(container, first.word)
    await submit(container)
    await click(button(container, 'End Game'))
    await click(button(container, 'End game'))
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(callsTo(spy, '/dictation-pro/result')).toHaveLength(0)

    // Fresh mount completes all 10 questions (Q10 by 3rd miss → 9/10).
    container = await renderGame(true, onExit)
    await completeRun(container, API_SET)
    const setCallsBeforeAgain = callsTo(spy, '/dictation-pro/next-set').length
    expect(container.querySelector('.dp-score')?.textContent).toBe('9 / 10')
    expect(callsTo(spy, '/dictation-pro/result')).toHaveLength(1)
    const savedBody = JSON.parse(String((spy.mock.calls.find(([u]) => String(u).endsWith('/result'))![1] as RequestInit).body))
    expect(savedBody.result).toHaveProperty([API_SET[9].word], 'n')
    expect(savedBody.score).toBe('9/10')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('result recording failed')
    expect(container.textContent).not.toContain('Results saved')

    opts.saveStatus = 201
    await click(button(container, 'Retry save'))
    expect(container.querySelector('.dp-save-status')?.textContent).toContain('Results saved · +15 XP')
    expect(sessionStorage.getItem('cyj.dictationPro.pendingSave')).toBeNull()

    await click(button(container, 'Play Again'))
    expect(callsTo(spy, '/dictation-pro/next-set')).toHaveLength(setCallsBeforeAgain + 1)
    expect(progressOf(container)).toContain('Question 1 of 10')
  })

  it('reloading a completed run restores the results view, retries the pending save with 0 XP, and never re-awards XP', async () => {
    installSpeechMock()
    const onProgress = vi.fn()
    window.addEventListener(PROGRESS_CHANGED_EVENT, onProgress)

    const opts: SignedInOptions = { saveStatus: 500 }
    stubSignedInFetch(opts)
    const container = await renderGame()
    await completeRun(container, API_SET)
    expect(onProgress).not.toHaveBeenCalled()

    await act(async () => {
      for (const root of roots.splice(0)) root.unmount()
    })
    opts.saveStatus = 201
    opts.saveBody = { recorded: 10, sessionId: 'gr-2', xpAwarded: 0, totalXp: 15 }
    const reloadSpy = stubSignedInFetch(opts)
    const reloaded = await renderGame()

    expect(callsTo(reloadSpy, '/dictation-pro/next-set')).toHaveLength(0)
    expect(callsTo(reloadSpy, '/dictation-pro/result')).toHaveLength(1)
    expect(reloaded.querySelector('.dp-score')?.textContent).toBe('9 / 10')
    expect(reloaded.querySelector('.dp-save-status')?.textContent?.trim()).toBe('Results saved · +0 XP')
    expect(onProgress).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('cyj.dictationPro.pendingSave')).toBeNull()
  })
})
