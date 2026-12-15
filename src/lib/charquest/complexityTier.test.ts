import { describe, it, expect } from 'vitest'
import {
  QUEST_WINDOW_SIZE,
  PROMOTION_ACCURACY,
  REVIEW_ITEM_COUNT,
  MAX_COMPLEXITY_TIER,
  windowAccuracy,
  deriveCurrentTier,
  selectTargetTier,
  deriveReviewCharacters,
  composeQuestSet,
} from './complexityTier.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { SessionHistoryEntry } from './nextSetDecision.ts'

const TIER1_CHARS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const TIER2_CHARS = ['人', '口', '手', '足', '目', '耳', '山', '水', '火', '木']
const TIER3_CHARS = ['金', '土', '日', '月', '田', '石', '禾', '竹', '米', '刀']

const pool: CharacterPoolRow[] = [
  ...TIER1_CHARS.map((character, i) => ({ character, pinyin: [`t1-${i}`], complexity: 1 })),
  ...TIER2_CHARS.map((character, i) => ({ character, pinyin: [`t2-${i}`], complexity: 2 })),
  ...TIER3_CHARS.map((character, i) => ({ character, pinyin: [`t3-${i}`], complexity: 3 })),
]

const session = (
  sessionId: string,
  correct: readonly string[],
  wrong: readonly string[] = [],
): SessionHistoryEntry => ({
  sessionId,
  score: `${correct.length}/${correct.length + wrong.length}`,
  results: [
    ...correct.map((character) => ({ character, correct: true })),
    ...wrong.map((character) => ({ character, correct: false })),
  ],
})

const charsOf = (rows: readonly CharacterPoolRow[]) => rows.map((r) => r.character)
const countIn = (chars: readonly string[], subset: readonly string[]) =>
  chars.filter((c) => subset.includes(c)).length

describe('CYJ-107 constants', () => {
  it('pins the 10-set window, 0.80 promotion threshold, 2 review items, and tier cap 10', () => {
    expect(QUEST_WINDOW_SIZE).toBe(10)
    expect(PROMOTION_ACCURACY).toBe(0.8)
    expect(REVIEW_ITEM_COUNT).toBe(2)
    expect(MAX_COMPLEXITY_TIER).toBe(10)
  })
})

describe('CYJ-107 windowAccuracy (80% boundary + 10-set window)', () => {
  it('exactly 8/10 pooled outcomes is 0.80; 7/10 is 0.70', () => {
    const eight = [session('s1', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10))]
    const seven = [session('s1', TIER1_CHARS.slice(0, 7), TIER1_CHARS.slice(7, 10))]
    expect(windowAccuracy(eight)).toBe(0.8)
    expect(windowAccuracy(seven)).toBeCloseTo(0.7)
  })

  it('pools outcomes across multiple sets rather than averaging per-set ratios', () => {
    const history = [
      session('s2', ['一', '二'], ['三', '四', '五', '六', '七', '八', '九', '十']), // 2/10
      session('s1', ['人', '口', '手', '足', '目', '耳', '山', '水', '火'], ['木']), // 9/10
    ]
    expect(windowAccuracy(history)).toBeCloseTo(11 / 20)
  })

  it('uses only the latest 10 completed sets when 12 exist (first 2 at 0% do not drag down the window)', () => {
    const history = [
      ...Array.from({ length: 10 }, (_, i) => session(`recent-${i}`, TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10))),
      session('old-1', [], TIER1_CHARS),
      session('old-2', [], TIER1_CHARS),
    ]
    expect(windowAccuracy(history)).toBe(0.8)
  })

  it('uses all available sets when fewer than 10 exist, and returns 0 for empty history', () => {
    const three = [
      session('s3', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10)),
      session('s2', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10)),
      session('s1', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10)),
    ]
    expect(windowAccuracy(three)).toBe(0.8)
    expect(windowAccuracy([])).toBe(0)
  })
})

describe('CYJ-107 deriveCurrentTier', () => {
  it('no history or unresolvable history defaults to tier 1', () => {
    expect(deriveCurrentTier([], pool)).toBe(1)
    expect(deriveCurrentTier([session('s1', ['龘'])], pool)).toBe(1)
  })

  it('takes the mode complexity of the latest set, breaking ties toward the higher tier', () => {
    const mode = [session('s1', ['一', '二', '人', '口', '手'])]
    expect(deriveCurrentTier(mode, pool)).toBe(2)
    const tie = [session('s1', ['一', '二', '人', '口'])]
    expect(deriveCurrentTier(tie, pool)).toBe(2)
  })
})

