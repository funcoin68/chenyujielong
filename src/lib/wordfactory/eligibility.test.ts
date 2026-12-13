import { describe, it, expect } from 'vitest'
import { eligibleComplexitiesForXp } from './eligibility.ts'

describe('CYJ-99 Word Factory eligibility (AC #3, #5)', () => {
  it('maps learner XP to eligible complexity levels without crossing progress', () => {
    expect(eligibleComplexitiesForXp(0)).toEqual([1])
    expect(eligibleComplexitiesForXp(99)).toEqual([1])
    expect(eligibleComplexitiesForXp(100)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(299)).toEqual([1, 2])
    expect(eligibleComplexitiesForXp(300)).toEqual([1, 2, 3])
    expect(eligibleComplexitiesForXp(600)).toEqual([1, 2, 3])
  })
})
