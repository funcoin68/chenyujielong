import { describe, it, expect } from 'vitest'
import {
  WORD_FACTORY_FIXTURE,
  appendCandidate,
  canSubmit,
  clearAnswer,
  createAnswer,
  firstCharOf,
  isCorrectAnswer,
  targetLengthOf,
  undoAnswer,
} from './wordFactory'

const CJK_RE = /^[㐀-䶿一-鿿]+$/

describe('CYJ-95 Word Factory fixture & pure answer helpers', () => {
  it('fixture is a valid local Chinese word: 学校 / school, 2 chars, first char 学', () => {
    const { word, meaning, candidates } = WORD_FACTORY_FIXTURE
    expect(word).toBe('学校')
    expect(Array.from(word)).toHaveLength(2)
    expect(firstCharOf(word)).toBe('学')
    expect(targetLengthOf(word)).toBe(2)
    expect(meaning).toBe('school')
    expect(candidates).toEqual(['校', '生', '习', '师', '友', '天'])
    // Candidate bank: every option is a single Chinese character, no duplicates,
    // includes the target remainder (校) plus Chinese distractors (AC #3).
    for (const c of candidates) expect(c).toMatch(CJK_RE)
    expect(new Set(candidates).size).toBe(candidates.length)
    expect(candidates).toContain('校')
    expect(candidates.filter((c) => c !== '校').length).toBeGreaterThanOrEqual(1)
  })

  it('createAnswer pre-fills only the first Chinese character; canSubmit requires full length', () => {
    const answer = createAnswer('学校')
    expect(answer).toEqual(['学'])
    expect(canSubmit(answer, targetLengthOf('学校'))).toBe(false)
    expect(canSubmit(['学', '校'], targetLengthOf('学校'))).toBe(true)
    expect(canSubmit(['学', '校', '生'], targetLengthOf('学校'))).toBe(false)
  })

  it('firstCharOf / targetLengthOf handle code points and empty input', () => {
    expect(firstCharOf('')).toBe('')
    expect(createAnswer('')).toEqual([])
    expect(targetLengthOf('')).toBe(0)
    // Surrogate-pair safe (e.g. 𠮷 U+20BB7): Array.from counts code points.
    expect(firstCharOf('𠮷野')).toBe('𠮷')
    expect(targetLengthOf('𠮷野')).toBe(2)
  })

  it('appendCandidate fills the next empty slot and ignores clicks once full', () => {
    const initial = createAnswer('学校')
    const filled = appendCandidate(initial, '生', 2)
    expect(filled).toEqual(['学', '生'])
    expect(initial).toEqual(['学'])
    // Full: extra candidate clicks are a no-op (AC #4).
    expect(appendCandidate(filled, '校', 2)).toEqual(['学', '生'])
    expect(appendCandidate(createAnswer(''), '校', 0)).toEqual([])
  })

  it('undoAnswer removes only the most recent pick and never drops slot 1', () => {
    const filled = ['学', '生']
    expect(undoAnswer(filled)).toEqual(['学'])
    expect(filled).toEqual(['学', '生'])
    expect(undoAnswer(['学'])).toEqual(['学'])
    expect(undoAnswer([])).toEqual([])
  })

  it('clearAnswer resets to the pre-filled first character only', () => {
    expect(clearAnswer('学校')).toEqual(['学'])
    expect(clearAnswer('学习')).toEqual(['学'])
  })

  it('isCorrectAnswer compares the full assembled word against the target', () => {
    expect(isCorrectAnswer(['学', '校'], '学校')).toBe(true)
    expect(isCorrectAnswer(['学', '生'], '学校')).toBe(false)
    expect(isCorrectAnswer(['学'], '学校')).toBe(false)
    expect(isCorrectAnswer(['学', '校', '生'], '学校')).toBe(false)
    expect(isCorrectAnswer([], '学校')).toBe(false)
  })
})