describe('CYJ-107 selectTargetTier (promotion gated on >=80% AND full tier coverage)', () => {
  it('promotes one base tier at exactly 80% once every current-tier character has been seen', () => {
    const history = [session('s1', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10))]
    expect(selectTargetTier({ history, pool, seenCharacters: TIER1_CHARS })).toBe(2)
  })

  it('retains the current tier below 80% even when coverage is complete', () => {
    const history = [session('s1', TIER1_CHARS.slice(0, 7), TIER1_CHARS.slice(7, 10))]
    expect(selectTargetTier({ history, pool, seenCharacters: TIER1_CHARS })).toBe(1)
  })

  it('does NOT promote at 100% accuracy while any valid current-tier character remains unseen', () => {
    const history = [session('s1', TIER1_CHARS.slice(0, 9))]
    expect(selectTargetTier({ history, pool, seenCharacters: TIER1_CHARS.slice(0, 9) })).toBe(1)
  })

  it('advances only one tier per decision and skips empty intermediate tiers', () => {
    const history = [session('s1', TIER2_CHARS.slice(0, 8), TIER2_CHARS.slice(8, 10))]
    expect(selectTargetTier({ history, pool, seenCharacters: [...TIER1_CHARS, ...TIER2_CHARS] })).toBe(3)

    const sparsePool = pool.filter((r) => r.complexity !== 2)
    const fromTier1 = [session('s1', TIER1_CHARS)]
    expect(selectTargetTier({ history: fromTier1, pool: sparsePool, seenCharacters: TIER1_CHARS })).toBe(3)
  })

  it('never advances past tier 10', () => {
    const tier10Chars = ['龘', '齉']
    const topPool: CharacterPoolRow[] = tier10Chars.map((character, i) => ({ character, pinyin: [`p${i}`], complexity: 10 }))
    const history = [session('s1', tier10Chars)]
    expect(selectTargetTier({ history, pool: topPool, seenCharacters: tier10Chars })).toBe(10)
  })
})

