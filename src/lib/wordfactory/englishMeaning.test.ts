import { describe, it, expect } from 'vitest'
import { hasHanCharacters, isEnglishOnlyMeaning } from './englishMeaning.ts'

describe('HAN_RE / hasHanCharacters (CYJ-101 AC #1, #4)', () => {
  it('detects CJK Ext-A, Unified, and Compatibility ideographs', () => {
    expect(hasHanCharacters('㐀')).toBe(true) // U+3400 Ext-A
    expect(hasHanCharacters('一')).toBe(true) // U+4E00 Unified
    expect(hasHanCharacters('鿿')).toBe(true) // U+9FFF Unified end
    expect(hasHanCharacters('豈')).toBe(true) // U+F900 Compatibility
    expect(hasHanCharacters('﫿')).toBe(true) // U+FAFF Compatibility end
  })

  it('detects astral CJK ideographs without splitting surrogate pairs', () => {
    expect(hasHanCharacters('𠀀')).toBe(true) // U+20000 Ext-B
    expect(hasHanCharacters('𪚥')).toBe(true) // U+2A6A5 Ext-B
    expect(hasHanCharacters('see 比如縣|比如县')).toBe(true)
    expect(hasHanCharacters('erhua variant of 一塊|一块')).toBe(true)
  })

  it('does not flag pure English or non-Han punctuation/diacritics', () => {
    expect(hasHanCharacters('together; with; at the same time (erhua variant)')).toBe(false)
    expect(hasHanCharacters('café; naiïvete — "quoted"')).toBe(false)
    expect(hasHanCharacters('')).toBe(false)
  })
})

describe('isEnglishOnlyMeaning (CYJ-101 AC #3, #4)', () => {
  it('accepts non-empty English-only meanings', () => {
    expect(isEnglishOnlyMeaning('school')).toBe(true)
    expect(isEnglishOnlyMeaning('together; with; at the same time (erhua variant)')).toBe(true)
    expect(isEnglishOnlyMeaning('you\'re welcome; "please come in"')).toBe(true)
  })

  it('rejects empty, whitespace-only, and non-string meanings', () => {
    expect(isEnglishOnlyMeaning('')).toBe(false)
    expect(isEnglishOnlyMeaning('   \n\t')).toBe(false)
    expect(isEnglishOnlyMeaning(null)).toBe(false)
    expect(isEnglishOnlyMeaning(undefined)).toBe(false)
    expect(isEnglishOnlyMeaning(42)).toBe(false)
  })

  it('rejects mixed-language meanings and labels with Han characters', () => {
    expect(isEnglishOnlyMeaning('erhua variant of 一塊|一块')).toBe(false)
    expect(isEnglishOnlyMeaning('variant of 公布')).toBe(false)
    expect(isEnglishOnlyMeaning('to work 幹活')).toBe(false)
    expect(isEnglishOnlyMeaning('astral 𠀀 gloss')).toBe(false)
  })
})
