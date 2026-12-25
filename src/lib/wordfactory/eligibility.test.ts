import { describe, it, expect } from 'vitest'
import { eligibleComplexitiesForXp } from './eligibility.ts'

describe('CYJ-99 Word Factory eligibility (AC #3, #5)', () => {
  it('maps learner XP to eligible complexity levels without crossing progress', () => {
    // CYJ-110: the new curve has no Level 0 (0–99 XP is Level 1) and Level 3
    // starts at 250 XP, so the old 'level 0 → [1]' band disappears: 0–249 XP
    // draws [1, 2], 250+ draws [1, 2, 3].
    expect(eligibleComplexitiesForXp(0)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(99)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(100)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(249)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(250)).toEqual([1, 2, 3])
    expect(eligibleComplexitiesForXp(600)).toEqual([1, 2, 3])
  })
})
