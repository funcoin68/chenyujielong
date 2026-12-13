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
} from '../lib/dictationPro'
import { memoryStorage } from '../auth/memoryStorage'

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

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network request')))
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.useRealTimers()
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

function targetOf(container: HTMLElement) {
  const chars = bankButtons(container).map((b) => b.textContent?.trim() ?? '')
  const entry = DICTATION_DECK.find((q) => {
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
