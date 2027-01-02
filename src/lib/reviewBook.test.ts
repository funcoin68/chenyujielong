import { describe, expect, it } from 'vitest'
import { REVIEW_BOOK_FIXTURE, buildScheduleSummary, dueToday } from './reviewBook'

// CYJ-134: the placeholder deck is the CYJ-133 mockup's BASE_BOOK verbatim;
// these tests lock its shape so the GamePlaza tile badge ("Due 5"), the
// flashcard queue, and the schedule summary cannot silently drift.
describe('reviewBook (CYJ-134)', () => {
  it('fixture integrity: 20 items, exactly 5 due today, stages are 1 or 3', () => {
    expect(REVIEW_BOOK_FIXTURE).toHaveLength(20)
    expect(dueToday(REVIEW_BOOK_FIXTURE)).toHaveLength(5)
    for (const item of REVIEW_BOOK_FIXTURE) {
      expect([1, 3]).toContain(item.stage)
      expect(item.dueIn).toBeGreaterThanOrEqual(0)
      expect(item.prompt).not.toBe('')
      expect(item.pinyin).not.toBe('')
      expect(item.meaning).not.toBe('')
    }
  })

  it('dueToday returns only dueIn === 0 items, in book order', () => {
    const due = dueToday(REVIEW_BOOK_FIXTURE)
    expect(due.map((item) => item.prompt)).toEqual(['龙', '学', '明', '听', '写'])
    expect(due.every((item) => item.dueIn === 0)).toBe(true)
  })

  it('buildScheduleSummary totals and per-stage per-day upcoming counts match the fixture', () => {
    const summary = buildScheduleSummary(REVIEW_BOOK_FIXTURE)
    expect(summary.total).toBe(20)
    expect(summary.dueToday).toBe(5)
    // Hand-computed from the fixture: stage 1 → 3 items in 1 day, 2 in 2 days;
    // stage 3 → 4 items in 1 day, 6 in 3 days.
    expect(summary.stages).toEqual([
      { stage: 1, upcoming: [{ day: 1, count: 3 }, { day: 2, count: 2 }] },
      { stage: 3, upcoming: [{ day: 1, count: 4 }, { day: 3, count: 6 }] },
    ])
  })

  it('empty book: zero totals and no upcoming rows (the "book empty" state)', () => {
    const summary = buildScheduleSummary([])
    expect(summary.total).toBe(0)
    expect(summary.dueToday).toBe(0)
    expect(summary.stages).toEqual([
      { stage: 1, upcoming: [] },
      { stage: 3, upcoming: [] },
    ])
  })
})
