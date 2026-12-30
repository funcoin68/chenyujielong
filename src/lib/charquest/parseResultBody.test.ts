import { describe, it, expect } from 'vitest'
import { parseResultBody, GAME_TYPES, MAX_RESULTS } from './parseResultBody.ts'

const validBody = {
  game_type: 'char_quest',
  timestamp: '2026-12-08T10:00:00.000Z',
  result: { 一: 'y', 二: 'y', 三: 'n' },
  score: '2/3',
}

describe('parseResultBody (CYJ-45)', () => {
  it('mirrors the game_type PG enum (new values require a migration)', () => {
    expect(GAME_TYPES).toEqual([
      'char_quest',
      'pinyin_quest',
      'pinyin_pop',
      'word_factory',
      'dictation_pro',
      // Added by 20261230000000_reading_nook_game_type (CYJ-127); order must
      // match the PG enum's declaration order.
      'reading_nook',
    ])
  })

  // CYJ-105: Dictation Pro completed runs persist under their own enum value.
  it('accepts game_type dictation_pro and carries it through to the parsed result', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'dictation_pro' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.result.gameType).toBe('dictation_pro')
  })

  // CYJ-100: Word Factory completed runs persist under their own enum value.
  it('accepts game_type word_factory and carries it through to the parsed result', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'word_factory' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.result.gameType).toBe('word_factory')
  })

  // CYJ-49: the pinyin → character quiz persists under its own enum value.
  it('accepts game_type pinyin_quest and carries it through to the parsed result', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'pinyin_quest' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.result.gameType).toBe('pinyin_quest')
  })

  // CYJ-60: Pinyin Pop 拼音消消乐 persists under its own enum value.
  it('accepts game_type pinyin_pop and carries it through to the parsed result', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'pinyin_pop' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.result.gameType).toBe('pinyin_pop')
  })

  it('accepts a well-formed body and returns the parsed values', () => {
    const parsed = parseResultBody(validBody)
    expect(parsed).toEqual({
      ok: true,
      result: {
        gameType: 'char_quest',
        timestamp: '2026-12-08T10:00:00.000Z',
        result: { 一: 'y', 二: 'y', 三: 'n' },
        score: '2/3',
      },
    })
  })

  it('rejects non-object bodies', () => {
    for (const bad of [null, undefined, 'x', 42, [validBody]]) {
      const parsed = parseResultBody(bad)
      expect(parsed.ok).toBe(false)
    }
  })

  it('rejects a missing or non-object result field (AC #3)', () => {
    for (const result of [undefined, null, 'x', 42, []]) {
      const parsed = parseResultBody({ ...validBody, result, score: '0/1' })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/result/)
    }
  })

  it('rejects an empty result object', () => {
    const parsed = parseResultBody({ ...validBody, result: {}, score: '0/0' })
    expect(parsed.ok).toBe(false)
  })

  it("rejects result values that are not 'y' or 'n' (AC #3)", () => {
    for (const value of ['yes', 'Y', 'N', true, false, 1, null, '']) {
      const parsed = parseResultBody({ ...validBody, result: { 一: value }, score: '0/1' })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/y.*n|'y'|'n'/)
    }
  })

  it('rejects characters that are not a single code point or carry PostgREST filter syntax (AC #3 — never a downstream 500)', () => {
    for (const character of ['ab', '中国', '"', ',', '(', ')', '\\']) {
      const parsed = parseResultBody({
        ...validBody,
        result: { [character]: 'y' },
        score: '1/1',
      })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/character/)
    }
  })

  it('rejects result objects above MAX_RESULTS entries (bounds in-list URL length)', () => {
    const tooMany: Record<string, 'y'> = {}
    for (let i = 0; i < MAX_RESULTS + 1; i++) {
      tooMany[String.fromCodePoint(0x4e00 + i)] = 'y'
    }
    const parsed = parseResultBody({ ...validBody, result: tooMany, score: `${MAX_RESULTS + 1}/${MAX_RESULTS + 1}` })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toMatch(/at most/)
  })

  it('accepts exactly MAX_RESULTS entries (boundary)', () => {
    const atCap: Record<string, 'n'> = {}
    for (let i = 0; i < MAX_RESULTS; i++) {
      atCap[String.fromCodePoint(0x4e00 + i)] = 'n'
    }
    const parsed = parseResultBody({ ...validBody, result: atCap, score: `0/${MAX_RESULTS}` })
    expect(parsed.ok).toBe(true)
  })

  it('rejects unknown game_type values', () => {
    const parsed = parseResultBody({ ...validBody, game_type: 'idiom_chain' })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toMatch(/game_type/)
  })

  it('rejects a missing or non-string game_type', () => {
    for (const game_type of [undefined, null, 42]) {
      expect(parseResultBody({ ...validBody, game_type }).ok).toBe(false)
    }
  })

  it('rejects a missing or malformed score (AC #3)', () => {
    for (const score of [undefined, null, 20, '20', '2-3', '2/3 ', ' 2/3', 'a/b', '2/', '/3', '2/3/4', '']) {
      const parsed = parseResultBody({ ...validBody, score })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/score/)
    }
  })

  it('rejects a score inconsistent with the result object (N ≠ y-count or M ≠ key count)', () => {
    for (const score of ['3/3', '1/3', '2/2', '2/4', '0/3']) {
      const parsed = parseResultBody({ ...validBody, score })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/score/)
    }
  })

  it('accepts boundary scores: all correct and none correct', () => {
    expect(parseResultBody({ ...validBody, score: '3/3', result: { 一: 'y', 二: 'y', 三: 'y' } }).ok).toBe(true)
    expect(parseResultBody({ ...validBody, score: '0/3', result: { 一: 'n', 二: 'n', 三: 'n' } }).ok).toBe(true)
  })

  it('rejects a missing or unparseable timestamp', () => {
    for (const timestamp of [undefined, null, 42, 'not a date', '']) {
      const parsed = parseResultBody({ ...validBody, timestamp })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toMatch(/timestamp/)
    }
  })
})
