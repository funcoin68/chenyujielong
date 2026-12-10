/**
 * CYJ-84 learner level math (AC #1–#4). Pure and shared verbatim between
 * Vitest and Deno Edge Functions (explicit .ts extensions). XP is clamped to
 * [0, MAX_XP] BEFORE formatting so >600 XP can never render 6.1 or 7.0.
 */

export const XP_PER_LEVEL = 100
export const MAX_LEVEL = 6
export const MAX_XP = XP_PER_LEVEL * MAX_LEVEL

export interface LearnerLevelState {
  /** XP clamped to [0, MAX_XP]. */
  totalXp: number
  /** One-decimal level label, e.g. '0.0' … '6.0'. */
  levelLabel: string
  barMin: 0
  barMax: 100
  /** XP within the current level (100 at the 6.0 cap so the bar reads full). */
  barValue: number
  /** XP remaining to the next whole level (0 at the cap). */
  remainingXp: number
  nextLevel: number | null
  isMax: boolean
  helperText: string
}

export function learnerLevelForXp(totalXp: number): LearnerLevelState {
  const clamped = Number.isFinite(totalXp)
    ? Math.min(MAX_XP, Math.max(0, Math.round(totalXp)))
    : 0
  const isMax = clamped >= MAX_XP
  const level = Math.floor(clamped / XP_PER_LEVEL)
  const barValue = isMax ? XP_PER_LEVEL : clamped % XP_PER_LEVEL
  // Truncate to tenths via integer math: (0.99).toFixed(1) would round 99 XP
  // up to '1.0' and (5.99).toFixed(1) would show '6.0' a level early.
  const levelLabel = `${level}.${Math.floor((clamped % XP_PER_LEVEL) / 10)}`
  const nextLevel = isMax ? null : level + 1
  const remainingXp = isMax ? 0 : (level + 1) * XP_PER_LEVEL - clamped

  let helperText: string
  if (isMax) {
    helperText = 'Max level reached!'
  } else if (clamped === 0) {
    helperText = `Complete games or quests to earn XP · ${remainingXp} XP to Level ${nextLevel}`
  } else {
    helperText = `${remainingXp} XP to Level ${nextLevel}`
  }

  return {
    totalXp: clamped,
    levelLabel,
    barMin: 0,
    barMax: 100,
    barValue,
    remainingXp,
    nextLevel,
    isMax,
    helperText,
  }
}
