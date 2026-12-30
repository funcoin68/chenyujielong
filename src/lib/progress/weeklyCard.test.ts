// CYJ-122: pure decision logic for the Progress "This week" card —
// nearest-5% rounding, strict end-today streak math, and the RPC-row →
// seven-slot week mapping (the layer that makes out-of-week data unable to
// reach the card). Shared shape with the char-quest Edge Function's
// selectWeeklyStats via explicit .ts imports (Deno requirement).
import { describe, expect, it } from 'vitest'
import {
  CARD_QUESTS,
  dayRatePercent,
  formatWeekRange,
  previousWeekDates,
  roundRateTo5,
  streakFromWeek,
  weekDaysFromRows,
  weeklyRowRate,
  type WeeklyDays,
  type WeeklyStatsRow,
} from './weeklyCard.ts'

const ACTIVE = { rounds: 1, correct: 1, answers: 1 }

describe('previousWeekDates (CYJ-126: last-week report window)', () => {
  // Anchors are constructed at noon UTC so the window edges never depend on
  // the anchor's time-of-day.
  const anchor = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d, 12))

  it('maps a mid-week anchor to the immediately previous Mon–Sun window', () => {
    // Wed 2026-12-23 → this week's Monday is Dec 21; the report covers Dec 14–20.
    expect(previousWeekDates(anchor(2026, 11, 23))).toEqual({
      start: new Date(Date.UTC(2026, 11, 14)),
      end: new Date(Date.UTC(2026, 11, 20)),
    })
  })

  it('maps a Monday anchor to the FULL prior week, never a partial window', () => {
    // Mon 2026-12-28: the current week only started today, so "last week" is
    // the complete Dec 21–27 window — never "since last Monday" (a partial one).
    expect(previousWeekDates(anchor(2026, 11, 28))).toEqual({
      start: new Date(Date.UTC(2026, 11, 21)),
      end: new Date(Date.UTC(2026, 11, 27)),
    })
  })

  it('maps a Sunday anchor to the week that ended yesterday, not the current week ending today', () => {
    // Sun 2026-12-27: the current week is Dec 21–27 (ends today); the report
    // covers the prior Dec 14–20 window.
    expect(previousWeekDates(anchor(2026, 11, 27))).toEqual({
      start: new Date(Date.UTC(2026, 11, 14)),
      end: new Date(Date.UTC(2026, 11, 20)),
    })
  })

  it('crosses a month boundary', () => {
    // Tue 2026-12-01 → Nov 23–29.
    expect(previousWeekDates(anchor(2026, 11, 1))).toEqual({
      start: new Date(Date.UTC(2026, 10, 23)),
      end: new Date(Date.UTC(2026, 10, 29)),
    })
  })

  it('crosses a year boundary (a Jan-1 Friday anchor → prior week in late Dec)', () => {
    // Fri 2027-01-01 → Dec 21–27, entirely in the previous year.
    expect(previousWeekDates(anchor(2027, 0, 1))).toEqual({
      start: new Date(Date.UTC(2026, 11, 21)),
      end: new Date(Date.UTC(2026, 11, 27)),
    })
  })

  it('returns week edges at 00:00 UTC regardless of the anchor time-of-day', () => {
    const { start, end } = previousWeekDates(new Date(Date.UTC(2026, 11, 23, 23, 59, 59)))
    expect(start.toISOString()).toBe('2026-12-14T00:00:00.000Z')
    expect(end.toISOString()).toBe('2026-12-20T00:00:00.000Z')
  })
})

describe('formatWeekRange (CYJ-126: last-week report label)', () => {
  it('renders a same-month window with the month once', () => {
    expect(formatWeekRange(new Date(Date.UTC(2026, 11, 14)), new Date(Date.UTC(2026, 11, 20)))).toBe(
      'Dec 14 – 20',
    )
  })

  it('renders a cross-month window in one year with both months', () => {
    expect(formatWeekRange(new Date(Date.UTC(2026, 10, 30)), new Date(Date.UTC(2026, 11, 6)))).toBe(
      'Nov 30 – Dec 6',
    )
  })

  it('renders a cross-year window with both months and years never mixed up', () => {
    expect(formatWeekRange(new Date(Date.UTC(2026, 11, 28)), new Date(Date.UTC(2027, 0, 3)))).toBe(
      'Dec 28, 2026 – Jan 3, 2027',
    )
  })
})

