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
 * Prices a finished round. Only char_quest awards XP (pinyin_quest /
 * pinyin_pop persist with 0 XP and NULL set metadata). Duplicate detection is
 * enforced atomically by the partial unique index on (user_id, game_enum,
 * set_key) WHERE xp_awarded > 0 — the Edge Function re-inserts with 0 XP on
 * 23505.
 */
export function awardXpDecision(args: {
  gameType: GameType
  characters: string[]
  complexities: number[]
}): XpAward {
  if (args.gameType !== 'char_quest' || args.characters.length === 0) {
    return { setKey: null, setDifficulty: null, xpAwarded: 0 }
  }
  const setDifficulty = difficultyForComplexities(args.complexities)
  return {
    setKey: canonicalSetKey(args.characters),
    setDifficulty,
    xpAwarded: XP_BY_DIFFICULTY[setDifficulty],
  }
}
