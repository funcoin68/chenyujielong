// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ReadingNook from './ReadingNook'
import {
  READING_NOOK_QUESTIONS_PER_SET,
  READING_NOOK_SETS,
  type ReadingSet,
} from '../lib/readingNook'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

let fetchSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  // AC #8 proof: Reading Nook must never touch the network — any request
  // rejects loudly and the assertions below check the spy stayed idle.
  fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network request')))
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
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

/** The set whose passage is currently rendered — the session's fixed set. */
function shownSet(container: HTMLElement): ReadingSet {
  const passage = container.querySelector('.rn-passage-text')?.textContent ?? ''
  const set = READING_NOOK_SETS.find((s) => s.passage === passage)
  expect(set, 'the rendered passage should be one of the three local sets').toBeDefined()
  return set!
}

function currentQuestionIndex(container: HTMLElement): number {
  const match = progressOf(container).match(/Question (\d+)/)
  expect(match).not.toBeNull()
  return Number(match![1]) - 1
}

async function answerCurrent(container: HTMLElement, correct: boolean) {
  const set = shownSet(container)
  const question = set.questions[currentQuestionIndex(container)]
  const optionText = correct
    ? question.options[question.correctIndex]
    : question.options.find((_, i) => i !== question.correctIndex)!
  await click(button(container, optionText))
}

async function answerAllThree(container: HTMLElement, pattern: boolean[]) {
  for (let i = 0; i < READING_NOOK_QUESTIONS_PER_SET; i++) {
    await answerCurrent(container, pattern[i] ?? true)
    if (i < READING_NOOK_QUESTIONS_PER_SET - 1) {
      await click(button(container, 'Next question'))
    } else {
      await click(button(container, 'See results'))
    }
  }
}

describe('CYJ-109 Reading Nook screen', () => {
  it('intro shows the start view; Start reading shows the passage above question 1 of 3', async () => {
    const container = await renderGame()
    expect(button(container, 'Start reading')).toBeDefined()

    await click(button(container, 'Start reading'))

    // The passage renders FIRST (AC #4) and belongs to a local set (AC #2).
    const passage = container.querySelector('.rn-passage')!
    expect(passage).not.toBeNull()
    expect(passage.compareDocumentPosition(container.querySelector('.rn-question')!) &
      Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(progressOf(container)).toContain('Question 1 of 3')
    expect(container.querySelectorAll('.rn-question')).toHaveLength(1)
  })

  it('the picked set stays fixed for the entire session', async () => {
    const container = await renderGame()
    await click(button(container, 'Start reading'))
    const setId = shownSet(container).id

    for (let i = 0; i < READING_NOOK_QUESTIONS_PER_SET; i++) {
      expect(shownSet(container).id).toBe(setId)
      await answerCurrent(container, i % 2 === 0)
      if (i < READING_NOOK_QUESTIONS_PER_SET - 1) {
        await click(button(container, 'Next question'))
      } else {
        await click(button(container, 'See results'))
      }
    }
    // Even the results review lists the same set's questions.
    const set = READING_NOOK_SETS.find((s) => s.id === setId)!
    const reviewText = container.querySelector('.rn-review')?.textContent ?? ''
    for (const question of set.questions) {
      expect(reviewText).toContain(question.prompt)
    }
  })

  it('a correct answer shows role=status feedback with the passage still rendered, then advances 2/3 and 3/3', async () => {
    const container = await renderGame()
    await click(button(container, 'Start reading'))

    await answerCurrent(container, true)
    expect(container.querySelector('.rn-feedback')?.getAttribute('role')).toBe('status')
    expect(container.querySelector('.rn-feedback')?.textContent).toContain('Correct')
    // AC #4: the passage is still there, directly above the feedback state.
    expect(container.querySelector('.rn-passage')).not.toBeNull()
    expect(container.querySelectorAll('.rn-question')).toHaveLength(1)

    await click(button(container, 'Next question'))
    expect(progressOf(container)).toContain('Question 2 of 3')
    expect(container.querySelector('.rn-feedback')).toBeNull()

    await answerCurrent(container, true)
    await click(button(container, 'Next question'))
    expect(progressOf(container)).toContain('Question 3 of 3')
  })

  it('an incorrect answer alerts and immediately reveals the correct answer, passage still above', async () => {
    const container = await renderGame()
    await click(button(container, 'Start reading'))

    const set = shownSet(container)
    await answerCurrent(container, false)

    const feedback = container.querySelector('.rn-feedback')!
    expect(feedback.getAttribute('role')).toBe('alert')
    const expected = set.questions[0].options[set.questions[0].correctIndex]
    expect(feedback.textContent).toContain(`the answer is ${expected}`)
    // The passage never left the screen (AC #4).
    expect(container.querySelector('.rn-passage')).not.toBeNull()
    expect(progressOf(container)).toContain('Question 1 of 3')
  })

  it('completing all three questions shows x / 3 with an answer review; Read again resets to a fresh question 1', async () => {
    const container = await renderGame()
    await click(button(container, 'Start reading'))
    const sessionSet = shownSet(container)

    await answerAllThree(container, [true, false, true])

    expect(container.querySelector('.rn-score')?.textContent?.trim()).toBe(
      `2 / ${READING_NOOK_QUESTIONS_PER_SET}`,
    )
    const items = container.querySelectorAll('.rn-review-item')
    expect(items).toHaveLength(READING_NOOK_QUESTIONS_PER_SET)
    expect(items[0].textContent).toContain('✓')
    expect(items[1].textContent).toContain('✗')
    // Misses show the correct answer in the review (AC #6).
    const missed = sessionSet.questions[1]
    expect(items[1].textContent).toContain(missed.options[missed.correctIndex])

    await click(button(container, 'Read again'))
    expect(progressOf(container)).toContain('Question 1 of 3')
    expect(container.querySelector('.rn-feedback')).toBeNull()
    expect(container.querySelector('.rn-review')).toBeNull()
    expect(container.querySelector('.rn-passage')).not.toBeNull()
    // A fresh random set is picked — it may or may not differ from the first
    // draw, but the session state is fully reset and playable.
    expect(shownSet(container)).toBeDefined()
  })

  it('Back to Game Plaza calls onExit when embedded', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    await click(button(container, 'Start reading'))
    await answerAllThree(container, [true, true, true])

    await click(button(container, 'Back to Game Plaza'))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('End Game confirmation exits via onExit from the intro phase (locked modal can never trap)', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)

    await click(button(container, 'End Game'))
    const dialogs = container.querySelectorAll('[role="dialog"]')
    expect(dialogs).toHaveLength(1)
    await click(button(dialogs[0], 'End game'))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('never touches the network across a full session (AC #8)', async () => {
    const container = await renderGame()
    await click(button(container, 'Start reading'))
    await answerAllThree(container, [false, true, false])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('non-embedded renders a <main> landmark with a plaza link', async () => {
    const container = await renderGame(false)
    expect(container.querySelector('main.rn')).not.toBeNull()
    expect(container.querySelector('a[href="/"]')?.textContent).toContain('Plaza')
  })
})