describe('roundRateTo5 (CYJ-122 AC #2)', () => {
  it('rounds the correct-answer rate to the nearest 5%', () => {
    expect(roundRateTo5(4, 5)).toBe(80)
    expect(roundRateTo5(62, 100)).toBe(60)
    expect(roundRateTo5(63, 100)).toBe(65)
    expect(roundRateTo5(3, 4)).toBe(75)
    expect(roundRateTo5(1, 3)).toBe(35)
    expect(roundRateTo5(0, 4)).toBe(0)
    expect(roundRateTo5(4, 4)).toBe(100)
  })

  it('returns undefined when there are no answers (no rate, never 0%)', () => {
    expect(roundRateTo5(0, 0)).toBeUndefined()
  })
})

describe('weeklyRowRate (CYJ-124: unplayed games show 0%)', () => {
  it('keeps the rounded rate for a played game', () => {
    expect(weeklyRowRate(4, 5)).toBe(80)
  })

  it('shows 0% when the game was played but nothing was answered correctly', () => {
    expect(weeklyRowRate(0, 4)).toBe(0)
  })

  it('shows 0% for an unplayed game (no answers), while roundRateTo5 stays undefined', () => {
    expect(weeklyRowRate(0, 0)).toBe(0)
    // The day-square tooltip path relies on "no data" staying distinguishable.
    expect(roundRateTo5(0, 0)).toBeUndefined()
  })
})

describe('streakFromWeek (CYJ-122 AC #4)', () => {
  it('counts consecutive active days ending today', () => {
    const days: WeeklyDays = [null, { char_quest: ACTIVE }, { char_quest: ACTIVE }, null, null, null, null]
    expect(streakFromWeek(days, 3)).toBe(2)
  })

  it('is 0 when today has no activity, even with earlier active days (strict AC reading)', () => {
    const days: WeeklyDays = [{ char_quest: ACTIVE }, { char_quest: ACTIVE }, null, null, null, null, null]
    expect(streakFromWeek(days, 3)).toBe(0)
  })

  it('is 0 for a brand-new user with an all-empty week', () => {
    expect(streakFromWeek([null, null, null, null, null, null, null], 5)).toBe(0)
  })

  it('resets at an inactive gap', () => {
    const days: WeeklyDays = [{ char_quest: ACTIVE }, null, { char_quest: ACTIVE }, null, null, null, null]
    expect(streakFromWeek(days, 3)).toBe(1)
  })

  it('never counts days after today', () => {
    const days: WeeklyDays = [null, null, { char_quest: ACTIVE }, { char_quest: ACTIVE }, null, null, null]
    expect(streakFromWeek(days, 3)).toBe(1)
  })

  it('counts activity in any quest type, not only the card rows', () => {
    const days: WeeklyDays = [null, { pinyin_quest: ACTIVE }, { word_factory: ACTIVE }, null, null, null, null]
    expect(streakFromWeek(days, 3)).toBe(2)
  })
})

