import { describe, it, expect } from 'vitest'
import {
  DICTATION_ADVANCE_MS,
  DICTATION_DECK,
  DICTATION_QUESTIONS_PER_RUN,
  MAX_WRONG_ATTEMPTS,
  appendCharacter,
  buildDictationRun,
  canSubmitDictation,
  clearSelection,
  isDictationCorrect,
  targetLengthOf,
  undoCharacter,
  type DictationQuestion,
} from './dictationPro'

const CJK_RE = /^[㐀-䶿一-鿿]+$/

function seededRand(seedStart = 42): () => number {
  let seed = seedStart
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

describe('CYJ-104 Dictation Pro deck & 10-question run builder', () => {
  it('deck holds exactly 10 distinct multi-character CJK words with complete character banks', () => {
    expect(DICTATION_QUESTIONS_PER_RUN).toBe(10)
    expect(MAX_WRONG_ATTEMPTS).toBe(3)
    expect(DICTATION_ADVANCE_MS).toBe(10000)
    expect(DICTATION_DECK).toHaveLength(10)

    const words = DICTATION_DECK.map((entry) => entry.word)
    expect(new Set(words).size).toBe(words.length)
    // Includes at least one 3-character word (e.g. 打电话).
    expect(DICTATION_DECK.some((entry) => Array.from(entry.word).length >= 3)).toBe(true)

    for (const entry of DICTATION_DECK) {
      const chars = Array.from(entry.word)
      expect(entry.word).toMatch(CJK_RE)
      expect(chars.length).toBeGreaterThanOrEqual(2)
      for (const tile of entry.characters) expect(tile).toMatch(CJK_RE)
      // Every character of the target appears in its bank with enough copies
      // (including repeated characters such as 谢谢).
      for (const char of chars) {
        const needed = chars.filter((c) => c === char).length
        const available = entry.characters.filter((c) => c === char).length
        expect(available).toBeGreaterThanOrEqual(needed)
      }
      // At least 2 distractor tiles.
      expect(entry.characters.filter((c) => !chars.includes(c)).length).toBeGreaterThanOrEqual(2)
    }
  })

  it('buildDictationRun returns 10 distinct questions, shuffles banks, and does not mutate the deck', () => {
    const snapshot = DICTATION_DECK.map((q) => ({ ...q, characters: [...q.characters] }))
    const run = buildDictationRun(DICTATION_DECK, seededRand())
    expect(run).toHaveLength(10)
    expect(new Set(run.map((q) => q.word)).size).toBe(10)
    for (const q of run) {
      expect(q.characters.length).toBeGreaterThanOrEqual(Array.from(q.word).length)
      for (const char of Array.from(q.word)) expect(q.characters).toContain(char)
    }
    expect(DICTATION_DECK).toEqual(snapshot)
  })

  it('buildDictationRun fails visibly on a short, duplicate, incomplete, or non-CJK deck (rule 12)', () => {
    const short = DICTATION_DECK.slice(0, 9)
    expect(() => buildDictationRun(short, () => 0.5)).toThrow(/10/)
    expect(() => buildDictationRun([...short, { ...short[0] }], () => 0.5)).toThrow(/10/)

    const missingChar = [
      { ...DICTATION_DECK[0], characters: ['生', '师', '友', '天'] },
      ...DICTATION_DECK.slice(1),
    ]
    expect(() => buildDictationRun(missingChar, () => 0.5)).toThrow(/10/)

    const fewDistractors = [
      { word: '学校', characters: ['学', '校'] },
      ...DICTATION_DECK.slice(1),
    ]
    expect(() => buildDictationRun(fewDistractors, () => 0.5)).toThrow(/10/)

    const latin = [{ ...DICTATION_DECK[0], word: 'school' }, ...DICTATION_DECK.slice(1)]
    expect(() => buildDictationRun(latin, () => 0.5)).toThrow(/10/)

    const duplicateCharMissingCopy: DictationQuestion[] = [
      { word: '谢谢', characters: ['谢', '你', '不', '客'] },
      ...DICTATION_DECK.slice(1),
    ]
    expect(() => buildDictationRun(duplicateCharMissingCopy, () => 0.5)).toThrow(/10/)
  })
})

describe('CYJ-104 Dictation Pro selection & grading helpers', () => {
  it('targetLengthOf counts Unicode code points', () => {
    expect(targetLengthOf('学校')).toBe(2)
    expect(targetLengthOf('打电话')).toBe(3)
    expect(targetLengthOf('𠮷野')).toBe(2)
    expect(targetLengthOf('')).toBe(0)
  })

  it('appendCharacter preserves click order and caps at targetLength', () => {
    const first = appendCharacter([], '学', 2)
    const full = appendCharacter(first, '校', 2)
    expect(first).toEqual(['学'])
    expect(full).toEqual(['学', '校'])
    expect(appendCharacter(full, '生', 2)).toEqual(['学', '校'])
    expect(first).toEqual(['学'])
  })

  it('undoCharacter removes the last pick and clearSelection resets to empty slots', () => {
    expect(undoCharacter(['学', '校'])).toEqual(['学'])
    expect(undoCharacter(['学'])).toEqual([])
    expect(undoCharacter([])).toEqual([])
    expect(clearSelection()).toEqual([])
  })

  it('canSubmitDictation requires an exact-length non-empty selection', () => {
    expect(canSubmitDictation([], 2)).toBe(false)
    expect(canSubmitDictation(['学'], 2)).toBe(false)
    expect(canSubmitDictation(['学', '校'], 2)).toBe(true)
    expect(canSubmitDictation(['学', '校', '生'], 2)).toBe(false)
    expect(canSubmitDictation([], 0)).toBe(false)
  })

  it('isDictationCorrect grades exact order-sensitive matches code-point safely', () => {
    expect(isDictationCorrect(['学', '校'], '学校')).toBe(true)
    expect(isDictationCorrect(['校', '学'], '学校')).toBe(false)
    expect(isDictationCorrect(['学', '生'], '学校')).toBe(false)
    expect(isDictationCorrect(['学'], '学校')).toBe(false)
    expect(isDictationCorrect(['学', '校', '生'], '学校')).toBe(false)
    expect(isDictationCorrect([], '学校')).toBe(false)
    expect(isDictationCorrect(['𠮷', '野'], '𠮷野')).toBe(true)
  })
})
