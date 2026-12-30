/**
 * CYJ-122: pure decision logic for the Progress "This week" card. Transport-
 * free so Vitest and (via explicit .ts imports) the char-quest Edge Function
 * share it verbatim. The week is SEVEN slots (index 0 = Monday) in UTC — the
 * same bucketing the daily_quest_stats trigger applies at write time — so an
 * out-of-week completion can never reach streak or rate math.
 */
import { GAME_TYPES } from '../charquest/parseResultBody.ts'
import type { GameType } from '../charquest/parseResultBody.ts'

/** One per-user/per-day/per-quest aggregate (daily_quest_stats row). */
export interface DailyQuestTally {
  rounds: number
  correct: number
  answers: number
}

/** One UTC day's aggregates keyed by game enum; null = no activity that day. */
export type WeeklyDay = Partial<Record<GameType, DailyQuestTally>> | null

/** Seven slots, index 0 = Monday … index 6 = Sunday (UTC). */
export type WeeklyDays = WeeklyDay[]

/** The six quest rows the card renders, in GAME_TYPES display order (AC #1 — no Idiom row). */
export const CARD_QUESTS: ReadonlyArray<{ game: GameType; label: string }> = [
  { game: 'char_quest', label: 'CharQuest' },
  { game: 'pinyin_quest', label: 'Pinyin Quest' },
  { game: 'pinyin_pop', label: 'PinyinPop' },
  { game: 'word_factory', label: 'Word Factory' },
  { game: 'dictation_pro', label: 'DictationPro' },
  { game: 'reading_nook', label: 'Reading Nook' },
]

/** AC #2: the card's rate, rounded to the nearest 5%; no answers → no rate. */
export function roundRateTo5(correct: number, answers: number): number | undefined {
  if (answers <= 0) return undefined
  return Math.min(100, Math.round((correct / answers) * 100 / 5) * 5)
}

/** CYJ-124: a card row's displayed rate — unplayed games show 0%, same styling. */
export function weeklyRowRate(correct: number, answers: number): number {
  return roundRateTo5(correct, answers) ?? 0
}

const WEEK_WINDOW_DAYS = 7

/**
 * CYJ-126: the immediately previous Mon–Sun UTC window (both edges at 00:00
 * UTC, inclusive) that the "Last week" report covers. Pure and anchor-driven
 * — callers pass now(), so Vitest pins exact windows. A Monday anchor yields
 * the FULL prior week, never a partial one.
 */
export function previousWeekDates(anchor: Date): { start: Date; end: Date } {
  // getUTCDay: 0 = Sunday … 6 = Saturday → days back to THIS week's Monday.
  const daysSinceMonday = (anchor.getUTCDay() + 6) % 7
  const thisMonday = Date.UTC(
    anchor.getUTCFullYear(),
    anchor.getUTCMonth(),
    anchor.getUTCDate() - daysSinceMonday,
  )
  const start = new Date(thisMonday - WEEK_WINDOW_DAYS * 86_400_000)
  const end = new Date(thisMonday - 86_400_000)
  return { start, end }
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * CYJ-126: the report's range label — "Dec 14 – 20" within a month, "Nov 30 –
 * Dec 6" across months of one year, "Dec 28, 2026 – Jan 3, 2027" across a year
 * boundary (years shown on both sides so they can never be mixed up).
 */
export function formatWeekRange(start: Date, end: Date): string {
  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    const full = (d: Date) =>
      `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
    return `${full(start)} – ${full(end)}`
  }
  const startLabel = `${MONTH_SHORT[start.getUTCMonth()]} ${start.getUTCDate()}`
  const endLabel =
    start.getUTCMonth() === end.getUTCMonth()
      ? `${end.getUTCDate()}`
      : `${MONTH_SHORT[end.getUTCMonth()]} ${end.getUTCDate()}`
  return `${startLabel} – ${endLabel}`
}

/** AC #3: a whole day's rate across every quest type played (square tooltip). */
export function dayRatePercent(day: WeeklyDay): number | undefined {
  if (!day) return undefined
  let correct = 0
  let answers = 0
  for (const tally of Object.values(day)) {
    correct += tally.correct
    answers += tally.answers
  }
  if (answers <= 0) return undefined
  return Math.round((correct / answers) * 100)
}

/** AC #4 (strict): consecutive days WITH ≥1 round ending TODAY; today inactive → 0. */
export function streakFromWeek(days: WeeklyDays, todayIndex: number): number {
  const today = days[todayIndex - 1]
  if (!today || !Object.values(today).some((t) => t.rounds > 0)) return 0
  let streak = 1
  for (let i = todayIndex - 2; i >= 0; i--) {
    const day = days[i]
    if (day && Object.values(day).some((t) => t.rounds > 0)) {
      streak++
    } else {
      break
    }
  }
  return streak
}

/** One row of the weekly_quest_stats RPC result (PostgREST wire shape). */
export interface WeeklyStatsRow {
  dayIndex: number
  game: string | null
  rounds: number | null
  correct: number | null
  answers: number | null
  todayIndex: number
}

export type WeekDaysResult =
  | { ok: true; days: WeeklyDays; todayIndex: number }
  | { ok: false }

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/**
 * Maps RPC rows into the seven-slot week. The server contract (migration
 * 20261226000000_daily_quest_stats.sql) guarantees one row per week day via a
 * generate_series LEFT JOIN, so anything else — an empty set, a missing day,
 * a row outside 1..7, a conflicting todayIndex, an unknown enum, or tallies
 * that contradict correct ≤ answers — is a loud { ok: false }, never partial
 * or invented data (rule 12).
 */
export function weekDaysFromRows(rows: WeeklyStatsRow[]): WeekDaysResult {
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false }
  const days: WeeklyDays = [null, null, null, null, null, null, null]
  const seenDays = new Set<number>()
  let todayIndex = 0
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return { ok: false }
    const { dayIndex, game, rounds, correct, answers, todayIndex: rowToday } = row
    if (!Number.isInteger(dayIndex) || dayIndex < 1 || dayIndex > 7) return { ok: false }
    seenDays.add(dayIndex)
    if (!Number.isInteger(rowToday) || rowToday < 1 || rowToday > 7) return { ok: false }
    if (todayIndex === 0) todayIndex = rowToday
    if (rowToday !== todayIndex) return { ok: false }
    if (game === null) {
      // Inactive day: the LEFT JOIN carries NULL tallies; nothing to merge.
      continue
    }
    if (!(GAME_TYPES as readonly string[]).includes(game)) return { ok: false }
    if (!isNonNegInt(rounds) || !isNonNegInt(correct) || !isNonNegInt(answers)) {
      return { ok: false }
    }
    if (correct > answers) return { ok: false }
    const slot = days[dayIndex - 1] ?? {}
    slot[game as GameType] = { rounds, correct, answers }
    days[dayIndex - 1] = slot
  }
  if (todayIndex === 0) return { ok: false }
  // The RPC emits one row per week day (generate_series LEFT JOIN); a missing
  // day means the response is not the contract we validate against.
  if (seenDays.size !== 7) return { ok: false }
  return { ok: true, days, todayIndex }
}
