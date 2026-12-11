import { describe, it, expect } from 'vitest'
import { buildQuestionGenerationPrompt, parseGeneratedQuestions } from './questionGeneration.ts'

describe('buildQuestionGenerationPrompt (CYJ-94 AC #5)', () => {
  it('states the needed count, target complexity, and existing characters to avoid', () => {
    const prompt = buildQuestionGenerationPrompt(['一', '二', '三'], 7, 1)
    expect(prompt).toContain('7')
    expect(prompt).toContain('complexity 1')
    expect(prompt).toContain('一')
    expect(prompt).toContain('二')
    expect(prompt).toContain('三')
    expect(prompt).toMatch(/JSON array/)
  })
})

describe('parseGeneratedQuestions (CYJ-94 AC #5)', () => {
  const valid = [
    { character: '四', pinyin: ['sì'], complexity: 1 },
    { character: '五', pinyin: ['wǔ'], complexity: 1 },
    { character: '六', pinyin: ['liù'], complexity: 1 },
  ]

  it('accepts valid JSON rows up to the requested count', () => {
    expect(parseGeneratedQuestions(JSON.stringify(valid), new Set(), 2, 1)).toEqual(valid.slice(0, 2))
    expect(parseGeneratedQuestions(JSON.stringify(valid), new Set(), 5, 1)).toEqual(valid)
  })

  it('rejects prose-wrapped JSON, non-arrays, and malformed JSON', () => {
    expect(parseGeneratedQuestions(`Here you go: ${JSON.stringify(valid)}`, new Set(), 3, 1)).toBeNull()
    expect(parseGeneratedQuestions('{"questions":[]}', new Set(), 3, 1)).toBeNull()
    expect(parseGeneratedQuestions('not json', new Set(), 3, 1)).toBeNull()
  })

  it('rejects multi-character entries, empty/non-string pinyin, and out-of-range complexity', () => {
    const badRows = [
      { ...valid[0], character: '四五六' },
      { ...valid[0], pinyin: [] },
      { ...valid[0], pinyin: [''] },
      { ...valid[0], pinyin: [1] },
      { ...valid[0], complexity: 0 },
      { ...valid[0], complexity: 11 },
      { ...valid[0], complexity: 1.5 },
    ]
    for (const row of badRows) {
      expect(parseGeneratedQuestions(JSON.stringify([row]), new Set(), 3, 1)).toBeNull()
    }
  })

  it('rejects complexity-2 rows when first-time complexity 1 is required, and dedupes known/duplicate characters', () => {
    expect(
      parseGeneratedQuestions(JSON.stringify([{ ...valid[0], complexity: 2 }]), new Set(), 1, 1),
    ).toBeNull()
    const mixed = [valid[0], { ...valid[0] }, { ...valid[1] }, valid[2]]
    expect(parseGeneratedQuestions(JSON.stringify(mixed), new Set(['六']), 3, 1)).toEqual(valid.slice(0, 2))
  })
})
