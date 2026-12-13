/**
 * CYJ-99 Word Factory complexity eligibility (AC #3, #5). Maps the learner's
 * summed game_results XP to the word-bank complexity levels they may draw:
 * level 0 (<100 XP) → [1], levels 1–2 (100–299 XP) → [1, 2], level 3+
 * (≥300 XP) → [1, 2, 3]. Transport-free; shared verbatim with Deno.
 */
import { sumXpAwarded } from '../charquest/awardXpDecision.ts'
import { learnerLevelForXp } from '../progress/learnerLevel.ts'

export function eligibleComplexitiesForXp(totalXp: number): number[] {
  const level = Number(learnerLevelForXp(totalXp).levelLabel.split('.')[0])
  return level < 1 ? [1] : level < 3 ? [1, 2] : [1, 2, 3]
}

/** Sums learner XP rows; null on any malformed/negative value so the transport 500s loudly. */
export function sumLearnerXp(rows: readonly { xp_awarded: unknown }[]): number | null {
  return sumXpAwarded(rows)
}
