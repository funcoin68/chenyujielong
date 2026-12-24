// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  READING_NOOK_QUESTIONS_PER_SET,
  READING_NOOK_SET_COUNT,
  READING_NOOK_SETS,
  pickReadingSet,
  type ReadingSet,
} from './readingNook'

describe('CYJ-109 Reading Nook fixtures', () => {
  it('ships exactly three sets with three distinct questions of four options each', () => {
    expect(READING_NOOK_SETS).toHaveLength(READING_NOOK_SET_COUNT)
    expect(READING_NOOK_SET_COUNT).toBe(3)
    expect(READING_NOOK_QUESTIONS_PER_SET).toBe(3)
    for (const set of READING_NOOK_SETS) {
      expect(set.id.trim().length).toBeGreaterThan(0)
      expect(set.passage.trim().length).toBeGreaterThan(0)
      expect(set.questions).toHaveLength(READING_NOOK_QUESTIONS_PER_SET)
      const prompts = new Set(set.questions.map((q) => q.prompt))
      expect(prompts.size).toBe(READING_NOOK_QUESTIONS_PER_SET)
      for (const question of set.questions) {
        expect(question.options).toHaveLength(4)
        expect(new Set(question.options).size).toBe(4)
        expect(question.correctIndex).toBeGreaterThanOrEqual(0)
        expect(question.correctIndex).toBeLessThan(question.options.length)
      }
    }
  })

  it('the shipped fixture passes the loud validator (selection never throws)', () => {
    expect(() => pickReadingSet()).not.toThrow()
    const picked = pickReadingSet()
    expect(READING_NOOK_SETS).toContain(picked)
  })
})

describe('CYJ-109 pickReadingSet', () => {
  it('returns the deterministic set for injected rand values', () => {
    expect(pickReadingSet(READING_NOOK_SETS, () => 0)).toBe(READING_NOOK_SETS[0])
    expect(pickReadingSet(READING_NOOK_SETS, () => 0.5)).toBe(READING_NOOK_SETS[1])
    expect(pickReadingSet(READING_NOOK_SETS, () => 0.9999)).toBe(READING_NOOK_SETS[2])
  })

  it('throws loudly on a short deck instead of silently starting', () => {
    expect(() => pickReadingSet(READING_NOOK_SETS.slice(0, 2), () => 0)).toThrow(
      /exactly 3 passage sets/,
    )
  })

  it('throws loudly on a set with fewer than three questions', () => {
    const bad: ReadingSet[] = READING_NOOK_SETS.map((set, i) =>
      i === 0 ? { ...set, questions: set.questions.slice(0, 2) } : set,
    )
    expect(() => pickReadingSet(bad, () => 0)).toThrow(/malformed/)
  })

  it('throws loudly on an out-of-range correctIndex', () => {
    const bad: ReadingSet[] = READING_NOOK_SETS.map((set, i) =>
      i === 0
        ? {
            ...set,
            questions: set.questions.map((q, j) =>
              j === 0 ? { ...q, correctIndex: q.options.length } : q,
            ),
          }
        : set,
    )
    expect(() => pickReadingSet(bad, () => 0)).toThrow(/malformed/)
  })

  it('throws loudly on duplicate options', () => {
    const bad: ReadingSet[] = READING_NOOK_SETS.map((set, i) =>
      i === 0
        ? {
            ...set,
            questions: set.questions.map((q, j) =>
              j === 0 ? { ...q, options: [q.options[0], q.options[0], '甲', '乙'] } : q,
            ),
          }
        : set,
    )
    expect(() => pickReadingSet(bad, () => 0)).toThrow(/malformed/)
  })

  it('throws loudly on duplicate set ids', () => {
    const bad: ReadingSet[] = READING_NOOK_SETS.map((set, i) =>
      i === 1 ? { ...set, id: READING_NOOK_SETS[0].id } : set,
    )
    expect(() => pickReadingSet(bad, () => 0)).toThrow(/malformed/)
  })

  it('throws loudly on an empty passage', () => {
    const bad: ReadingSet[] = READING_NOOK_SETS.map((set, i) =>
      i === 2 ? { ...set, passage: '  ' } : set,
    )
    expect(() => pickReadingSet(bad, () => 0)).toThrow(/malformed/)
  })
})
