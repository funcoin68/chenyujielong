import { describe, expect, it } from 'vitest'
import { LEVEL_THRESHOLDS, MAX_LEVEL, MAX_XP, learnerLevelForXp } from './learnerLevel.ts'

// CYJ-110: threshold-table curve replacing CYJ-84's linear 100 XP/level.
// Boundaries are asserted at XP just below and exactly at each threshold.

describe('learnerLevelForXp (CYJ-110 threshold curve)', () => {
  it('exports the L2=100 … L10=3840 threshold table', () => {
    expect(LEVEL_THRESHOLDS).toEqual([100, 250, 450, 700, 1200, 1700, 2300, 3000, 3840])
    expect(MAX_LEVEL).toBe(10)
    expect(MAX_XP).toBe(3840)
  })

  it.each([
    { threshold: 100, below: '1.9', at: '2.0', level: 2 },
    { threshold: 250, below: '2.9', at: '3.0', level: 3 },
    { threshold: 450, below: '3.9', at: '4.0', level: 4 },
    { threshold: 700, below: '4.9', at: '5.0', level: 5 },
    { threshold: 1200, below: '5.9', at: '6.0', level: 6 },
    { threshold: 1700, below: '6.9', at: '7.0', level: 7 },
    { threshold: 2300, below: '7.9', at: '8.0', level: 8 },
    { threshold: 3000, below: '8.9', at: '9.0', level: 9 },
    { threshold: 3840, below: '9.9', at: '10.0', level: 10 },
  ])(
    'AC #4: $threshold-1 XP stays level $level-1 ($below); $threshold XP reaches level $level ($at)',
    ({ threshold, below, at, level }) => {
      const under = learnerLevelForXp(threshold - 1)
      expect(under.levelLabel).toBe(below)
      expect(Number(under.levelLabel.split('.')[0])).toBe(level - 1)
      expect(under.isMax).toBe(false)
      const atState = learnerLevelForXp(threshold)
      expect(atState.levelLabel).toBe(at)
      expect(Number(atState.levelLabel.split('.')[0])).toBe(level)
    },
  )

  it.each([
    // XP 0–99 is Level 1 under the new table (no Level 0 exists) — CYJ-110
    // display consequence called out in the proposal.
    { xp: 0, levelLabel: '1.0', barValue: 0, remainingXp: 100, nextLevel: 2, isMax: false },
    { xp: 60, levelLabel: '1.6', barValue: 60, remainingXp: 40, nextLevel: 2, isMax: false },
    { xp: 99, levelLabel: '1.9', barValue: 99, remainingXp: 1, nextLevel: 2, isMax: false },
    { xp: 100, levelLabel: '2.0', barValue: 0, remainingXp: 150, nextLevel: 3, isMax: false },
    { xp: 101, levelLabel: '2.0', barValue: 0, remainingXp: 149, nextLevel: 3, isMax: false },
    { xp: 599, levelLabel: '4.5', barValue: 59, remainingXp: 101, nextLevel: 5, isMax: false },
    { xp: 3840, levelLabel: '10.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
    { xp: 4000, levelLabel: '10.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
    { xp: 9999, levelLabel: '10.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
  ])(
    'XP $xp → level $levelLabel, bar value=$barValue (min 0, max 100), remaining $remainingXp',
    ({ xp, levelLabel, barValue, remainingXp, nextLevel, isMax }) => {
      const state = learnerLevelForXp(xp)
      expect(state.levelLabel).toBe(levelLabel)
      expect(state.barValue).toBe(barValue)
      expect(state.barMin).toBe(0)
      expect(state.barMax).toBe(100)
      expect(state.remainingXp).toBe(remainingXp)
      expect(state.nextLevel).toBe(nextLevel)
      expect(state.isMax).toBe(isMax)
      expect(state.helperText).not.toMatch(/10\.1|11\.0/)
    },
  )

  it('truncates intra-level progress to tenths via integer math (never rounds up)', () => {
    // 167 XP is 44.6% of the 100→250 band; toFixed-style rounding would show '2.5'.
    expect(learnerLevelForXp(167).levelLabel).toBe('2.4')
  })

  it('at 0 XP the helper copy explains completing games or quests earns XP', () => {
    expect(learnerLevelForXp(0).helperText).toContain('Complete games or quests to earn XP')
    expect(learnerLevelForXp(0).helperText).toContain('100 XP to Level 2')
  })

  it('helper copy states the exact XP remaining to the next level', () => {
    expect(learnerLevelForXp(60).helperText).toContain('40 XP to Level 2')
    expect(learnerLevelForXp(99).helperText).toContain('1 XP to Level 2')
    expect(learnerLevelForXp(100).helperText).toContain('150 XP to Level 3')
    expect(learnerLevelForXp(101).helperText).toContain('149 XP to Level 3')
    expect(learnerLevelForXp(599).helperText).toContain('101 XP to Level 5')
    expect(learnerLevelForXp(640).helperText).toContain('60 XP to Level 5')
  })

  it('at and above 3840 XP it reports the capped max-level state', () => {
    expect(learnerLevelForXp(3840).helperText).toContain('Max level reached!')
    expect(learnerLevelForXp(9999).helperText).toContain('Max level reached!')
  })

  it('AC #6: stored XP re-derives from the new table on load — old-cap totals (600/640) are level 4, not max', () => {
    // No migration touches stored XP; these totals rendered '6.0' under the
    // old clamp and must now derive Level 4 from the new thresholds.
    expect(learnerLevelForXp(600).levelLabel).toBe('4.6')
    expect(learnerLevelForXp(600).isMax).toBe(false)
    expect(learnerLevelForXp(640).levelLabel).toBe('4.7')
    expect(learnerLevelForXp(640).isMax).toBe(false)
  })

  it('clamps negative or non-finite XP to 0 rather than rendering a negative level', () => {
    // CYJ-110: the clamped floor renders Level 1.0 (the new table has no Level 0).
    for (const bad of [-50, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(learnerLevelForXp(bad).levelLabel).toBe('1.0')
      expect(learnerLevelForXp(bad).barValue).toBe(0)
    }
  })
})
