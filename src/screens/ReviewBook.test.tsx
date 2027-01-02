/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import ReviewBook from './ReviewBook'
import { REVIEW_BOOK_FIXTURE, type ReviewBookItem } from '../lib/reviewBook'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

async function renderReviewBook(
  props: Partial<Parameters<typeof ReviewBook>[0]> = {},
): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ReviewBook embedded {...props} />
      </MemoryRouter>,
    )
  })
  return container
}

async function clickButton(root: ParentNode, label: string) {
  const button = Array.from(root.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )
  expect(button, `button "${label}"`).toBeDefined()
  await act(async () => {
    button!.click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
})

describe('ReviewBook (CYJ-134)', () => {
  it('items-due state: one card at a time, tap-to-reveal, grading advances the queue', async () => {
    const container = await renderReviewBook()
    expect(container.querySelector('.rb-progress')?.textContent).toBe('Card 1 of 5 · 5 due')
    expect(container.querySelector('.rb-prompt')?.textContent).toBe('龙')
    // No answer visible before the reveal.
    expect(container.querySelector('.rb-pinyin')).toBeNull()

    await clickButton(container, 'Tap to reveal')
    expect(container.querySelector('.rb-pinyin')?.textContent).toBe('lóng')
    expect(container.querySelector('.rb-meaning')?.textContent).toBe('dragon')

    await clickButton(container, 'Remembered')
    expect(container.querySelector('.rb-progress')?.textContent).toBe('Card 2 of 5 · 4 due')
    expect(container.querySelector('.rb-prompt')?.textContent).toBe('学')

    await clickButton(container, 'Tap to reveal')
    await clickButton(container, 'Still learning')
    expect(container.querySelector('.rb-progress')?.textContent).toBe('Card 3 of 5 · 3 due')
  })

  it('reports the remaining due count after every grade', async () => {
    const onDueCountChange = vi.fn()
    const container = await renderReviewBook({ onDueCountChange })
    expect(onDueCountChange).toHaveBeenLastCalledWith(5)
    await clickButton(container, 'Tap to reveal')
    await clickButton(container, 'Remembered')
    expect(onDueCountChange).toHaveBeenLastCalledWith(4)
  })

  it('schedule summary shows totals and per-stage per-day rows', async () => {
    const container = await renderReviewBook()
    const rows = Array.from(container.querySelectorAll('.rb-summary dt')).map(
      (dt) => `${dt.textContent}=${dt.nextElementSibling?.textContent}`,
    )
    expect(rows).toEqual([
      'Total in book=20',
      'Due today=5',
      'due in 1 day=3',
      'due in 2 days=2',
      'due in 1 day=4',
      'due in 3 days=6',
    ])
  })

  it('grading every due card reaches Session complete; Play Again resets', async () => {
    const container = await renderReviewBook()
    for (let n = 1; n <= 5; n++) {
      await clickButton(container, 'Tap to reveal')
      await clickButton(container, 'Remembered')
    }
    expect(container.textContent).toContain('Session complete')
    expect(container.querySelector('.rb-card')).toBeNull()

    await clickButton(container, 'Play Again')
    expect(container.querySelector('.rb-progress')?.textContent).toBe('Card 1 of 5 · 5 due')
  })

  it('empty book renders the empty state', async () => {
    const container = await renderReviewBook({ items: [] })
    expect(container.textContent).toContain('Your review book is empty')
    expect(container.querySelector('.rb-summary')).toBeNull()
  })

  it('a book with nothing due renders Nothing due today plus the schedule', async () => {
    // Every card pushed one day out, per the mockup's NONE_BOOK.
    const items: ReviewBookItem[] = REVIEW_BOOK_FIXTURE.map((item) => ({ ...item, dueIn: item.dueIn + 1 }))
    const container = await renderReviewBook({ items })
    expect(container.textContent).toContain('Nothing due today')
    // Next due items are the 5 formerly-due-today ones, all 1 day out.
    expect(container.textContent).toContain('The next 5 item(s) come back in 1 day.')
    expect(container.querySelector('.rb-summary')?.textContent).toContain('Due today0')
  })

  it('Return to Game Plaza calls onExit', async () => {
    const onExit = vi.fn()
    const container = await renderReviewBook({ onExit })
    await clickButton(container, 'Return to Game Plaza')
    expect(onExit).toHaveBeenCalledTimes(1)
  })
})
