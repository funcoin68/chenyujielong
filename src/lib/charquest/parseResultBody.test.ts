import { describe, it, expect } from 'vitest'
import { parseResultBody, GAME_TYPES, MAX_RESULTS } from './parseResultBody.ts'
import { POINTS_CORRECT } from '../charQuest.ts'

const validBody = {
  game_type: 'char_quest',
  timestamp: '2026-12-08T10:00:00.000Z',
  score: 20,
  results: [
    { character: '一', correct: true },
    { character: '二', correct: true },
    { character: '三', correct: false },
  ],
}

describe('parseResultBody (CYJ-41)', () => {
  it('mirrors the game_type PG enum (new values require a migration)', () => {
    expect(GAME_TYPES).toEqual(['char_quest'])
  })

  it('accepts a well-formed body and returns the parsed values', () => {
    const parsed = parseResultBody(validBody)
    expect(parsed).toEqual({
      ok: true,
      result: {
        gameType: 'char_quest',
        timestamp: '2026-12-08T10:00:00.000Z',
        score: 20,
        results: [
          { character: '一', correct: true },
          { character: '二', correct: true },
          { character: '三', correct: false },
        ],
      },
    })
  })

  it('rejects non-object bodies', () => {
    for (const bad of [null, undefined, 'x', 42, [validBody]]) {
      const parsed = parseResultBody(bad)
      expect(parsed.ok).toBe(false)
    }
  })

  it('rejects a missing or non-array results field', () => {
    for (const results of [undefined, null, 'x', 42, {}]) {
      const parsed = parseResultBody({ ...validBody, results })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/results/)
    }
  })

  it('rejects an empty results array', () => {
    const parsed = parseResultBody({ ...validBody, results: [], score: 0 })
    expect(parsed.ok).toBe(false)
  })

  it('rejects result entries missing character or correct', () => {
    for (const entry of [
      { correct: true },
      { character: '一' },
      { character: '', correct: true },
      { character: 1, correct: true },
      { character: '一', correct: 'yes' },
      '一',
      null,
    ]) {
      const parsed = parseResultBody({ ...validBody, results: [entry], score: 0 })
      expect(parsed.ok).toBe(false)
    }
  })

  it('rejects characters that are not a single code point or carry PostgREST filter syntax (AC #3 — never a downstream 500)', () => {
    for (const character of ['ab', '中国', '"', 'a"b', ',', '(', ')']) {
      const parsed = parseResultBody({
        ...validBody,
        results: [{ character, correct: true }],
        score: 0,
      })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/character/)
    }
  })

  it('rejects results arrays above MAX_RESULTS (bounds in-list URL + insert fan-out)', () => {
    const tooMany = Array.from({ length: MAX_RESULTS + 1 }, (_, i) => ({
      character: String.fromCodePoint(0x4e00 + i),
      correct: true,
    }))
    const parsed = parseResultBody({ ...validBody, results: tooMany, score: 0 })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toMatch(/at most/)
  })

  it('accepts exactly MAX_RESULTS entries (boundary)', () => {
    const atCap = Array.from({ length: MAX_RESULTS }, (_, i) => ({
      character: String.fromCodePoint(0x4e00 + i),
      correct: false,
    }))
    const parsed = parseResultBody({ ...validBody, results: atCap, score: 0 })
    expect(parsed.ok).toBe(true)
  })

  it('rejects duplicate characters (mirrors the composite PK)', () => {
    const parsed = parseResultBody({
      ...validBody,
      results: [
        { character: '一', correct: true },
        { character: '一', correct: false },
      ],
      score: 10,
    })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toMatch(/duplicate/)
  })

  it('rejects unknown game_type values (AC #2)', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'idiom_chain' })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toMatch(/game_type/)
  })

  it('rejects a missing or non-string game_type', () => {
    for (const game_type of [undefined, null, 42]) {
      expect(parseResultBody({ ...validBody, game_type }).ok).toBe(false)
    }
  })

  it('accepts a score of exactly POINTS_CORRECT * results.length (boundary)', () => {
    const parsed = parseResultBody({ ...validBody, score: POINTS_CORRECT * 3 })
    expect(parsed.ok).toBe(true)
  })

  it('rejects score out of range: negative, non-integer, above the max', () => {
    for (const score of [-1, 1.5, '20', NaN, POINTS_CORRECT * 3 + 1]) {
      const parsed = parseResultBody({ ...validBody, score })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/score/)
    }
  })

  it('rejects a missing or unparseable timestamp', () => {
    for (const timestamp of [undefined, null, 42, 'not a date', '']) {
      const parsed = parseResultBody({ ...validBody, timestamp })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/timestamp/)
    }
  })
})
