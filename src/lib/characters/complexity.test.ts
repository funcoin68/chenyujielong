import { describe, it, expect } from 'vitest'
import { complexityFromStrokes } from './complexity.ts'

describe('complexityFromStrokes', () => {
  it('maps 1 stroke to complexity 1', () => {
    expect(complexityFromStrokes(1)).toBe(1)
  })

  it('maps 16 strokes (龍) to complexity 6', () => {
    expect(complexityFromStrokes(16)).toBe(6)
  })

  it('maps exactly 3 strokes to complexity 1', () => {
    expect(complexityFromStrokes(3)).toBe(1)
  })

  it('caps complexity at 10 for very high stroke counts', () => {
    expect(complexityFromStrokes(30)).toBe(10)
  })

  it('rejects non-positive or non-integer stroke counts', () => {
    expect(() => complexityFromStrokes(0)).toThrow()
    expect(() => complexityFromStrokes(-2)).toThrow()
    expect(() => complexityFromStrokes(2.5)).toThrow()
  })
})
