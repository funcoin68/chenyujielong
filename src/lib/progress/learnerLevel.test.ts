import { describe, expect, it } from 'vitest'
import { MAX_LEVEL, MAX_XP, XP_PER_LEVEL, learnerLevelForXp } from './learnerLevel.ts'

describe('learnerLevelForXp (CYJ-84 AC #1–#4)', () => {
  it('exports the 100 XP / 6-level progression constants', () => {
    expect(XP_PER_LEVEL).toBe(100)
    expect(MAX_LEVEL).toBe(6)
    expect(MAX_XP).toBe(600)
  })

  it.each([
    { xp: 0, levelLabel: '0.0', barValue: 0, remainingXp: 100, nextLevel: 1, isMax: false },
    { xp: 60, levelLabel: '0.6', barValue: 60, remainingXp: 40, nextLevel: 1, isMax: false },
    { xp: 99, levelLabel: '0.9', barValue: 99, remainingXp: 1, nextLevel: 1, isMax: false },
    { xp: 100, levelLabel: '1.0', barValue: 0, remainingXp: 100, nextLevel: 2, isMax: false },
    { xp: 101, levelLabel: '1.0', barValue: 1, remainingXp: 99, nextLevel: 2, isMax: false },
    { xp: 599, levelLabel: '5.9', barValue: 99, remainingXp: 1, nextLevel: 6, isMax: false },
    { xp: 600, levelLabel: '6.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
    { xp: 640, levelLabel: '6.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
    { xp: 9999, levelLabel: '6.0', barValue: 100, remainingXp: 0, nextLevel: null, isMax: true },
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
      expect(state.helperText).not.toMatch(/6\.1|7\.0/)
    },
  )

  it('AC #1: at 0 XP the helper copy explains completing games or quests earns XP', () => {
    expect(learnerLevelForXp(0).helperText).toContain('Complete games or quests to earn XP')
    expect(learnerLevelForXp(0).helperText).toContain('100 XP to Level 1')
  })

  it('AC #2/#3: helper copy states the exact XP remaining to the next level', () => {
    expect(learnerLevelForXp(60).helperText).toContain('40 XP to Level 1')
    expect(learnerLevelForXp(99).helperText).toContain('1 XP to Level 1')
    expect(learnerLevelForXp(100).helperText).toContain('100 XP to Level 2')
    expect(learnerLevelForXp(101).helperText).toContain('99 XP to Level 2')
    expect(learnerLevelForXp(599).helperText).toContain('1 XP to Level 6')
  })

  it('AC #4: at and above 600 XP it reports the capped max-level state', () => {
    expect(learnerLevelForXp(600).helperText).toContain('Max level reached!')
    expect(learnerLevelForXp(640).helperText).toContain('Max level reached!')
  })

  it('clamps negative or non-finite XP to 0 rather than rendering a negative level', () => {
    for (const bad of [-50, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(learnerLevelForXp(bad).levelLabel).toBe('0.0')
      expect(learnerLevelForXp(bad).barValue).toBe(0)
    }
  })
})
