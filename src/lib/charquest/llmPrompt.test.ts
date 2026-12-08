import { describe, it, expect } from 'vitest'
import { buildNextSetPrompt, parseLlmCharacterList } from './llmPrompt.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { SessionHistoryEntry } from './nextSetDecision.ts'

const pool: CharacterPoolRow[] = [
  { character: '一', pinyin: ['yī'], complexity: 1 },
  { character: '学', pinyin: ['xué'], complexity: 4 },
]

const history: SessionHistoryEntry[] = [
  {
    sessionId: 's-1',
    results: [
      { character: '一', correct: true },
      { character: '学', correct: false },
    ],
  },
]

describe('buildNextSetPrompt (CYJ-41)', () => {
  it('includes each session’s per-character outcomes with complexity', () => {
    const prompt = buildNextSetPrompt(history, 10, pool)
    expect(prompt).toContain('一')
    expect(prompt).toContain('学')
    expect(prompt).toMatch(/correct/i)
    expect(prompt).toContain('10')
  })

  it('asks for exactly `size` characters as a JSON array', () => {
    const prompt = buildNextSetPrompt(history, 7, pool)
    expect(prompt).toContain('7')
    expect(prompt).toMatch(/JSON array/)
  })

  it('a 5-session history produces exactly 5 session lines in the prompt (CYJ-45 AC #4)', () => {
    const five: SessionHistoryEntry[] = ['s-1', 's-2', 's-3', 's-4', 's-5'].map((id, i) => ({
      sessionId: id,
      results: [
        { character: '一', correct: i % 2 === 0 },
        { character: '学', correct: i % 2 === 1 },
      ],
    }))
    const prompt = buildNextSetPrompt(five, 10, pool)
    const sessionLines = prompt.split('\n').filter((line) => /^Session \d+: /.test(line))
    expect(sessionLines).toHaveLength(5)
    expect(sessionLines[0]).toMatch(/^Session 1: /)
    expect(sessionLines[4]).toMatch(/^Session 5: /)
    for (const line of sessionLines) {
      expect(line).toContain('一')
      expect(line).toContain('学')
    }
  })
})

describe('parseLlmCharacterList (CYJ-41)', () => {
  it('accepts a valid JSON array of single characters', () => {
    expect(parseLlmCharacterList('["一","二","三"]')).toEqual(['一', '二', '三'])
  })

  it('rejects non-JSON text', () => {
    expect(parseLlmCharacterList('here are some characters: 一二三')).toBeNull()
  })

  it('rejects JSON with prose around it (strict)', () => {
    expect(parseLlmCharacterList('Sure! ["一","二"]')).toBeNull()
    expect(parseLlmCharacterList('["一","二"] hope this helps')).toBeNull()
  })

  it('rejects a JSON object instead of an array', () => {
    expect(parseLlmCharacterList('{"characters":["一"]}')).toBeNull()
  })

  it('rejects multi-character entries', () => {
    expect(parseLlmCharacterList('["一二三"]')).toBeNull()
    expect(parseLlmCharacterList('["一","ab"]')).toBeNull()
  })

  it('rejects non-string entries and empty strings', () => {
    expect(parseLlmCharacterList('["一",2]')).toBeNull()
    expect(parseLlmCharacterList('["一",""]')).toBeNull()
    expect(parseLlmCharacterList('[null]')).toBeNull()
  })

  it('rejects a bare string', () => {
    expect(parseLlmCharacterList('"一"')).toBeNull()
  })
})
