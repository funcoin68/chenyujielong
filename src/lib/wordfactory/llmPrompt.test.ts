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

  it('includes recent outcomes, names the exact sampled reinforcement words, and states the 4-word target', () => {
    const prompt = buildNextSetPrompt(
      [{ word: '学校', correct: false, answered_at: '2026-12-13T10:00:00Z' }],
      [
        { word: '学校', meaning: 'school', candidates: ['校'], complexity: 1 },
        { word: '学习', meaning: 'learn', candidates: ['习'], complexity: 1 },
      ],
      10,
      ['学校', '学习'],
    )
    expect(prompt).toContain('学校 (school): incorrect')
    expect(prompt).toContain('学校')
    expect(prompt).toContain('学习')
    expect(prompt).toContain('Include these 2 reinforcement words')
    expect(prompt).toContain('JSON array of exactly 10 Chinese word strings')
  })

  it('caps the non-reinforcement shortlist at 60 words, excludes reinforcement words, and keeps unseen words reachable', () => {
    const wrong = Array.from({ length: 60 }, (_, i) => `错${String.fromCharCode(0x4e00 + i)}`)
    const unseen = ['学校', '学习']
    const history = wrong.map((word, i) => ({ word, correct: false, answered_at: `2026-12-13T10:${String(i).padStart(2, '0')}:00Z` }))
    const pool = [...wrong, ...unseen].map((word) => ({ word, meaning: 'gloss', candidates: ['校'], complexity: 1 }))
    const sampled = wrong.slice(0, 4)
    const prompt = buildNextSetPrompt(history, pool, 10, sampled)
    expect(prompt).toContain(`Include these 4 reinforcement words: ${sampled.join(', ')}`)
    const bankLine = prompt.split('\n').find((l) => l.startsWith('Choose the remaining 6 words'))!
    expect(bankLine).toContain('学校 (gloss, complexity 1)')
    expect(bankLine).toContain('学习 (gloss, complexity 1)')
    for (const word of sampled) expect(bankLine).not.toContain(word)
    expect(bankLine.match(/错[㐀-鿿] \(gloss, complexity 1\)/g)).toHaveLength(56)
    expect(bankLine.match(/\(gloss, complexity 1\)/g)).toHaveLength(58)
  })
})
