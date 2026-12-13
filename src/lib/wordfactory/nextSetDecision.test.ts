import { describe, it, expect } from 'vitest'
import { nextSetDecision, wordHistoryPath } from './nextSetDecision.ts'
import type { WordAnswerHistoryRow, WordFactoryWordRow } from './nextSetDecision.ts'

const mkWord = (word: string, complexity: number): WordFactoryWordRow => ({
  word,
  meaning: `meaning-${word}`,
  candidates: [word[1], '的', '是', '在'],
  complexity,
})
const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
// Pure 2-char CJK words: complexity 1 = 学一..学十, 习一..习十; level 2 = 玩/乐; level 3 = 思/考.
const pool = [
  ...NUMS.map((n) => mkWord(`学${n}`, 1)),
  ...NUMS.map((n) => mkWord(`习${n}`, 1)),
  ...NUMS.map((n) => mkWord(`玩${n}`, 2)),
  ...NUMS.map((n) => mkWord(`乐${n}`, 2)),
  ...NUMS.map((n) => mkWord(`思${n}`, 3)),
  ...NUMS.map((n) => mkWord(`考${n}`, 3)),
]
const w = (n: number) => pool[n - 1].word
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
    // 学一 wrong-then-right (NOT reinforcement); 学二 right-then-wrong; 学三 wrong latest.
    const history = [answer(w(1), true, 5), answer(w(2), false, 4), answer(w(1), false, 1), answer(w(3), false, 2)]
    const llm = [w(2), w(3), ...pool.slice(3, 11).map((x) => x.word)]
    const d = nextSetDecision({ history, pool, eligibleComplexities: [1], llmOutput: llm })
    expect(d.body.fallback).toBe(false)
    const words = d.body.questions.map((q) => q.word)
    expect(words).toEqual(llm)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words).not.toContain(w(1))
    expect(words.filter((x) => x === w(2) || x === w(3))).toHaveLength(2)
  })

  it('rejects LLM over-cap, duplicate, unknown, or ineligible picks to the deterministic fallback', () => {
    const history = [answer(w(2), false, 2), answer(w(3), false, 1)]
    const unseen = pool.slice(3, 11).map((x) => x.word)
    for (const bad of [
      [w(2), w(3), w(4), ...unseen.slice(0, 7)], // 3 reinforcement (over cap)
      [w(2), w(2), ...unseen], // duplicate
      ['未知词', w(2), ...unseen], // unknown
      [w(2), w(3), ...unseen.slice(0, 7), w(21)], // complexity 2 above eligibility
    ]) {
      const d = nextSetDecision({ history, pool, eligibleComplexities: [1], llmOutput: bad })
      expect(d.body.fallback).toBe(true)
      expect(d.body.questions).toHaveLength(10)
      expect(new Set(d.body.questions.map((q) => q.word)).size).toBe(10)
      expect(d.body.questions.slice(0, 2).map((q) => q.word)).toEqual([w(3), w(2)])
    }
  })

  it('refills short unseen/reinforcement pools from least-recently-seen eligible words', () => {
    // 12-word pool: 2 wrong + 6 unseen + 4 correct-seen = 12 → 2 + 6 + 2 least-recently-seen = 10.
    const history = [
      answer(w(1), false, 3),
      answer(w(2), false, 1),
      answer(w(9), true, 1), // oldest seen → refilled first
      answer(w(10), true, 2),
      answer(w(11), true, 4),
      answer(w(12), true, 5),
    ]
    const d = nextSetDecision({ history, pool: pool.slice(0, 12), eligibleComplexities: [1] })
    const words = d.body.questions.map((q) => q.word)
    expect(d.body.fallback).toBe(true)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words.slice(0, 2)).toEqual([w(2), w(1)])
    expect(words).toContain(w(9))
    expect(words).toContain(w(10))
    expect(words).not.toContain(w(11))
  })

  it('returns only available eligible words when fewer than 10 exist, never crossing complexity', () => {
    const shortPool = [pool[0], pool[1], pool[20]] // 2 at complexity 1, 1 at complexity 2
    const d = nextSetDecision({ history: [], pool: shortPool, eligibleComplexities: [1] })
    expect(d.body.questions.map((q) => q.word)).toEqual([w(1), w(2)])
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
