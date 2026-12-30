import { describe, expect, it } from 'vitest'
import {
  XP_BY_DIFFICULTY,
  awardXpDecision,
  canonicalSetKey,
  difficultyForComplexities,
  readingNookDifficultyForTier,
  sumXpAwarded,
  wordFactoryDifficultyForComplexities,
} from './awardXpDecision.ts'

const STORY = '11111111-2222-3333-4444-555555555555'

describe('awardXpDecision (CYJ-84 AC #5 — server-derived CharQuest set difficulty)', () => {
  it('prices easy / medium / hard first-time sets at 15 / 25 / 40 XP', () => {
    expect(XP_BY_DIFFICULTY).toEqual({ easy: 15, medium: 25, hard: 40 })
  })

  it('buckets an all-complexity-1 beginner set as easy (15 XP)', () => {
    const award = awardXpDecision({
      gameType: 'char_quest',
      completed: true,
      characters: ['一', '二', '三'],
      complexities: [1, 1, 1],
    })
    expect(award).toEqual({ setKey: '一,三,二', setDifficulty: 'easy', xpAwarded: 15 })
  })

  it('buckets mean complexity 4–6 as medium (25 XP), including a mixed review + stretch set', () => {
    expect(difficultyForComplexities([1, 1, 6, 6])).toBe('medium') // mean 3.5
    expect(difficultyForComplexities([4, 4, 4])).toBe('medium') // mean 4
    expect(difficultyForComplexities([6, 6, 6])).toBe('medium') // mean 6
    expect(difficultyForComplexities([1, 1, 10])).toBe('medium') // mean 4
    expect(difficultyForComplexities([1, 10, 10])).toBe('hard') // mean 7 > 6
    expect(
      awardXpDecision({
        gameType: 'char_quest',
        completed: true,
        characters: ['一', '二', '龘'],
        complexities: [1, 1, 10],
      }).xpAwarded,
    ).toBe(25)
  })

  it('buckets mean complexity >6 as hard (40 XP)', () => {
    expect(difficultyForComplexities([7, 7, 7])).toBe('hard')
    expect(difficultyForComplexities([4, 8, 8])).toBe('hard') // sum 20 > 18
    expect(
      awardXpDecision({
        gameType: 'char_quest',
        completed: true,
        characters: ['一', '二', '龘'],
        complexities: [4, 7, 8],
      }).xpAwarded,
    ).toBe(40)
  })

  it('uses integer-sum comparisons at the exact 3.0 and 6.0 mean boundaries', () => {
    expect(difficultyForComplexities([1, 2, 3, 6])).toBe('easy') // sum 12 == 3 * 4
    expect(difficultyForComplexities([5, 6, 7])).toBe('medium') // sum 18 == 6 * 3
    expect(difficultyForComplexities([7, 7, 8])).toBe('hard') // sum 22 > 18
  })

  it('canonicalSetKey is order-independent and deduplicates characters', () => {
    expect(canonicalSetKey(['二', '一', '三', '一'])).toBe('一,三,二')
    expect(canonicalSetKey(['三', '二', '一'])).toBe(canonicalSetKey(['一', '二', '三']))
  })

  it('keeps pinyin_quest at 0 XP and NULL set metadata regardless of completion (CYJ-88 AC #5)', () => {
    for (const completed of [false, true]) {
      expect(
        awardXpDecision({
          gameType: 'pinyin_quest',
          completed,
          characters: ['龘', '曦'],
          complexities: [10, 10],
        }),
      ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
    }
  })

  it('awards 0 XP and NULL set metadata for an incomplete pinyin_pop round (CYJ-88 AC #3)', () => {
    expect(
      awardXpDecision({
        gameType: 'pinyin_pop',
        completed: false,
        characters: ['龘', '曦'],
        complexities: [10, 10],
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
  })

  it('prices a completed pinyin_pop round at 15 / 25 / 40 XP by difficulty with canonical set metadata (CYJ-88 AC #1)', () => {
    expect(
      awardXpDecision({
        gameType: 'pinyin_pop',
        completed: true,
        characters: ['三', '一', '二'],
        complexities: [1, 1, 1],
      }),
    ).toEqual({ setKey: '一,三,二', setDifficulty: 'easy', xpAwarded: 15 })
    expect(
      awardXpDecision({
        gameType: 'pinyin_pop',
        completed: true,
        characters: ['一', '二', '龘'],
        complexities: [1, 1, 10],
      }),
    ).toEqual({ setKey: '一,二,龘', setDifficulty: 'medium', xpAwarded: 25 })
    expect(
      awardXpDecision({
        gameType: 'pinyin_pop',
        completed: true,
        characters: ['一', '二', '龘'],
        complexities: [4, 7, 8],
      }),
    ).toEqual({ setKey: '一,二,龘', setDifficulty: 'hard', xpAwarded: 40 })
  })

  it('awards 0 XP and NULL set metadata when the character list is empty', () => {
    for (const gameType of ['char_quest', 'pinyin_pop'] as const) {
      expect(
        awardXpDecision({ gameType, completed: true, characters: [], complexities: [] }),
      ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
    }
  })

  it('maps Word Factory 1–3 word complexities to easy / medium / hard (CYJ-100)', () => {
    expect(wordFactoryDifficultyForComplexities([1, 1, 1])).toBe('easy')
    expect(wordFactoryDifficultyForComplexities([1, 1, 2])).toBe('medium')
    expect(wordFactoryDifficultyForComplexities([2, 2])).toBe('medium')
    expect(wordFactoryDifficultyForComplexities([1, 2, 3])).toBe('hard')
    expect(wordFactoryDifficultyForComplexities([3, 3])).toBe('hard')
  })

  it('awards 15 / 25 / 40 XP for completed word_factory runs by max word complexity (never all-15-XP)', () => {
    expect(
      awardXpDecision({
        gameType: 'word_factory',
        completed: true,
        characters: ['学习', '朋友'],
        complexities: [1, 1],
      }),
    ).toEqual({ setKey: '学习,朋友', setDifficulty: 'easy', xpAwarded: 15 })
    expect(
      awardXpDecision({
        gameType: 'word_factory',
        completed: true,
        characters: ['学习', '打电话'],
        complexities: [1, 2],
      }),
    ).toEqual({ setKey: '学习,打电话', setDifficulty: 'medium', xpAwarded: 25 })
    expect(
      awardXpDecision({
        gameType: 'word_factory',
        completed: true,
        characters: ['学习', '打电话'],
        complexities: [1, 3],
      }),
    ).toEqual({ setKey: '学习,打电话', setDifficulty: 'hard', xpAwarded: 40 })
    expect(
      awardXpDecision({
        gameType: 'word_factory',
        completed: true,
        characters: [],
        complexities: [],
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
  })

  it('awards 0 XP and NULL set metadata for an incomplete word_factory round (CYJ-100 AC #6)', () => {
    expect(
      awardXpDecision({
        gameType: 'word_factory',
        completed: false,
        characters: ['学习', '打电话'],
        complexities: [1, 3],
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
  })

  it('awards 15 / 25 / 40 XP for completed dictation_pro runs by max word complexity (CYJ-105)', () => {
    for (const [complexity, difficulty, xp] of [
      [1, 'easy', 15],
      [2, 'medium', 25],
      [3, 'hard', 40],
    ] as const) {
      expect(
        awardXpDecision({
          gameType: 'dictation_pro',
          completed: true,
          characters: ['常常', '打电话'],
          complexities: [1, complexity],
        }),
      ).toEqual({ setKey: '常常,打电话', setDifficulty: difficulty, xpAwarded: xp })
    }
  })

  it('awards 0 XP and NULL set metadata for an incomplete dictation_pro round (CYJ-105)', () => {
    expect(
      awardXpDecision({
        gameType: 'dictation_pro',
        completed: false,
        characters: ['常常', '打电话'],
        complexities: [1, 3],
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
  })

  it('maps Reading Nook tiers 1–6 onto easy / medium / hard bands (CYJ-127)', () => {
    expect(readingNookDifficultyForTier(1)).toBe('easy')
    expect(readingNookDifficultyForTier(2)).toBe('easy')
    expect(readingNookDifficultyForTier(3)).toBe('medium')
    expect(readingNookDifficultyForTier(4)).toBe('medium')
    expect(readingNookDifficultyForTier(5)).toBe('hard')
    expect(readingNookDifficultyForTier(6)).toBe('hard')
  })

  it('awards 15 / 25 / 40 XP for completed reading_nook rounds by story tier, with the story id as set_key (CYJ-127)', () => {
    const STORY = '11111111-2222-3333-4444-555555555555'
    for (const [tier, difficulty, xp] of [
      [1, 'easy', 15],
      [2, 'easy', 15],
      [3, 'medium', 25],
      [4, 'medium', 25],
      [5, 'hard', 40],
      [6, 'hard', 40],
    ] as const) {
      expect(
        awardXpDecision({
          gameType: 'reading_nook',
          completed: true,
          characters: [],
          complexities: [],
          storyId: STORY,
          storyTier: tier,
        }),
      ).toEqual({ setKey: STORY, setDifficulty: difficulty, xpAwarded: xp })
    }
  })

  it('awards 0 XP and NULL set metadata for an incomplete reading_nook round or a missing story reference (CYJ-127)', () => {
    expect(
      awardXpDecision({
        gameType: 'reading_nook',
        completed: false,
        characters: [],
        complexities: [],
        storyId: '11111111-2222-3333-4444-555555555555',
        storyTier: 5,
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
    // A missing/invalid story reference can never price a real award.
    expect(
      awardXpDecision({ gameType: 'reading_nook', completed: true, characters: [], complexities: [] }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
    expect(
      awardXpDecision({
        gameType: 'reading_nook',
        completed: true,
        characters: [],
        complexities: [],
        storyId: STORY,
        storyTier: 7,
      }),
    ).toEqual({ setKey: null, setDifficulty: null, xpAwarded: 0 })
  })

  it('sumXpAwarded sums xp_awarded rows and rejects malformed or negative rows (never silent undercount)', () => {
    expect(sumXpAwarded([])).toBe(0)
    expect(sumXpAwarded([{ xp_awarded: 15 }, { xp_awarded: 0 }, { xp_awarded: 40 }])).toBe(55)
    expect(sumXpAwarded([{ xp_awarded: 15 }, { xp_awarded: -1 }])).toBeNull()
    expect(sumXpAwarded([{ xp_awarded: '15' }])).toBeNull()
  })
})
