import { describe, expect, it } from 'vitest'
import { validateDictationSet } from '../dictationPro.ts'
import type { WordFactoryWordRow } from '../wordfactory/nextSetDecision.ts'
import {
  buildDictationSet,
  dictationHistoryPath,
  flattenDictationHistory,
  type DictationHistoryRow,
} from './nextSetDecision.ts'

const w = (n: number) => `词${String.fromCodePoint(0x4e00 + n * 10)}`

const makePool = (count = 25): WordFactoryWordRow[] =>
  Array.from({ length: count }, (_, i) => ({
    word: w(i + 1),
    meaning: `word ${i + 1}`,
    candidates: [w(i + 1)[1], '的', '是'],
    complexity: i < 20 ? 1 : 2,
  }))

const runRow = (id: string, timestamp: string, entries: Record<string, 'y' | 'n'>): DictationHistoryRow => ({
  id,
  timestamp,
  result: entries,
})

describe('CYJ-105 Dictation Pro next-set decision (Dictation Pro history only)', () => {
  it('dictationHistoryPath scopes the last-5 read to game_enum=eq.dictation_pro for the caller', () => {
    const path = dictationHistoryPath('user-123')
    expect(path).toContain('/game_results?user_id=eq.user-123')
    expect(path).toContain('game_enum=eq.dictation_pro')
    expect(path).toContain('order="timestamp".desc&limit=5')
    expect(path).not.toContain('word_factory')
  })

  it('flattenDictationHistory maps stored word outcomes to answered_at history rows', () => {
    const rows = flattenDictationHistory([
      runRow('r1', '2026-12-13T10:00:00.000Z', { [w(1)]: 'y', [w(2)]: 'n' }),
    ])
    expect(rows).toEqual([
      { word: w(1), correct: true, answered_at: '2026-12-13T10:00:00.000Z' },
      { word: w(2), correct: false, answered_at: '2026-12-13T10:00:00.000Z' },
    ])
  })

  it('returns exactly 10 valid distinct questions with full banks (omitted first char + doubled chars)', () => {
    const pool = makePool(10)
    pool[0] = { word: '常常', meaning: 'often', candidates: ['常', '的', '是'], complexity: 1 }
    const set = buildDictationSet([], pool, [1], () => 0)
    expect(() => validateDictationSet(set)).not.toThrow()
    expect(set).toHaveLength(10)
    expect(new Set(set.map((q) => q.word)).size).toBe(10)
    expect(set.every((q) => q.word.startsWith('词') || q.word === '常常')).toBe(true)
    const doubled = set.find((q) => q.word === '常常')!
    expect(doubled.characters.filter((c) => c === '常')).toHaveLength(2)
    expect(set.every((q) => q.characters.filter((c) => !Array.from(q.word).includes(c)).length >= 2)).toBe(true)
  })

  it('rejects a pool with fewer than 10 distinct eligible words (never a partial set)', () => {
    const thin = makePool(9)
    expect(() => buildDictationSet([], thin, [1], () => 0)).toThrow(/10/)
    // Higher-complexity rows outside the eligible levels do not pad the set.
    const higherOnly = [...thin, ...makePool(30).slice(9).map((r) => ({ ...r, complexity: 3 }))]
    expect(() => buildDictationSet([], higherOnly, [1], () => 0)).toThrow(/10/)
  })

  it('reinforces up to 4 missed-first Dictation Pro words, then unseen words, then least-recently-seen refill', () => {
    const pool = makePool(10) // 4 missed + 2 correct-seen + 4 unseen = 10 eligible words
    const history = [
      runRow('r2', '2026-12-12T10:00:00.000Z', { [w(4)]: 'n', [w(3)]: 'n', [w(2)]: 'n', [w(1)]: 'n' }),
      runRow('r1', '2026-12-11T10:00:00.000Z', { [w(6)]: 'y', [w(5)]: 'y' }),
    ]
    // rand=0 makes Fisher–Yates sample all 4 missed words first.
    const set = buildDictationSet(history, pool, [1], () => 0)
    const words = set.map((q) => q.word)
    expect(words).toHaveLength(10)
    expect(new Set(words.slice(0, 4))).toEqual(new Set([w(1), w(2), w(3), w(4)]))
    // 4 unseen words fill slots 5–8 in (complexity, code point) order.
    expect(words.slice(4, 8)).toEqual([w(7), w(8), w(9), w(10)])
    // Remaining 2 slots refill seen non-reinforcement words (code-point tiebreak on same timestamp).
    expect(words.slice(8)).toEqual([w(5), w(6)])
  })
})