describe('CYJ-107 deriveReviewCharacters + composeQuestSet (review backfill)', () => {
  it('returns characters whose latest outcome in the window is a miss, most-recent-miss first; a later correct clears an earlier miss', () => {
    const history = [
      session('s3', ['二', '四'], ['一', '三']),
      session('s2', ['三'], ['一', '四']),
      session('s1', ['四'], ['二']),
    ]
    // Latest: 一 miss (s3), 三 miss (s3, cleared from s2), 二 correct (s3, clears s1 miss), 四 correct (s3, clears s2 miss).
    expect(deriveReviewCharacters(history)).toEqual(['一', '三'])
  })

  it('ignores misses older than the 10-set window', () => {
    const history = [
      ...Array.from({ length: 10 }, (_, i) => session(`s${i}`, ['一'])),
      session('old-miss', [], ['二']),
    ]
    expect(deriveReviewCharacters(history)).toEqual([])
  })

  it('>=2 missed review items → exactly 2 review + 8 base-tier rows = 10 distinct rows for 10-question quizzes', () => {
    const history = [session('s1', TIER1_CHARS.slice(0, 7), TIER1_CHARS.slice(7))]
    const result = composeQuestSet({ history, pool, size: 10, seenCharacters: TIER1_CHARS })
    const chars = charsOf(result.characters)
    expect(result.targetTier).toBe(1)
    expect(result.requiredReview).toEqual(['九', '八'])
    expect(chars).toHaveLength(10)
    expect(new Set(chars).size).toBe(10)
    expect(countIn(chars, ['八', '九'])).toBe(2)
    expect(chars.every((c) => TIER1_CHARS.includes(c))).toBe(true)
  })

  it('Pinyin Pop size 16 → 2 review + 14 base-tier rows = 16 distinct rows', () => {
    const twentyTier1 = [...TIER1_CHARS, ...TIER2_CHARS]
    const bigPool: CharacterPoolRow[] = twentyTier1.map((character, i) => ({
      character,
      pinyin: [`p1-${i}`],
      complexity: 1,
    }))
    const history = [session('s1', twentyTier1.slice(2), twentyTier1.slice(0, 2))]
    const result = composeQuestSet({ history, pool: bigPool, size: 16 })
    const chars = charsOf(result.characters)
    expect(chars).toHaveLength(16)
    expect(new Set(chars).size).toBe(16)
    expect(countIn(chars, ['一', '二'])).toBe(2)
  })

  it('1 missed review item → 1 review + 9 base-tier rows; 0 missed → 10 base-tier rows', () => {
    const oneMiss = [session('s1', TIER1_CHARS.slice(1), TIER1_CHARS.slice(0, 1))]
    const one = composeQuestSet({ history: oneMiss, pool, size: 10 })
    expect(one.requiredReview).toEqual(['一'])
    expect(one.characters).toHaveLength(10)
    expect(countIn(charsOf(one.characters), ['一'])).toBe(1)

    const zeroMiss = [session('s1', TIER1_CHARS)]
    const zero = composeQuestSet({ history: zeroMiss, pool, size: 10 })
    expect(zero.requiredReview).toEqual([])
    expect(zero.characters).toHaveLength(10)
  })

  it('after promotion to tier 2, a 10-question set is never composed solely of simplest-tier questions', () => {
    const history = [session('s1', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10))]
    const result = composeQuestSet({ history, pool, size: 10, seenCharacters: TIER1_CHARS })
    const chars = charsOf(result.characters)
    expect(result.targetTier).toBe(2)
    expect(chars).toHaveLength(10)
    expect(countIn(chars, TIER2_CHARS)).toBe(8)
    expect(countIn(chars, TIER1_CHARS)).toBe(2)
  })

  it('serves unseen target-tier rows first, then rotates already-seen same-tier rows without dropping to tier 1', () => {
    // Only 10 tier-2 rows exist and all have been seen; a promoted learner at
    // tier 2 must receive rotated tier-2 rows, never tier-1 padding.
    // Latest set is a 10/10 tier-1 clear with full coverage → promotes to tier 2,
    // whose 10 rows were all seen earlier. Rotation must stay at tier 2.
    const history = [
      session('s2', TIER1_CHARS),
      session('s1', TIER2_CHARS.slice(0, 8), TIER2_CHARS.slice(8, 10)),
    ]
    const seen = [...TIER1_CHARS, ...TIER2_CHARS]
    const twoTierPool = pool.filter((r) => r.complexity <= 2)
    const run1 = composeQuestSet({ history, pool: twoTierPool, size: 10, seenCharacters: seen })
    expect(run1.targetTier).toBe(2)
    expect(run1.characters.every((r) => r.complexity === 2)).toBe(true)

    // A follow-up set rotates the seen tier-2 window rather than repeating run1.
    const nextHistory = [
      session('s3', run1.characters.slice(0, 7).map((r) => r.character), run1.characters.slice(7).map((r) => r.character)),
      ...history,
    ]
    const run2 = composeQuestSet({ history: nextHistory, pool: twoTierPool, size: 10, seenCharacters: seen })
    expect(run2.targetTier).toBe(2)
    expect(run2.characters.every((r) => r.complexity === 2)).toBe(true)
    expect(charsOf(run2.characters)).not.toEqual(charsOf(run1.characters))
  })

  it('never pads a promoted learner back down to tier 1 when the dictionary is sparse above the target tier', () => {
    const sparsePool = [...TIER1_CHARS.map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 })), { character: '人', pinyin: ['rén'], complexity: 2 }]
    const history = [session('s1', TIER1_CHARS.slice(0, 8), TIER1_CHARS.slice(8, 10))]
    const result = composeQuestSet({ history, pool: sparsePool, size: 10, seenCharacters: TIER1_CHARS })
    expect(result.targetTier).toBe(2)
    // 2 review + 1 tier-2 row; the remaining 7 slots stay empty rather than padding with tier 1.
    expect(result.characters).toHaveLength(3)
    expect(result.characters.filter((r) => r.complexity === 1).map((r) => r.character).sort()).toEqual(['九', '十'])
  })

  it('no-history beginners receive ONLY complexity-1 rows even when size exceeds the tier-1 pool', () => {
    const tinyBeginnerPool = [...pool.filter((r) => r.complexity === 1).slice(0, 3), ...pool.filter((r) => r.complexity === 2)]
    const result = composeQuestSet({ history: [], pool: tinyBeginnerPool, size: 10 })
    expect(result.targetTier).toBe(1)
    expect(result.characters).toHaveLength(3)
    expect(result.characters.every((r) => r.complexity === 1)).toBe(true)
  })

  it('drops empty-pinyin rows from composition', () => {
    const mixedPool: CharacterPoolRow[] = [
      { character: '空', pinyin: [], complexity: 1 },
      { character: '好', pinyin: ['hǎo', 'hào'], complexity: 1 },
    ]
    const result = composeQuestSet({ history: [], pool: mixedPool, size: 2 })
    expect(result.characters).toEqual([{ character: '好', pinyin: ['hǎo', 'hào'], complexity: 1 }])
  })
})
