import { describe, it, expect } from 'vitest'
import {
  nextSetDecision,
  selectWordFactoryReinforcement,
  wordHistoryPath,
} from './nextSetDecision.ts'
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

  it('returns exactly 4 reinforcement + 6 unseen eligible words (never complexity 2/3 at XP<100)', () => {
    // 学一 wrong-then-right (NOT missed); 学二..学五 latest-missed.
    const history = [
      answer(w(1), true, 5),
      ...[2, 3, 4, 5].map((n) => answer(w(n), false, n)),
      answer(w(1), false, 1),
    ]
    const reinforcementPool = selectWordFactoryReinforcement({
      history,
      pool,
      eligibleComplexities: [1],
      rand: () => 0,
    }).map((r) => r.word)
    const llm = [...reinforcementPool, ...pool.slice(5, 11).map((x) => x.word)]
    const d = nextSetDecision({
      history,
      pool,
      eligibleComplexities: [1],
      llmOutput: llm,
      reinforcementPool: reinforcementPool.map((word) => pool.find((p) => p.word === word)!),
    })
    expect(d.body.fallback).toBe(false)
    const words = d.body.questions.map((q) => q.word)
    expect(words).toEqual(llm)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words).not.toContain(w(1))
    expect(words.filter((x) => reinforcementPool.includes(x))).toHaveLength(4)
  })

  it('rejects LLM wrong-reinforcement, over-cap, duplicate, unknown, or ineligible picks to the deterministic fallback', () => {
    const missed = [2, 3, 4, 5]
    const history = missed.map((n) => answer(w(n), false, n))
    const reinforcementPool = [2, 3, 4, 5].map((n) => pool[n - 1])
    const unseen = pool.slice(5, 11).map((x) => x.word)
    for (const bad of [
      [w(2), w(3), w(4), w(6), ...unseen.slice(0, 6)], // wrong 4th reinforcement word
      [w(2), w(3), w(4), w(5), w(6), ...unseen.slice(0, 5)], // 5 reinforcement (over cap)
      [w(2), w(2), w(3), w(4), ...unseen], // duplicate
      ['未知词', w(2), w(3), w(4), ...unseen], // unknown
      [w(2), w(3), w(4), w(5), ...unseen.slice(0, 5), w(21)], // complexity 2 above eligibility
    ]) {
      const d = nextSetDecision({ history, pool, eligibleComplexities: [1], llmOutput: bad, reinforcementPool })
      expect(d.body.fallback).toBe(true)
      expect(d.body.questions).toHaveLength(10)
      expect(new Set(d.body.questions.map((q) => q.word)).size).toBe(10)
      expect(new Set(d.body.questions.slice(0, 4).map((q) => q.word))).toEqual(
        new Set([w(2), w(3), w(4), w(5)]),
      )
    }
  })

  it('refills short unseen pools from least-recently-seen unpicked eligible words without duplicating reinforcement', () => {
    // 12-word pool: 4 wrong + 4 unseen + 4 correct-seen = 12 → 4 + 4 unseen + 2 least-recently-seen = 10.
    const history = [
      ...[1, 2, 3, 4].map((n) => answer(w(n), false, n)),
      answer(w(9), true, 1), // oldest correct → refilled first
      answer(w(10), true, 2), // second-oldest correct → refilled second
      answer(w(11), true, 4),
      answer(w(12), true, 5),
    ]
    const reinforcementPool = [1, 2, 3, 4].map((n) => pool[n - 1])
    const d = nextSetDecision({ history, pool: pool.slice(0, 12), eligibleComplexities: [1], reinforcementPool })
    const words = d.body.questions.map((q) => q.word)
    expect(d.body.fallback).toBe(true)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words.slice(0, 4)).toEqual([w(1), w(2), w(3), w(4)])
    expect(new Set(words.slice(4, 8))).toEqual(new Set([w(5), w(6), w(7), w(8)]))
    expect(words.slice(8)).toEqual([w(9), w(10)])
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

describe('CYJ-102 Word Factory 4-word reinforcement mix', () => {
  it('samples exactly 4 distinct missed words and no correct-pool words when >=4 eligible missed exist', () => {
    const history = [
      ...[1, 2, 3, 4, 5, 6].map((n) => answer(w(n), false, n)),
      ...[7, 8, 9].map((n) => answer(w(n), true, n)),
    ]
    const picked = selectWordFactoryReinforcement({
      history,
      pool,
      eligibleComplexities: [1],
      rand: () => 0,
    }).map((r) => r.word)
    expect(picked).toHaveLength(4)
    expect(new Set(picked).size).toBe(4)
    expect(picked.every((word) => [1, 2, 3, 4, 5, 6].some((n) => w(n) === word))).toBe(true)
    expect(picked).not.toEqual([w(1), w(2), w(3), w(4)]) // actually sampled, not first-N

    const d = nextSetDecision({ history, pool, eligibleComplexities: [1], rand: () => 0 })
    const words = d.body.questions.map((q) => q.word)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(words.slice(0, 4)).toEqual(picked)
    const seenBefore = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9].map(w))
    const unseenPicks = words.slice(4)
    expect(unseenPicks).toHaveLength(6)
    expect(unseenPicks.every((word) => !seenBefore.has(word))).toBe(true)
  })

  it('includes all missed words then randomly sampled correct words to reach 4 reinforcement + 6 unseen', () => {
    const history = [
      answer(w(1), false, 1),
      answer(w(2), false, 2),
      ...[3, 4, 5, 6, 7].map((n) => answer(w(n), true, n)),
    ]
    const d = nextSetDecision({ history, pool, eligibleComplexities: [1], rand: () => 0 })
    const words = d.body.questions.map((q) => q.word)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(new Set(words.slice(0, 2))).toEqual(new Set([w(1), w(2)]))
    // correctSeen recency-desc = [w7..w3]; rand=0 Fisher-Yates -> [w6, w5, w4, w3, w7]; slice(0,2) = [w6, w5].
    expect(words.slice(2, 4)).toEqual([w(6), w(5)])
    expect(words.slice(4)).toHaveLength(6)
    expect(words.slice(4).every((word) => ![1, 2, 3, 4, 5, 6, 7].some((n) => w(n) === word))).toBe(true)
  })

  it('includes all eligible seen words when total seen history is fewer than 4, plus unseen fill', () => {
    const history = [
      answer(w(1), false, 1),
      answer(w(2), false, 2),
      answer(w(3), true, 3),
    ]
    const d = nextSetDecision({ history, pool, eligibleComplexities: [1], rand: () => 0 })
    const words = d.body.questions.map((q) => q.word)
    expect(words).toHaveLength(10)
    expect(new Set(words).size).toBe(10)
    expect(new Set(words.slice(0, 3))).toEqual(new Set([w(1), w(2), w(3)]))
    expect(words.slice(3)).toHaveLength(7)
  })

  it('ignores ineligible missed/correct history rows and duplicate history rows when sampling', () => {
    const history = [
      answer(w(21), false, 5), // complexity 2 — ineligible
      answer(w(2), false, 4),
      answer(w(3), false, 3),
      answer(w(4), false, 2),
      answer(w(5), false, 1),
      answer(w(2), true, 1), // older correct for w2 — latest is missed
    ]
    const picked = selectWordFactoryReinforcement({
      history,
      pool,
      eligibleComplexities: [1],
      rand: () => 0,
    }).map((r) => r.word)
    expect(picked).toHaveLength(4)
    expect(picked).not.toContain(w(21))
    expect(new Set(picked)).toEqual(new Set([w(2), w(3), w(4), w(5)]))
  })
})
