import { describe, it, expect } from 'vitest'
import { buildNextSetPrompt, parseLlmWordList } from './llmPrompt.ts'

describe('CYJ-99 Word Factory LLM prompt + strict parser', () => {
  it('parses only a bare JSON array of multi-character CJK words', () => {
    expect(parseLlmWordList(' ["学校", "学习"] ')).toEqual(['学校', '学习'])
    expect(parseLlmWordList('Here are words: ["学校"]')).toBeNull()
    expect(parseLlmWordList('{"words":["学校"]}')).toBeNull()
    expect(parseLlmWordList('["学"]')).toBeNull()
    expect(parseLlmWordList('["学校a"]')).toBeNull()
    expect(parseLlmWordList('not json')).toBeNull()
  })

  it('includes recent outcomes, eligible shortlist, and the exact reinforcement target', () => {
    const prompt = buildNextSetPrompt(
      [{ word: '学校', correct: false, answered_at: '2026-12-13T10:00:00Z' }],
      [{ word: '学校', meaning: 'school', candidates: ['校'], complexity: 1 }],
      10,
      2,
    )
    expect(prompt).toContain('学校 (school): incorrect')
    expect(prompt).toContain('exactly 2 of the words they got wrong')
    expect(prompt).toContain('JSON array of exactly 10 Chinese word strings')
  })
})
