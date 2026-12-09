import { describe, it, expect } from 'vitest'
import {
  CHAR_CARDS,
  QUESTIONS_PER_ROUND,
  buildReverseQuestion,
  buildReverseRound,
  buildReverseRoundFromCharacters,
  buildRoundFromCharacters,
  type NextSetRow,
} from './charQuest.ts'

// Deterministic PRNG (mulberry32) — same helper as the Landing test suite;
// the builders take `rand` as an injectable for exactly this.
function seededRand(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pinyinOf = new Map(CHAR_CARDS.map((c) => [c.char, c.pinyin]))

describe('buildRoundFromCharacters (CYJ-64 first-pinyin-only validation)', () => {
  // The server now returns only the first reading per row (CYJ-64); even if a
  // multi-reading list slips through, the quiz must key on the FIRST reading
  // alone — any other reading is a wrong answer (AC #2).
  const poly: NextSetRow[] = [
    { character: '好', pinyin: ['hǎo', 'hào'] },
    { character: '号', pinyin: ['hào'] },
    { character: '山', pinyin: ['shān'] },
    { character: '水', pinyin: ['shuǐ'] },
    { character: '火', pinyin: ['huǒ'] },
  ]

  it('a multi-reading row answers with its FIRST reading; the other readings are incorrect (AC #2)', () => {
    const round = buildRoundFromCharacters(poly, seededRand(5))
    const hao = round[0]
    expect(hao.card.char).toBe('好')
    expect(hao.answer).toBe('hǎo')
    expect(hao.answer).not.toBe('hào')
    expect(hao.card.pinyin).toBe('hǎo')
    expect(hao.options.filter((o) => o === hao.answer)).toHaveLength(1)
  })

  it('distractor options are other rows\' first readings, never the answer row\'s later readings', () => {
    const round = buildRoundFromCharacters(poly, seededRand(5))
    for (const q of round) {
      const row = poly.find((r) => r.character === q.card.char)!
      // Options come from pinyin[0] of the OTHER rows only; the answer row's
      // non-first readings never become the answer.
      expect(q.answer).toBe(row.pinyin[0])
      expect(q.options).toContain(q.answer)
    }
  })

  it('reverse round prompts with the first reading of a multi-reading row (AC #2)', () => {
    const round = buildReverseRoundFromCharacters(poly, seededRand(5))
    const hao = round[0]
    expect(hao.card.char).toBe('好')
    expect(hao.card.pinyin).toBe('hǎo')
    expect(hao.card.pinyin).not.toBe('hào')
  })
})

describe('buildReverseQuestion / buildReverseRound (CYJ-49 pinyin → character)', () => {
  it('buildReverseRound returns the requested number of distinct-character questions', () => {
    const round = buildReverseRound(QUESTIONS_PER_ROUND, seededRand(42))
    expect(round).toHaveLength(QUESTIONS_PER_ROUND)
    expect(new Set(round.map((q) => q.card.char)).size).toBe(QUESTIONS_PER_ROUND)
  })

  it('a question prompts the card pinyin and offers 4 distinct character options with exactly one correct answer', () => {
    const q = buildReverseQuestion(new Set<string>(), seededRand(7))
    expect(q.answer).toBe(q.card.char)
    expect(q.options).toHaveLength(4)
    expect(new Set(q.options).size).toBe(4)
    expect(q.options.filter((o) => o === q.answer)).toHaveLength(1)
    // Options are characters from the deck, and the prompt is the answer's pinyin.
    for (const opt of q.options) expect(pinyinOf.has(opt)).toBe(true)
    expect(q.card.pinyin).toBe(pinyinOf.get(q.answer))
  })

  // The core correctness property (AC #2 "exactly one correct answer"): two
  // options sharing a pinyin (木/目 both mù) would make a pinyin prompt
  // ambiguous, so no question may offer two options with the same reading.
  it('options never carry two characters with the same pinyin (no ambiguous prompts)', () => {
    for (let seed = 1; seed <= 30; seed++) {
      for (const q of buildReverseRound(QUESTIONS_PER_ROUND, seededRand(seed))) {
        const readings = q.options.map((o) => pinyinOf.get(o))
        expect(new Set(readings).size).toBe(readings.length)
      }
    }
  })

  it('a same-pinyin collision (木/目) never puts both characters in one question', () => {
    // Force the answer to 木: the first rand call picks the card index, the
    // rest drive shuffles.
    const idx = CHAR_CARDS.findIndex((c) => c.char === '木')
    expect(idx).toBeGreaterThanOrEqual(0)
    let call = 0
    const rand = () => (call++ === 0 ? (idx + 0.5) / CHAR_CARDS.length : 0.5)
    const q = buildReverseQuestion(new Set<string>(), rand)
    expect(q.answer).toBe('木')
    expect(q.options).toContain('木')
    expect(q.options).not.toContain('目')
    expect(q.options).toHaveLength(4)
  })
})

describe('buildReverseRoundFromCharacters (CYJ-49 signed-in rounds)', () => {
  const rows: NextSetRow[] = [
    { character: '木', pinyin: ['mù'] },
    { character: '目', pinyin: ['mù'] },
    { character: '山', pinyin: ['shān'] },
    { character: '水', pinyin: ['shuǐ'] },
    { character: '火', pinyin: ['huǒ'] },
  ]

  it('preserves the server row order as question order, with the character as the answer and the first reading as the prompt', () => {
    const round = buildReverseRoundFromCharacters(rows, seededRand(5))
    expect(round.map((q) => q.card.char)).toEqual(['木', '目', '山', '水', '火'])
    expect(round.map((q) => q.answer)).toEqual(['木', '目', '山', '水', '火'])
    expect(round.map((q) => q.card.pinyin)).toEqual(['mù', 'mù', 'shān', 'shuǐ', 'huǒ'])
  })

  it('excludes distractors whose pinyin intersects the answer row (木 and 目 never co-occur)', () => {
    const round = buildReverseRoundFromCharacters(rows, seededRand(5))
    const mu = round[0]
    expect(mu.options).toContain('木')
    expect(mu.options).not.toContain('目')
    expect(mu.options).toHaveLength(4)
    const mi = round[1]
    expect(mi.options).toContain('目')
    expect(mi.options).not.toContain('木')
  })

  it('excludes a distractor matching ANY of the answer row readings, not just the displayed one', () => {
    // 好 is prompted by its first reading hǎo, but 号 (hào) still collides
    // with the row's second reading — conservative exclusion per the proposal.
    const poly: NextSetRow[] = [
      { character: '好', pinyin: ['hǎo', 'hào'] },
      { character: '号', pinyin: ['hào'] },
      { character: '山', pinyin: ['shān'] },
      { character: '水', pinyin: ['shuǐ'] },
      { character: '火', pinyin: ['huǒ'] },
    ]
    const round = buildReverseRoundFromCharacters(poly, seededRand(5))
    expect(round[0].card.char).toBe('好')
    expect(round[0].options).not.toContain('号')
    expect(round[1].card.char).toBe('号')
    expect(round[1].options).not.toContain('好')
  })

  it('every question has exactly one correct option (no option row shares a reading with the answer row)', () => {
    const round = buildReverseRoundFromCharacters(rows, seededRand(9))
    const byChar = new Map(rows.map((r) => [r.character, r]))
    for (const q of round) {
      const answerRow = byChar.get(q.answer)!
      const colliding = q.options.filter((o) =>
        byChar.get(o)!.pinyin.some((p) => answerRow.pinyin.includes(p)),
      )
      expect(colliding).toEqual([q.answer])
    }
  })

  it('degrades to fewer options with fewer rows — never throws; empty rows give an empty round', () => {
    const round = buildReverseRoundFromCharacters(rows.slice(0, 2), seededRand(5))
    // 木 and 目 collide, so each question has no eligible distractor at all.
    expect(round).toHaveLength(2)
    for (const q of round) {
      expect(q.options).toEqual([q.answer])
    }
    const three = buildReverseRoundFromCharacters(rows.slice(2), seededRand(5))
    for (const q of three) {
      expect(q.options).toHaveLength(3)
      expect(q.options).toContain(q.answer)
    }
    expect(buildReverseRoundFromCharacters([], seededRand(5))).toEqual([])
  })

  it('is deterministic for a seeded rand', () => {
    const a = buildReverseRoundFromCharacters(rows, seededRand(11))
    const b = buildReverseRoundFromCharacters(rows, seededRand(11))
    expect(a).toEqual(b)
  })
})