describe('weekDaysFromRows (CYJ-122: RPC row → week mapping)', () => {
  function nullRow(dayIndex: number, todayIndex = 3): WeeklyStatsRow {
    return { dayIndex, game: null, rounds: null, correct: null, answers: null, todayIndex }
  }

  it('maps rows into seven Mon–Sun slots, merging multiple games per day', () => {
    const res = weekDaysFromRows([
      nullRow(1),
      { dayIndex: 2, game: 'char_quest', rounds: 1, correct: 3, answers: 4, todayIndex: 3 },
      { dayIndex: 2, game: 'dictation_pro', rounds: 2, correct: 6, answers: 8, todayIndex: 3 },
      nullRow(3),
      nullRow(4),
      nullRow(5),
      nullRow(6),
      nullRow(7),
    ])
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.todayIndex).toBe(3)
    expect(res.days).toHaveLength(7)
    expect(res.days[0]).toBeNull()
    expect(res.days[1]).toEqual({
      char_quest: { rounds: 1, correct: 3, answers: 4 },
      dictation_pro: { rounds: 2, correct: 6, answers: 8 },
    })
    expect(res.days[6]).toBeNull()
  })

  it('rejects rows outside the Mon–Sun window so a prior-week completion can never enter the card', () => {
    for (const dayIndex of [0, -1, 8]) {
      const res = weekDaysFromRows([
        { dayIndex, game: 'char_quest', rounds: 1, correct: 1, answers: 1, todayIndex: 3 },
      ])
      expect(res.ok, `day_index ${dayIndex} must be rejected`).toBe(false)
    }
  })

  it('rejects an empty row set (todayIndex would be unknowable — loud, never a silent default week)', () => {
    expect(weekDaysFromRows([]).ok).toBe(false)
  })

  it('rejects a row set with no rows for today (server contract guarantees one row per week day)', () => {
    expect(weekDaysFromRows([nullRow(1), nullRow(2)]).ok).toBe(false)
  })

  it.each([
    [
      'inconsistent todayIndex',
      [
        nullRow(1, 3),
        { dayIndex: 2, game: null, rounds: null, correct: null, answers: null, todayIndex: 4 },
        nullRow(3, 3),
        nullRow(4, 3),
        nullRow(5, 3),
        nullRow(6, 3),
        nullRow(7, 3),
      ],
    ],
    [
      'unknown game enum',
      [
        nullRow(1),
        { dayIndex: 2, game: 'idiom_chain', rounds: 1, correct: 1, answers: 1, todayIndex: 3 },
        nullRow(3),
        nullRow(4),
        nullRow(5),
        nullRow(6),
        nullRow(7),
      ],
    ],
    [
      'negative tally',
      [
        nullRow(1),
        { dayIndex: 2, game: 'char_quest', rounds: -1, correct: 0, answers: 0, todayIndex: 3 },
        nullRow(3),
        nullRow(4),
        nullRow(5),
        nullRow(6),
        nullRow(7),
      ],
    ],
    [
      'correct > answers',
      [
        nullRow(1),
        { dayIndex: 2, game: 'char_quest', rounds: 1, correct: 5, answers: 4, todayIndex: 3 },
        nullRow(3),
        nullRow(4),
        nullRow(5),
        nullRow(6),
        nullRow(7),
      ],
    ],
    [
      'non-integer tally',
      [
        nullRow(1),
        { dayIndex: 2, game: 'char_quest', rounds: 1.5, correct: 1, answers: 2, todayIndex: 3 },
        nullRow(3),
        nullRow(4),
        nullRow(5),
        nullRow(6),
        nullRow(7),
      ],
    ],
  ])('rejects %s loudly (ok:false, never partial data)', (_label, rows) => {
    expect(weekDaysFromRows(rows as WeeklyStatsRow[]).ok).toBe(false)
  })

  it('accepts aggregated-but-undisplayed quest types (pinyin_quest, word_factory) in day slots', () => {
    const res = weekDaysFromRows([
      nullRow(1),
      { dayIndex: 2, game: 'pinyin_quest', rounds: 1, correct: 1, answers: 2, todayIndex: 3 },
      nullRow(3),
      nullRow(4),
      nullRow(5),
      nullRow(6),
      nullRow(7),
    ])
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.days[1]).toEqual({ pinyin_quest: { rounds: 1, correct: 1, answers: 2 } })
    }
  })
})

describe('dayRatePercent (CYJ-122 AC #3 tooltips)', () => {
  it('aggregates every quest type played that day into a whole-percent rate', () => {
    expect(
      dayRatePercent({
        char_quest: { rounds: 1, correct: 1, answers: 1 },
        dictation_pro: { rounds: 1, correct: 3, answers: 4 },
      }),
    ).toBe(80)
  })

  it('returns undefined for an inactive day', () => {
    expect(dayRatePercent(null)).toBeUndefined()
  })
})

describe('CARD_QUESTS (CYJ-123, CYJ-127)', () => {
  it('lists all six quest rows in GAME_TYPES display order — no Idiom row', () => {
    expect(CARD_QUESTS.map((q) => q.label)).toEqual([
      'CharQuest',
      'Pinyin Quest',
      'PinyinPop',
      'Word Factory',
      'DictationPro',
      'Reading Nook',
    ])
    expect(CARD_QUESTS.map((q) => q.game)).toEqual([
      'char_quest',
      'pinyin_quest',
      'pinyin_pop',
      'word_factory',
      'dictation_pro',
      'reading_nook',
    ])
  })

  it('keeps Pinyin Quest and PinyinPop as two distinct rows (AC #4)', () => {
    const pinyinQuest = CARD_QUESTS.filter((q) => q.game === 'pinyin_quest')
    const pinyinPop = CARD_QUESTS.filter((q) => q.game === 'pinyin_pop')
    expect(pinyinQuest).toHaveLength(1)
    expect(pinyinPop).toHaveLength(1)
    expect(pinyinQuest[0].label).toBe('Pinyin Quest')
    expect(pinyinPop[0].label).toBe('PinyinPop')
  })
})
