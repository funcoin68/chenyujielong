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
