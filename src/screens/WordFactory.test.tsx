/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WordFactory from './WordFactory'
import { WORD_FACTORY_DECK } from '../lib/wordFactory'
import { memoryStorage } from '../auth/memoryStorage'

const here = dirname(fileURLToPath(import.meta.url))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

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

const targetOf = (container: HTMLElement) => {
  const meaning = container.querySelector('.wf-meaning strong')?.textContent?.trim()
  const entry = WORD_FACTORY_DECK.find((item) => item.meaning === meaning)
  if (!entry) throw new Error(`Unknown Word Factory meaning: ${meaning}`)
  return entry
}

async function submitAnswer(container: HTMLElement, correct: boolean) {
  const target = targetOf(container)
  const remainder = Array.from(target.word)[1]
  const char = correct
    ? remainder
    : target.candidates.find((c) => c !== remainder)!
  await click(candidateButton(container, char))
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
  it('renders English meaning, character length, pre-filled first slot, and CJK-only candidate bank (AC #2)', async () => {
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
    const container = await renderGame()
    await playFullRun(container, 7)

    expect(container.querySelector('.wf-slots')).toBeNull()
    expect(container.querySelector('.wf-score')?.textContent).toMatch(/7\s*\/\s*10/)
    expect(container.querySelector('.wf-results')?.textContent).toMatch(/7 of 10 correct/)
    expect(controlButton(container, 'Play Again')).toBeDefined()
    expect(container.querySelector('.wf-results a[href="/"]')?.textContent).toMatch(
      /Return to Game Plaza/,
    )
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

  it('makes zero backend calls and zero storage writes for guest and signed-in runs that complete, replay, or exit early (AC #8)', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network not allowed')))
    const storage = memoryStorage()
    const setItemSpy = vi.spyOn(storage, 'setItem')
    const sessionStorageSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', { ...memoryStorage(), setItem: sessionStorageSpy })

    const guest = await renderGame()
    await playFullRun(guest, 6)
    await click(controlButton(guest, 'Play Again')!)
    await playFullRun(guest, 8)

    const signedIn = await renderGame(true, vi.fn())
    await submitAnswer(signedIn, true)
    await click(controlButton(signedIn, 'End Game')!)
    await click(controlButton(signedIn.querySelector<HTMLElement>('[role="dialog"]')!, 'End game')!)

    expect(fetchSpy).not.toHaveBeenCalled()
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

describe('Word Factory auto-advance (CYJ-98)', () => {
  async function advanceMs(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('auto-advances a correct non-final answer to the next pre-filled question after 2s', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      const first = targetOf(container)
      await submitAnswer(container, true)
      expect(container.querySelector('[role="status"]')?.textContent).toMatch(/correct/i)

      await advanceMs(1999)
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

  it('does not auto-advance after an incorrect answer', async () => {
    vi.useFakeTimers()
    try {
      const container = await renderGame()
      const first = targetOf(container)
      await submitAnswer(container, false)
      expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/not quite/i)

      await advanceMs(5000)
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

  it('manual advance before 2s wins and cancels the pending timer, and same-tick double clicks advance once', async () => {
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

      await advanceMs(3000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 2 of 10/)
      expect(targetOf(container).word).toBe(second.word)
    } finally {
      vi.useRealTimers()
    }
  })

  it('End Game and unmount cancel pending auto-advance', async () => {
    vi.useFakeTimers()
    try {
      const onExit = vi.fn()
      const container = await renderGame(true, onExit)
      await submitAnswer(container, true)
      await click(controlButton(container, 'End Game')!)
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()

      await advanceMs(5000)
      expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(onExit).not.toHaveBeenCalled()

      // Keep playing re-arms the 2s timer on the same correct answer.
      const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
      await click(controlButton(dialog, 'Keep playing')!)
      await advanceMs(1999)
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
      await advanceMs(5000)
      expect(container.querySelector('.wf-results')).toBeNull()
      expect(onExit).toHaveBeenCalledTimes(1)

      // Unmounting before 2s clears the pending timer and fires no update.
      const solo = await renderGame()
      await submitAnswer(solo, true)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      const soloRoot = roots.pop()!
      await act(async () => soloRoot.unmount())
      expect(vi.getTimerCount()).toBe(0)
      await advanceMs(5000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('correct answer on question 10 auto-advances to the existing results screen after 2s without an 11th question', async () => {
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

      await advanceMs(2000)
      expect(container.querySelector('.wf-results')).not.toBeNull()
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      expect(container.querySelector('.wf-slots')).toBeNull()

      await advanceMs(3000)
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)

      // Manual See results before 2s also stays on results.
      await click(controlButton(container, 'Play Again')!)
      for (let q = 1; q <= 9; q++) {
        await submitAnswer(container, true)
        await click(submitOrThrow(container, 'Next question'))
      }
      await submitAnswer(container, true)
      await advanceMs(500)
      await click(submitOrThrow(container, 'See results'))
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      await advanceMs(3000)
      expect(container.querySelector('.wf-score')?.textContent).toMatch(/10\s*\/\s*10/)
      expect(container.querySelector('.wf-slots')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

function submitOrThrow(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = controlButton(container, label)
  if (!btn) throw new Error(`Missing button ${label}`)
  return btn
}
