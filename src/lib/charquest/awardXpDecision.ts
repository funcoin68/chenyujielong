/**
 * CYJ-84 server-side CharQuest XP award decision (AC #5). Set difficulty is
 * derived from the mean of the set's chinese_characters.complexity (1–10)
 * using integer sums so float rounding can never misclassify a boundary set.
 */

import type { GameType } from './parseResultBody.ts'

export type SetDifficulty = 'easy' | 'medium' | 'hard'

export const XP_BY_DIFFICULTY: Record<SetDifficulty, number> = {
  easy: 15,
  medium: 25,
  hard: 40,
}

export interface XpAward {
  setKey: string | null
  setDifficulty: SetDifficulty | null
  xpAwarded: number
}

// ',' is collision-free because parseResultBody rejects "( ) , \" and "\\"
// inside characters (single code point + no PostgREST filter delimiters).
export function canonicalSetKey(characters: string[]): string {
  return [...new Set(characters)].sort().join(',')
}

export function difficultyForComplexities(complexities: number[]): SetDifficulty {
  const sum = complexities.reduce((acc, c) => acc + c, 0)
  if (sum <= 3 * complexities.length) return 'easy'
  if (sum <= 6 * complexities.length) return 'medium'
  return 'hard'
}

/**
 * CYJ-100: Word Factory word complexities are 1–3 (word_factory_words CHECK
 * constraint; HSK levels 1–3). The set's highest word complexity maps 1:1 to
 * easy / medium / hard — difficultyForComplexities' 1–10 buckets would price
 * every 1–3 set as easy (15 XP). Callers with an empty list get 0 XP via
 * awardXpDecision's empty-characters guard before reaching here.
 */
export function wordFactoryDifficultyForComplexities(complexities: number[]): SetDifficulty {
  const max = Math.max(...complexities)
  if (max <= 1) return 'easy'
  if (max === 2) return 'medium'
  return 'hard'
}

/**
 * CYJ-127: Reading Nook stories sit on a 1–6 complexity tier (finer gradient
 * than Word Factory's 1–3 so entry-level learners get a genuinely easier
 * on-ramp). Pricing keeps the established 15/25/40 price points with per-band
 * granularity: tiers 1–2 → easy (15 XP), 3–4 → medium (25), 5–6 → hard (40).
 * Tiers are validated by awardXpDecision (integer in 1..6) before reaching
 * here.
 */
export function readingNookDifficultyForTier(tier: number): SetDifficulty {
  if (tier <= 2) return 'easy'
  if (tier <= 4) return 'medium'
  return 'hard'
}

/**
 * Prices a finished round. char_quest and completed word_factory /
 * dictation_pro / pinyin_pop / reading_nook rounds award XP; pinyin_quest and
 * incomplete rounds persist with 0 XP and NULL set metadata. Duplicate
 * detection is enforced atomically by the partial unique index on
 * (user_id, game_enum, set_key) WHERE xp_awarded > 0 — the Edge Function
 * re-inserts with 0 XP on 23505.
 */
export function awardXpDecision(args: {
  gameType: GameType
  completed: boolean
  characters: string[]
  complexities: number[]
  /** CYJ-127 reading_nook: the finished story's id — the first-award set_key
   *  (re-reading a story never double-awards). */
  storyId?: string
  /** CYJ-127 reading_nook: the story's tier (1–6), which drives pricing via
   *  readingNookDifficultyForTier. */
  storyTier?: number
}): XpAward {
  const awardsXp =
    args.gameType === 'char_quest' ||
    ((args.gameType === 'word_factory' ||
      args.gameType === 'dictation_pro' ||
      args.gameType === 'pinyin_pop' ||
      args.gameType === 'reading_nook') &&
      args.completed)
  if (!awardsXp) {
    return { setKey: null, setDifficulty: null, xpAwarded: 0 }
  }
  if (args.gameType === 'reading_nook') {
    // No characters/complexities for a story round — the story id and tier
    // carry the award. A missing/invalid story reference is a 0-XP award,
    // never a thrown pricing error mid-insert.
    if (
      typeof args.storyId !== 'string' ||
      args.storyId.trim().length === 0 ||
      typeof args.storyTier !== 'number' ||
      !Number.isInteger(args.storyTier) ||
      args.storyTier < 1 ||
      args.storyTier > 6
    ) {
      return { setKey: null, setDifficulty: null, xpAwarded: 0 }
    }
    const setDifficulty = readingNookDifficultyForTier(args.storyTier)
    return { setKey: args.storyId, setDifficulty, xpAwarded: XP_BY_DIFFICULTY[setDifficulty] }
  }
  if (args.characters.length === 0) {
    return { setKey: null, setDifficulty: null, xpAwarded: 0 }
  }
  const setDifficulty =
    args.gameType === 'word_factory' || args.gameType === 'dictation_pro'
      ? wordFactoryDifficultyForComplexities(args.complexities)
      : difficultyForComplexities(args.complexities)
  return {
    setKey: canonicalSetKey(args.characters),
    setDifficulty,
    xpAwarded: XP_BY_DIFFICULTY[setDifficulty],
  }
}

/**
 * Sums game_results.xp_awarded rows for GET /progress and the post-save
 * totalXp field. Any malformed/negative row returns null so the transport
 * surfaces a loud 500 instead of reporting a silently undercounted total.
 */
export function sumXpAwarded(rows: readonly { xp_awarded: unknown }[]): number | null {
  let total = 0
  for (const row of rows) {
    if (
      typeof row?.xp_awarded !== 'number' ||
      !Number.isFinite(row.xp_awarded) ||
      row.xp_awarded < 0
    ) {
      return null
    }
    total += row.xp_awarded
  }
  return total
}
