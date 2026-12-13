import { describe, it, expect } from 'vitest'
import {
  WORD_FACTORY_DECK,
  WORD_FACTORY_FIXTURE,
  WORD_FACTORY_QUESTIONS_PER_RUN,
  appendCandidate,
  buildWordFactoryRun,
  canSubmit,
  clearAnswer,
  createAnswer,
  firstCharOf,
  isCorrectAnswer,
  targetLengthOf,
  undoAnswer,
  validateWordFactorySet,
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

describe('CYJ-96 Word Factory deck & 10-question run builder', () => {
  it('deck holds >= 10 unique multi-character CJK words with valid candidate banks', () => {
    expect(WORD_FACTORY_QUESTIONS_PER_RUN).toBe(10)
    expect(WORD_FACTORY_DECK[0]).toEqual(WORD_FACTORY_FIXTURE)
    expect(WORD_FACTORY_DECK.length).toBeGreaterThanOrEqual(WORD_FACTORY_QUESTIONS_PER_RUN)

    const words = WORD_FACTORY_DECK.map((entry) => entry.word)
    expect(new Set(words).size).toBe(words.length)
    const meanings = WORD_FACTORY_DECK.map((entry) => entry.meaning)
    expect(new Set(meanings).size).toBe(meanings.length)

    for (const entry of WORD_FACTORY_DECK) {
      const chars = Array.from(entry.word)
      expect(entry.word).toMatch(CJK_RE)
      expect(chars.length).toBeGreaterThanOrEqual(2)
      expect(entry.meaning.trim()).not.toBe('')
      expect(new Set(entry.candidates).size).toBe(entry.candidates.length)
      for (const candidate of entry.candidates) {
        expect(candidate).toMatch(CJK_RE)
      }
      // Every character after the pre-filled first character must be pickable.
      for (const remainder of chars.slice(1)) {
        expect(entry.candidates).toContain(remainder)
      }
      expect(entry.candidates.some((c) => !chars.includes(c))).toBe(true)
    }
  })

  it('buildWordFactoryRun draws exactly 10 unique questions without mutating the deck', () => {
    const deckSnapshot = WORD_FACTORY_DECK.map((entry) => ({
      ...entry,
      candidates: [...entry.candidates],
    }))
    let seed = 42
    const seededRand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }

    const run = buildWordFactoryRun(WORD_FACTORY_DECK, seededRand)
    expect(run).toHaveLength(WORD_FACTORY_QUESTIONS_PER_RUN)
    expect(new Set(run.map((q) => q.word)).size).toBe(WORD_FACTORY_QUESTIONS_PER_RUN)
    for (const q of run) {
      expect(q.candidates).toContain(Array.from(q.word)[1])
    }
    expect(WORD_FACTORY_DECK).toEqual(deckSnapshot)
  })

  it('buildWordFactoryRun fails visibly on an undersized or duplicate deck (rule 12)', () => {
    const undersized = WORD_FACTORY_DECK.slice(0, WORD_FACTORY_QUESTIONS_PER_RUN - 1)
    expect(() => buildWordFactoryRun(undersized, () => 0.5)).toThrow(/10/)
    // Duplicate words do not pad a short deck into a 10-question run.
    const paddedWithDuplicates = [...undersized, { ...undersized[0] }]
    expect(() => buildWordFactoryRun(paddedWithDuplicates, () => 0.5)).toThrow(/10/)
  })
})

describe('CYJ-100 validateWordFactorySet (backend next-set validation)', () => {
  const validApiSet = [
    ...WORD_FACTORY_DECK.slice(0, 9).map((q) => ({ ...q, candidates: [...q.candidates] })),
    { word: '打电话', meaning: 'to make a telephone call', candidates: ['电', '话', '打', '少', '普'] },
  ]

  it('accepts exactly 10 distinct valid words (including 3-character words) in server order', () => {
    const result = validateWordFactorySet(validApiSet)
    expect(result).toHaveLength(10)
    expect(result.map((q) => q.word)).toEqual(validApiSet.map((q) => q.word))
    expect(result[9]).toEqual(validApiSet[9])
  })

  it('throws on a 9-question short set or a non-array payload (never starts a short run)', () => {
    expect(() => validateWordFactorySet(validApiSet.slice(0, 9))).toThrow(/10/)
    expect(() => validateWordFactorySet(null)).toThrow(/array/i)
    expect(() => validateWordFactorySet('nope')).toThrow(/array/i)
  })

  it('throws on duplicate words, missing remainder candidates, and non-CJK entries', () => {
    expect(() => validateWordFactorySet([...validApiSet.slice(0, 9), validApiSet[0]])).toThrow()
    expect(() =>
      validateWordFactorySet([{ ...validApiSet[0], candidates: ['生'] }, ...validApiSet.slice(1)]),
    ).toThrow()
    expect(() =>
      validateWordFactorySet([{ ...validApiSet[0], word: 'A学' }, ...validApiSet.slice(1)]),
    ).toThrow()
    expect(() =>
      validateWordFactorySet([{ ...validApiSet[0], meaning: '  ' }, ...validApiSet.slice(1)]),
    ).toThrow()
    expect(() =>
      validateWordFactorySet([{ ...validApiSet[0], candidates: '校' }, ...validApiSet.slice(1)]),
    ).toThrow()
  })
})
