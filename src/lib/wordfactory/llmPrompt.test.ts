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

  it('caps reinforcement words in the shortlist so unseen words stay reachable', () => {
    const wrong = Array.from({ length: 60 }, (_, i) => `错${String.fromCharCode(0x4e00 + i)}`)
    const unseen = ['学校', '学习']
    const history = wrong.map((word, i) => ({ word, correct: false, answered_at: `2026-12-13T10:${String(i).padStart(2, '0')}:00Z` }))
    const pool = [...wrong, ...unseen].map((word) => ({ word, meaning: 'gloss', candidates: ['校'], complexity: 1 }))
    const prompt = buildNextSetPrompt(history, pool, 10, 2)
    const bankLine = prompt.split('\n').find((l) => l.startsWith('Pick exactly 10'))!
    expect(bankLine).toContain('学校 (gloss, complexity 1)')
    expect(bankLine).toContain('学习 (gloss, complexity 1)')
    expect(bankLine.match(/错[㐀-鿿] \(gloss, complexity 1\)/g)).toHaveLength(20)
  })
})
