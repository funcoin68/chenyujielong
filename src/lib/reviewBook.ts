/**
 * Review Book 复习本 placeholder logic (CYJ-134). Frontend-only: never
 * imported by the Deno Edge Functions (onboarding pack §6). Pure and
 * deterministic over the CYJ-133 mockup deck — no network, storage, or
 * timers — until a real review-items table exists (persistence is a
 * follow-up ticket, out of scope for CYJ-134).
 */

export interface ReviewBookItem {
  /** The missed character on the card front. */
  prompt: string
  pinyin: string
  meaning: string
  /** Spaced-repetition stage: 1 = comes back in 1 day, 3 = in 3 days. */
  stage: 1 | 3
  /** Days until next due; 0 means due today. */
  dueIn: number
}

/**
 * The CYJ-133 mockup's BASE_BOOK verbatim: 20 missed Dictation Pro
 * characters, 5 due today (the "Due 5" tile badge and the Card-1-of-5
 * queue both derive from this).
 */
export const REVIEW_BOOK_FIXTURE: readonly ReviewBookItem[] = [
  { prompt: '龙', pinyin: 'lóng', meaning: 'dragon', stage: 1, dueIn: 0 },
  { prompt: '学', pinyin: 'xué', meaning: 'to learn; to study', stage: 1, dueIn: 0 },
  { prompt: '明', pinyin: 'míng', meaning: 'bright; clear', stage: 1, dueIn: 0 },
  { prompt: '听', pinyin: 'tīng', meaning: 'to listen', stage: 1, dueIn: 0 },
  { prompt: '写', pinyin: 'xiě', meaning: 'to write', stage: 1, dueIn: 0 },
  { prompt: '猫', pinyin: 'māo', meaning: 'cat', stage: 1, dueIn: 1 },
  { prompt: '狗', pinyin: 'gǒu', meaning: 'dog', stage: 1, dueIn: 1 },
  { prompt: '鸟', pinyin: 'niǎo', meaning: 'bird', stage: 1, dueIn: 1 },
  { prompt: '山', pinyin: 'shān', meaning: 'mountain', stage: 1, dueIn: 2 },
  { prompt: '水', pinyin: 'shuǐ', meaning: 'water', stage: 1, dueIn: 2 },
  { prompt: '花', pinyin: 'huā', meaning: 'flower', stage: 3, dueIn: 1 },
  { prompt: '草', pinyin: 'cǎo', meaning: 'grass', stage: 3, dueIn: 1 },
  { prompt: '树', pinyin: 'shù', meaning: 'tree', stage: 3, dueIn: 1 },
  { prompt: '林', pinyin: 'lín', meaning: 'forest', stage: 3, dueIn: 1 },
  { prompt: '日', pinyin: 'rì', meaning: 'sun; day', stage: 3, dueIn: 3 },
  { prompt: '月', pinyin: 'yuè', meaning: 'moon; month', stage: 3, dueIn: 3 },
  { prompt: '星', pinyin: 'xīng', meaning: 'star', stage: 3, dueIn: 3 },
  { prompt: '云', pinyin: 'yún', meaning: 'cloud', stage: 3, dueIn: 3 },
  { prompt: '雨', pinyin: 'yǔ', meaning: 'rain', stage: 3, dueIn: 3 },
  { prompt: '雪', pinyin: 'xuě', meaning: 'snow', stage: 3, dueIn: 3 },
]

/** Only dueIn === 0 items enter today's review queue, in book order. */
export function dueToday(items: readonly ReviewBookItem[]): ReviewBookItem[] {
  return items.filter((item) => item.dueIn === 0)
}

export interface ReviewBookScheduleSummary {
  total: number
  dueToday: number
  stages: ReadonlyArray<{
    stage: 1 | 3
    /** Upcoming (not due today) counts per day, ascending by day. */
    upcoming: ReadonlyArray<{ day: number; count: number }>
  }>
}

/**
 * The mockup's schedule panel: total, due today, then per-stage per-day
 * counts of upcoming items. Stages with no upcoming items yield an empty
 * `upcoming` (the UI renders "none").
 */
export function buildScheduleSummary(items: readonly ReviewBookItem[]): ReviewBookScheduleSummary {
  const byDay = (stage: 1 | 3) => {
    const counts = new Map<number, number>()
    for (const item of items) {
      if (item.stage === stage && item.dueIn > 0) {
        counts.set(item.dueIn, (counts.get(item.dueIn) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .map(([day, count]) => ({ day, count }))
      .sort((a, b) => a.day - b.day)
  }
  return {
    total: items.length,
    dueToday: dueToday(items).length,
    stages: [
      { stage: 1, upcoming: byDay(1) },
      { stage: 3, upcoming: byDay(3) },
    ],
  }
}
