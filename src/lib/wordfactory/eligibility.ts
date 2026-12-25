/**
 * CYJ-99 Word Factory complexity eligibility (AC #3, #5). Maps the learner's
 * summed game_results XP to the word-bank complexity levels they may draw:
 * levels 1–2 (<250 XP) → [1, 2], level 3+ (≥250 XP) → [1, 2, 3]. Transport-free;
 * shared verbatim with Deno. (CYJ-110: the new curve has no Level 0, so
 * 0–99 XP parses as level 1 and draws [1, 2] — the old 'level 0 → [1]'
 * band is gone.)
 */
import { learnerLevelForXp } from '../progress/learnerLevel.ts'

export function eligibleComplexitiesForXp(totalXp: number): number[] {
  const level = Number(learnerLevelForXp(totalXp).levelLabel.split('.')[0])
  return level < 1 ? [1] : level < 3 ? [1, 2] : [1, 2, 3]
}
