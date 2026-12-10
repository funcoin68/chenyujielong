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
 * Prices a finished round. char_quest and completed pinyin_pop rounds award
 * XP; pinyin_quest and incomplete pinyin_pop persist with 0 XP and NULL set
 * metadata. Duplicate detection is enforced atomically by the partial unique
 * index on (user_id, game_enum, set_key) WHERE xp_awarded > 0 — the Edge
 * Function re-inserts with 0 XP on 23505.
 */
export function awardXpDecision(args: {
  gameType: GameType
  completed: boolean
  characters: string[]
  complexities: number[]
}): XpAward {
  const awardsXp =
    args.gameType === 'char_quest' || (args.gameType === 'pinyin_pop' && args.completed)
  if (!awardsXp || args.characters.length === 0) {
    return { setKey: null, setDifficulty: null, xpAwarded: 0 }
  }
  const setDifficulty = difficultyForComplexities(args.complexities)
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
