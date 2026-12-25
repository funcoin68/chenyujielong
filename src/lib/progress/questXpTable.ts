/**
 * CYJ-110 per-quest, per-tier XP award table (AC #1–#3, #8). Pure data +
 * function, shared verbatim between Vitest and Deno Edge Functions (explicit
 * .ts extensions, zero imports). A wrong or unanswered question always
 * awards 0; a correct answer with no usable tier falls back to that quest's
 * tier-1 value.
 *
 * NOT-YET-WIRED (deliberate, per AC #7's "no computed tier"): until the
 * per-answer result payload carries quest + tier, this table has no
 * production caller. XP still flows through the server-side per-set award
 * (src/lib/charquest/awardXpDecision.ts: 15/25/40 by difficulty on
 * first-time sets, 0 on repeats). A follow-up ticket wires xpForAnswer into
 * the Edge Function award path; do not read the exported table as live
 * economy until then.
 */

export type QuestId =
  | 'pinyin_pop'
  | 'pinyin_quest'
  | 'char_quest'
  | 'word_factory'
  | 'dictation_pro'
  | 'reading_nook'

export const QUEST_XP_TABLE: Record<QuestId, readonly [number, number, number, number, number]> = {
  pinyin_pop: [4, 8, 15, 25, 35],
  pinyin_quest: [5, 10, 20, 35, 50],
  char_quest: [6, 12, 24, 40, 55],
  word_factory: [6, 12, 24, 40, 55],
  dictation_pro: [8, 16, 30, 50, 70],
  reading_nook: [10, 20, 38, 62, 85],
}

/**
 * XP for one answered question. `correct` false (wrong or unanswered) → 0.
 * A tier that is missing, non-integer, or outside 1–5 falls back to the
 * quest's tier-1 award (AC #8).
 */
export function xpForAnswer(quest: QuestId, correct: boolean, tier?: number | null): number {
  if (!correct) return 0
  const table = QUEST_XP_TABLE[quest]
  if (typeof tier !== 'number' || !Number.isInteger(tier) || tier < 1 || tier > 5) {
    return table[0]
  }
  return table[tier - 1]
}
