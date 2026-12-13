import { describe, it, expect } from 'vitest'
import { eligibleComplexitiesForXp, sumLearnerXp } from './eligibility.ts'

describe('CYJ-99 Word Factory eligibility (AC #3, #5)', () => {
  it('maps learner XP to eligible complexity levels without crossing progress', () => {
    expect(eligibleComplexitiesForXp(0)).toEqual([1])
    expect(eligibleComplexitiesForXp(99)).toEqual([1])
    expect(eligibleComplexitiesForXp(100)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(299)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(300)).toEqual([1, 2, 3])
    expect(eligibleComplexitiesForXp(600)).toEqual([1, 2, 3])
  })

  it('sums valid xp_awarded rows and rejects malformed rows loudly (null)', () => {
    expect(sumLearnerXp([{ xp_awarded: 40 }, { xp_awarded: 60 }])).toBe(100)
    expect(sumLearnerXp([])).toBe(0)
    expect(sumLearnerXp([{ xp_awarded: 40 }, { xp_awarded: -1 }])).toBeNull()
    expect(sumLearnerXp([{ xp_awarded: '40' }])).toBeNull()
    expect(sumLearnerXp([{ xp_awarded: Number.NaN }])).toBeNull()
  })
})
