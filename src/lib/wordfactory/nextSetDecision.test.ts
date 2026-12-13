import { describe, it, expect } from 'vitest'
import { nextSetDecision, wordHistoryPath } from './nextSetDecision.ts'
import type { WordAnswerHistoryRow, WordFactoryWordRow } from './nextSetDecision.ts'

const mkWord = (word: string, complexity: number): WordFactoryWordRow => ({
  word,
  meaning: `meaning-${word}`,
  candidates: [word[1], '的', '是', '在'],
  complexity,
})
// Complexity 1: w01..w20, complexity 2: w21..w40, complexity 3: w41..w60.
const pool = [
  ...Array.from({ length: 20 }, (_, i) => mkWord(`词${String(i + 1).padStart(2, '0')}`, 1)),
  ...Array.from({ length: 20 }, (_, i) => mkWord(`词${String(i + 21).padStart(2, '0')}`, 2)),
  ...Array.from({ length: 20 }, (_, i) => mkWord(`词${String(i + 41).padStart(2, '0')}`, 3)),
]
const answer = (word: string, correct: boolean, day: number): WordAnswerHistoryRow => ({
  word,
  correct,
  answered_at: `2026-12-${String(day).padStart(2, '0')}T12:00:00.000Z`,
})

describe('CYJ-99 Word Factory next-set selection (AC #3, #4, #5, #6)', () => {
  it('first-time learner gets 10 unique complexity-1 words without an LLM call', () => {
    const d = nextSetDecision({ history: [], pool, eligibleComplexities: [1] })
    expect(d.status).toBe(200)
    expect(d.body.fallback).toBe(false)
    expect(d.body.questions).toHaveLength(10)
    expect(new Set(d.body.questions.map((q) => q.word)).size).toBe(10)
    expect(d.body.questions.every((q) => pool.find((p) => p.word === q.word)!.complexity === 1)).toBe(true)
  })

  it('returns exactly 2 latest-incorrect + 8 unseen eligible words (never complexity 2/3 at XP<100)', () => {
    // w01 wrong-then-right (NOT reinforcement); w02 right-then-wrong; w03 wrong latest.
    const history = [answer('词01', true, 5), answer('词02', false, 4), answer('词01', false, 1), answer('词03', false, 2)]
    const llm = ['词02', '词03', ...pool.slice(3, 11).map((w) => w.word)]
    const d = nextSetDecision({ history, pool, eligibleComplexities: [1], llmOutput: llm })
    expect(d.body.fallback).toBe(false)
    const words = d.body.questions.map((q) => q.word)
    expect(words).toEqual(llm)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words).not.toContain('词01')
    expect(words.filter((w) => w === '词02' || w === '词03')).toHaveLength(2)
  })

  it('rejects LLM over-cap, duplicate, unknown, or ineligible picks to the deterministic fallback', () => {
    const history = [answer('词02', false, 2), answer('词03', false, 1)]
    const unseen = pool.slice(3, 11).map((w) => w.word)
    for (const bad of [
      ['词02', '词03', '词04', ...unseen.slice(0, 7)], // 3 reinforcement (over cap)
      ['词02', '词02', ...unseen], // duplicate
      ['词99', '词02', ...unseen], // unknown
      ['词02', '词03', ...unseen.slice(0, 7), '词21'], // complexity 2 above eligibility
    ]) {
      const d = nextSetDecision({ history, pool, eligibleComplexities: [1], llmOutput: bad })
      expect(d.body.fallback).toBe(true)
      expect(d.body.questions).toHaveLength(10)
      expect(new Set(d.body.questions.map((q) => q.word)).size).toBe(10)
      expect(d.body.questions.slice(0, 2).map((q) => q.word)).toEqual(['词03', '词02'])
    }
  })

  it('refills short unseen/reinforcement pools from least-recently-seen eligible words', () => {
    // 2 wrong + 6 unseen + 4 correct-seen = 12 eligible words → 2 + 6 + 2 least-recently-seen = 10.
    const history = [
      answer('词01', false, 3),
      answer('词02', false, 1),
      answer('词09', true, 1), // oldest seen → refilled first
      answer('词10', true, 2),
      answer('词11', true, 4),
      answer('词12', true, 5),
    ]
    const d = nextSetDecision({ history, pool, eligibleComplexities: [1] })
    const words = d.body.questions.map((q) => q.word)
    expect(d.body.fallback).toBe(true)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words.slice(0, 2)).toEqual(['词02', '词01'])
    expect(words).toContain('词09')
    expect(words).toContain('词10')
    expect(words).not.toContain('词11')
  })

  it('returns only available eligible words when fewer than 10 exist, never crossing complexity', () => {
    const shortPool = [pool[0], pool[1], pool[20]] // 2 at complexity 1, 1 at complexity 2
    const d = nextSetDecision({ history: [], pool: shortPool, eligibleComplexities: [1] })
    expect(d.body.questions.map((q) => q.word)).toEqual([pool[0].word, pool[1].word])
  })

  it('every returned row satisfies buildWordFactoryRun invariants and history path is user-scoped', () => {
    const d = nextSetDecision({ history: [], pool, eligibleComplexities: [1, 2] })
    for (const q of d.body.questions) {
      const chars = Array.from(q.word)
      expect(chars.length).toBeGreaterThanOrEqual(2)
      expect(q.meaning.trim()).not.toBe('')
      expect(chars.slice(1).every((c) => q.candidates.includes(c))).toBe(true)
      expect(q.candidates.some((c) => !chars.includes(c))).toBe(true)
    }
    expect(wordHistoryPath('user-1')).toContain('user_id=eq.user-1')
    expect(wordHistoryPath('user-1')).toContain('order=answered_at.desc')
  })
})
