// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CharQuest, type QuizDirection } from './CharQuest'
import { memoryStorage } from '../../auth/memoryStorage'
import type { Question } from '../../lib/charQuest'

// Same convention as PinyinPop.test.tsx: the functions URL is baked at
// build time, so tests provide one.
vi.mock('../../config', () => ({
  FUNCTIONS_URL: 'https://fn.example',
  SUPABASE_ANON_KEY: 'anon-key',
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// CYJ-112: a fixed two-question round in which BOTH questions list 'mù' as an
// option. .cq-option buttons are keyed by option text (CharQuest.tsx), so the
// shared 'mù' button is the SAME DOM node across an advance — focus carried
// onto it survives into the next question looking pre-selected, which is the
// exact state the ticket reports. CYJ-113: the option grid now remounts per
// question (key={index} on .cq-options), so the shared-text option of the new
// question is a DIFFERENT node; the tests below assert both invariants.
const SHARED_OPTION = 'mù'
const FIXED_ROUND: Question[] = [
  {
    card: { char: '目', pinyin: 'mù', word: '目光' },
    options: ['mù', 'dà', 'shān', 'tián'],
    answer: 'mù',
  },
  {
    card: { char: '木', pinyin: 'mù', word: '树木' },
    options: ['mù', 'huā', 'yǔ', 'niú'],
    answer: 'mù',
  },
]

// CYJ-113: the same shared-option shape for the pinyin-to-char (Pinyin Quest)
// direction — one component, both games, so the reset invariants must hold
// here too. '明' repeats across both questions.
const REVERSE_SHARED_OPTION = '明'
const FIXED_REVERSE_ROUND: Question[] = [
  {
    card: { char: '明', pinyin: 'míng', word: '明天' },
    options: ['明', '朋', '月', '日'],
    answer: '明',
  },
  {
    card: { char: '朋', pinyin: 'péng', word: '朋友' },
    options: ['朋', '明', '月', '日'],
    answer: '朋',
  },
]

vi.mock('../../lib/charQuest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/charQuest')>()
  return {
    ...actual,
    // Guests draw the local deck — the mock keeps every other export (POINTS,
    // QUESTIONS_PER_ROUND, buildReverseRound, …) real.
    buildRound: () => FIXED_ROUND,
    buildReverseRound: () => FIXED_REVERSE_ROUND,
  }
})

const roots: Root[] = []
const containers: HTMLElement[] = []

/** Render into a container attached to <body> — focus only works on
    connected nodes, and these tests assert on document.activeElement. */
async function renderQuest(direction?: QuizDirection): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(<CharQuest signedIn={false} direction={direction} />)
  })
  return container
}

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

/** Advance the correct-pick timer (ADVANCE_MS) to the next question. */
async function advanceQuestion() {
  await act(async () => {
    vi.advanceTimersByTime(950)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

const optionsOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('.cq-option'))

function currentQuestionOf(c: HTMLElement, round: Question[] = FIXED_ROUND) {
  const prompt = c.querySelector('.cq-char')!.textContent!.trim()
  // Forward direction renders the character as the prompt; pinyin-to-char
  // renders the pinyin. Match either so the helpers serve both games.
  return round.find((q) => q.card.char === prompt || q.card.pinyin === prompt)!
}

/** The option button carrying the current question's correct answer. */
function correctOptionOf(c: HTMLElement, round?: Question[]) {
  const q = currentQuestionOf(c, round)
  return optionsOf(c).find((o) => o.textContent!.trim() === q.answer)!
}

/** An option button that is NOT the current question's answer. */
function wrongOptionOf(c: HTMLElement, round?: Question[]) {
  const q = currentQuestionOf(c, round)
  return optionsOf(c).find((o) => o.textContent!.trim() !== q.answer)!
}

/** The shared-key option: the same DOM node on both questions. */
function sharedOptionOf(c: HTMLElement, option = SHARED_OPTION) {
  return optionsOf(c).find((o) => o.textContent!.trim() === option)!
}

const startButtonOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Start the Quest',
  )!

const nextButtonOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Next',
  )!

const playAgainButtonOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Play again',
  )!

/** The AC assertion, in one place: no answer option holds focus. */
function expectNoOptionFocused(c: HTMLElement) {
  expect(document.activeElement).toBe(document.body)
  for (const option of optionsOf(c)) {
    expect(option).not.toBe(document.activeElement)
  }
}

/** CYJ-113 AC: no answer option renders with the selected/marked treatment —
    no correct/wrong/eliminated modifier class and none disabled. (Call this
    only when the round is in a clean playing state, not mid-review where the
    options are deliberately disabled.) */
function expectNoOptionMarked(c: HTMLElement) {
  for (const option of optionsOf(c)) {
    expect(option.classList.contains('cq-option--correct')).toBe(false)
    expect(option.classList.contains('cq-option--wrong')).toBe(false)
    expect(option.classList.contains('cq-option--eliminated')).toBe(false)
    expect(option.disabled).toBe(false)
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  for (const container of containers.splice(0)) container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// CYJ-112/CYJ-113: no answer option may render highlighted/marked selected
// when a new question shows — on first render, after any submit, and after
// replay. Root cause: submitting disables the clicked option, the browser
// relocates focus to a sibling option, and that focus survives the question
// transition. CYJ-113 makes the reset structural: the .cq-options grid
// remounts per question (key={index}), so per-node state (focus, focus-visible
// heuristics, :active) cannot carry across a transition, and the CYJ-112 blur
// cleanup runs pre-paint (useLayoutEffect) as a safety net for focus the
// browser relocates onto freshly mounted nodes.
//
// Test-model note: jsdom doesn't replicate Chrome's
// relocation-when-disabled; it instead blurs a focused element that became
// disabled, on its own async timer. So each test places the browser's
// focus state explicitly (the documented precondition), and the wrong-answer
// tests keep fake timers from ever advancing so the model stays deterministic
// — the shared-key 'mù' node carries the focus across the advance exactly as
// a relocated browser focus would.
// CYJ-121: regression lock on the hero quest's idle copy. The reading-first
// framing (recognize/read characters, not introductory vocabulary) predates
// this ticket — CharQuest.tsx is unchanged here — these tests pin the copy so
// the landing repositioning can't silently regress it.
describe('CharQuest reading-first idle copy (CYJ-121)', () => {
  it('char-to-pinyin idle prompts reading the character against its pinyin', async () => {
    const container = await renderQuest()
    expect(container.querySelector('.cq-idle')!.textContent).toContain(
      'Look at the character, pick the right pinyin.',
    )
  })

  it('pinyin-to-char idle prompts reading the pinyin and picking the character', async () => {
    const container = await renderQuest('pinyin-to-char')
    expect(container.querySelector('.cq-idle')!.textContent).toContain(
      'Read the pinyin, pick the right character.',
    )
  })
})

describe('CharQuest no pre-selected option (CYJ-112, CYJ-113)', () => {
  it('a fresh round renders its first question with no option focused or marked (AC #1)', async () => {
    const container = await renderQuest()
    await click(startButtonOf(container))
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('目')
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)
  })

  it('after a correct submit, the next question renders with no option focused or marked (AC #3)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest()
    await click(startButtonOf(container))

    await click(correctOptionOf(container))
    expect(container.querySelector('.cq-ok')!.textContent).toContain('Correct!')
    await advanceQuestion()

    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('木')
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)
  })

  it('after a wrong answer and Next, the next question renders with no option focused or marked (AC #3)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest()
    await click(startButtonOf(container))

    // Browser precondition: focus sits on an option; the wrong pick below
    // disables every option, which in Chrome is when focus relocates onto a
    // sibling (here the shared 'mù' node, placed explicitly).
    const carried = sharedOptionOf(container)
    carried.focus()
    expect(document.activeElement).toBe(carried)

    await click(wrongOptionOf(container))
    expect(container.querySelector('.cq-bad')!.textContent).toContain('Answer: 目 (mù)')

    await click(nextButtonOf(container))
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('木')
    // CYJ-113 structural teeth: the grid remounted, so the new question's
    // same-text option is a DIFFERENT DOM node — the carried node is detached
    // and no per-node state can survive the transition.
    expect(sharedOptionOf(container)).not.toBe(carried)
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)
  })

  it('after replaying a quest, the first question renders with no option focused or marked (AC #4)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest()
    await click(startButtonOf(container))

    // Finish the round: both questions answered correctly.
    for (let q = 0; q < FIXED_ROUND.length; q++) {
      await click(correctOptionOf(container))
      await advanceQuestion()
    }
    expect(container.querySelector('.cq-result')).not.toBeNull()

    await click(playAgainButtonOf(container))
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('目')
    // Literal AC: the replayed first question renders unfocused and unmarked.
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)

    // Teeth: model the browser dropping focus onto a fresh option of the new
    // round, then submit a wrong answer and advance — the leftover focus must
    // not survive the transition on the replayed round either.
    const carried = sharedOptionOf(container)
    carried.focus()
    await click(wrongOptionOf(container))
    await click(nextButtonOf(container))
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('木')
    expect(sharedOptionOf(container)).not.toBe(carried)
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)
  })

  it('options remount on advance — no DOM node is shared between questions (AC #2)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest()
    await click(startButtonOf(container))

    const q1Shared = sharedOptionOf(container)
    await click(correctOptionOf(container))
    await advanceQuestion()
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('木')

    // Every option of the new question is a fresh node, not a reuse of the
    // old question's buttons — no carried focus/:active/focus-visible state.
    const q2Nodes = optionsOf(container)
    expect(q2Nodes).toHaveLength(FIXED_ROUND[1].options.length)
    for (const node of q2Nodes) {
      expect(q1Shared).not.toBe(node)
    }
    expect(sharedOptionOf(container)).not.toBe(q1Shared)
  })

  it('pinyin-to-char direction resets the same way (AC #3)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest('pinyin-to-char')
    await click(startButtonOf(container))
    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('míng')
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)

    // Same browser precondition as the forward-direction tests: focus sits on
    // the shared option node across the transition.
    const carried = sharedOptionOf(container, REVERSE_SHARED_OPTION)
    carried.focus()
    expect(document.activeElement).toBe(carried)

    await click(correctOptionOf(container, FIXED_REVERSE_ROUND))
    expect(container.querySelector('.cq-ok')!.textContent).toContain('Correct!')
    await advanceQuestion()

    expect(container.querySelector('.cq-char')!.textContent!.trim()).toBe('péng')
    expect(sharedOptionOf(container, REVERSE_SHARED_OPTION)).not.toBe(carried)
    expectNoOptionFocused(container)
    expectNoOptionMarked(container)
  })

  it('retry flow and feedback display are unchanged (AC #5)', async () => {
    vi.useFakeTimers()
    const container = await renderQuest()
    await click(startButtonOf(container))

    // Wrong-answer review: feedback names the answer, Next advances, the
    // score stays put.
    await click(wrongOptionOf(container))
    expect(container.querySelector('.cq-bad')!.textContent).toContain('Answer: 目 (mù)')
    expect(container.querySelector('.cq-ok')).toBeNull()
    expect(container.querySelector('[aria-label^="Score "]')?.getAttribute('aria-label')).toBe(
      'Score 0',
    )
    await click(nextButtonOf(container))

    // Correct answer: +10 feedback, score updates, auto-advance to round over.
    await click(correctOptionOf(container))
    expect(container.querySelector('.cq-ok')!.textContent).toContain('Correct! +10 points')
    expect(container.querySelector('[aria-label^="Score "]')?.getAttribute('aria-label')).toBe(
      'Score 10',
    )
    await advanceQuestion()
    expect(container.querySelector('.cq-result')!.textContent).toContain('1 of 2 correct')

    // CYJ-131: the completion view shows exactly Play again + Return to Game
    // Plaza and no End Game control.
    expect(
      Array.from(container.querySelectorAll('.cq-result button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Play again', 'Return to Game Plaza'])
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'End Game',
      ),
    ).toBe(false)
  })
})
