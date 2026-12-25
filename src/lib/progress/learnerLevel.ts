/**
 * CYJ-110 learner level math: threshold-table curve L2=100 … L10=3840,
 * replacing CYJ-84's linear 100 XP/level. Pure and shared verbatim between
 * Vitest and Deno Edge Functions (explicit .ts extensions). XP is clamped to
 * [0, MAX_XP] BEFORE formatting; stored XP is never rewritten — a learner's
 * level re-derives from the threshold table on next load (AC #6, no migration).
 */

// Thresholds for levels 2–10: level = 1 + count(thresholds reached).
export const LEVEL_THRESHOLDS = [100, 250, 450, 700, 1200, 1700, 2300, 3000, 3840] as const
export const MAX_LEVEL = 10
export const MAX_XP = LEVEL_THRESHOLDS[LEVEL_THRESHOLDS.length - 1]

export interface LearnerLevelState {
  /** XP clamped to [0, MAX_XP]. */
  totalXp: number
  /** One-decimal level label, e.g. '1.0' … '10.0'. */
  levelLabel: string
  barMin: 0
  barMax: 100
  /** Percent progress within the current level (100 at the 10.0 cap so the bar reads full). */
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
  let level = 1
  for (const threshold of LEVEL_THRESHOLDS) {
    if (clamped >= threshold) level += 1
  }
  // Band edges: Level 1 spans 0–99; level L (2–9) spans threshold[L-2]–
  // threshold[L-1]; Level 10 ends at MAX_XP.
  const lo = level === 1 ? 0 : LEVEL_THRESHOLDS[level - 2]
  const hi = isMax ? MAX_XP : LEVEL_THRESHOLDS[level - 1]
  // Truncate to tenths via integer math: (0.99).toFixed(1) would round 99 XP
  // up to '1.0' and intra-band fractions would show the next level early
  // (CYJ-84 bugfix intent preserved).
  const frac = isMax ? 100 : Math.floor((100 * (clamped - lo)) / (hi - lo))
  const levelLabel = isMax ? `${level}.0` : `${level}.${Math.floor(frac / 10)}`
  const nextLevel = isMax ? null : level + 1
  const remainingXp = isMax ? 0 : hi - clamped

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
    barValue: frac,
    remainingXp,
    nextLevel,
    isMax,
    helperText,
  }
}
