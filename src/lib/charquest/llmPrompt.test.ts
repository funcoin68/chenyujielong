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
    score: '1/2',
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
      score: `${i}/2`,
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

  it('each session line carries the run’s score alongside the correct/wrong outcomes (CYJ-67 AC #1)', () => {
    const prompt = buildNextSetPrompt(history, 10, pool)
    const line = prompt.split('\n').find((l) => l.startsWith('Session 1: '))
    expect(line).toBeDefined()
    // Score + per-character outcomes all reach the LLM decision.
    expect(line).toContain('score 1/2')
    expect(line).toContain('一 (correct')
    expect(line).toContain('学 (incorrect')
  })

  it('a session with no recorded outcomes still shows its score line', () => {
    const prompt = buildNextSetPrompt([{ sessionId: 's-0', score: '0/0', results: [] }], 10, pool)
    expect(prompt).toContain('Session 1: (no recorded outcomes) — score 0/0')
  })

  it('CYJ-93: states the reinforcement caps and wrong-or-unseen priority when caps are passed', () => {
    const prompt = buildNextSetPrompt(history, 3, pool, { maxCorrect: 1, maxWrong: 2 })
    expect(prompt).toContain('at most 1')
    expect(prompt).toContain('at most 2')
    expect(prompt).toMatch(/wrong or have not seen|wrong last run or have not seen/i)
  })

  it('CYJ-94: pinyin_quest size-10 retake prompt requests an exact 3-correct / 7-incorrect split', () => {
    const prompt = buildNextSetPrompt(history, 10, pool, { maxCorrect: 3, maxWrong: 7 }, 'pinyin_quest')
    expect(prompt).toMatch(/exactly 3 characters they got right in Session 1/)
    expect(prompt).toMatch(/7 they got wrong in Session 1/)
    expect(prompt).toMatch(/unseen/i)

    const charQuestPrompt = buildNextSetPrompt(history, 10, pool, { maxCorrect: 3, maxWrong: 6 }, 'char_quest')
    expect(charQuestPrompt).not.toContain('exactly 3 characters they got right')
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
