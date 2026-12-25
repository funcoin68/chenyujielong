import { describe, expect, it } from 'vitest'
import { learnerLevelForXp } from './learnerLevel.ts'
import { QUEST_XP_TABLE, xpForAnswer } from './questXpTable.ts'
import type { QuestId } from './questXpTable.ts'

// CYJ-110 AC #1–#3, #5, #8: per-quest, per-tier XP awards and monotonicity.
// Every assertion ties to behavior: the exact award for a correct answer at a
// quest × tier combination, 0 for wrong/unanswered, tier-1 fallback.

/** Easiest → hardest quest; drives the cross-quest monotonicity check (a
 *  harder quest never awards less at the same tier). Test-local per rule 2 —
 *  the production module exports only what a caller needs. */
const QUEST_HARDNESS_ORDER: readonly QuestId[] = [
  'pinyin_pop',
  'pinyin_quest',
  'char_quest',
  'word_factory',
  'dictation_pro',
  'reading_nook',
]

const EXPECTED: Record<QuestId, readonly [number, number, number, number, number]> = {
  pinyin_pop: [4, 8, 15, 25, 35],
  pinyin_quest: [5, 10, 20, 35, 50],
  char_quest: [6, 12, 24, 40, 55],
  word_factory: [6, 12, 24, 40, 55],
  dictation_pro: [8, 16, 30, 50, 70],
  reading_nook: [10, 20, 38, 62, 85],
}

const COMBOS: Array<[QuestId, number, number]> = (
  Object.entries(EXPECTED) as Array<[QuestId, readonly number[]]>
).flatMap(([quest, tiers]) => tiers.map((xp, i) => [quest, i + 1, xp] as [QuestId, number, number]))

describe('questXpTable (CYJ-110)', () => {
  it.each(COMBOS)('AC #1: a correct %s answer at tier %i awards exactly %i XP', (quest, tier, xp) => {
    expect(xpForAnswer(quest, true, tier)).toBe(xp)
  })

  it('AC #1: the exported table holds exactly the six quest rows', () => {
    expect(QUEST_XP_TABLE).toEqual(EXPECTED)
    expect(Object.keys(QUEST_XP_TABLE)).toHaveLength(6)
  })

  it('AC #2: within every quest, tier N awards strictly more than tier N-1', () => {
    for (const quest of QUEST_HARDNESS_ORDER) {
      for (let tier = 2; tier <= 5; tier++) {
        expect(xpForAnswer(quest, true, tier)).toBeGreaterThan(xpForAnswer(quest, true, tier - 1))
      }
    }
  })

  it('AC #2: across the hardness order, a harder quest awards at least as much at every tier', () => {
    for (let tier = 1; tier <= 5; tier++) {
      for (let i = 1; i < QUEST_HARDNESS_ORDER.length; i++) {
        const harder = xpForAnswer(QUEST_HARDNESS_ORDER[i], true, tier)
        const easier = xpForAnswer(QUEST_HARDNESS_ORDER[i - 1], true, tier)
        expect(harder).toBeGreaterThanOrEqual(easier)
      }
    }
  })

  it('AC #3: a wrong answer awards exactly 0 XP in every quest at every tier', () => {
    for (const quest of QUEST_HARDNESS_ORDER) {
      for (let tier = 1; tier <= 5; tier++) {
        expect(xpForAnswer(quest, false, tier)).toBe(0)
      }
    }
  })

  it('AC #3: an unanswered question (no correctness) awards exactly 0 XP in every quest', () => {
    for (const quest of QUEST_HARDNESS_ORDER) {
      expect(xpForAnswer(quest, false)).toBe(0)
    }
  })

  it('AC #8: a missing or invalid tier falls back to that quest tier-1 award', () => {
    for (const quest of QUEST_HARDNESS_ORDER) {
      const tier1 = xpForAnswer(quest, true, 1)
      for (const badTier of [null, undefined, 0, 6, 2.5, Number.NaN]) {
        expect(xpForAnswer(quest, true, badTier)).toBe(tier1)
      }
    }
  })

  it('AC #5: exactly 300 Pinyin Pop tier-1 answers reach level 6 (strictly more than the old 120)', () => {
    const award = () => xpForAnswer('pinyin_pop', true, 1)
    expect(award()).toBe(4)
    // Under the old curve 120 Pinyin Pop clears (600 XP) reached the cap; the
    // new table keeps that learner at level 4.
    expect(learnerLevelForXp(120 * award()).levelLabel).toMatch(/^4\./)
    let xp = 0
    for (let i = 0; i < 299; i++) xp += award()
    expect(xp).toBe(1196)
    expect(learnerLevelForXp(xp).levelLabel).toMatch(/^5\./)
    xp += award()
    expect(xp).toBe(1200)
    expect(learnerLevelForXp(xp).levelLabel).toBe('6.0')
  })
})
