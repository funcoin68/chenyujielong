import { describe, it, expect } from 'vitest'
import { deterministicSet } from './deterministicSet.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'

const pool: CharacterPoolRow[] = [
  { character: '龘', pinyin: ['dá'], complexity: 9 },
  { character: '一', pinyin: ['yī'], complexity: 1 },
  { character: '二', pinyin: ['èr'], complexity: 1 },
  { character: '学', pinyin: ['xué'], complexity: 4 },
  { character: '三', pinyin: ['sān'], complexity: 1 },
]

describe('deterministicSet (CYJ-41)', () => {
  it('picks complexity-1 characters first, ordered by complexity then character', () => {
    const set = deterministicSet(pool, new Set(), 3)
    expect(set.map((r) => r.character)).toEqual(['一', '三', '二'])
  })

  it('is stable: same input always yields the same output (no RNG)', () => {
    const a = deterministicSet(pool, new Set(), 4)
    const b = deterministicSet(pool, new Set(), 4)
    expect(a).toEqual(b)
  })

  it('respects the exclude set', () => {
    const set = deterministicSet(pool, new Set(['一', '三']), 3)
    expect(set.map((r) => r.character)).toEqual(['二', '学', '龘'])
  })

  it('returns what exists when fewer characters than size are available', () => {
    const set = deterministicSet(pool, new Set(['一', '二', '三', '学']), 10)
    expect(set.map((r) => r.character)).toEqual(['龘'])
  })

  it('returns an empty set when everything is excluded (never throws)', () => {
    const set = deterministicSet(pool, new Set(pool.map((r) => r.character)), 5)
    expect(set).toEqual([])
  })

  it('carries pinyin and complexity through for the response payload', () => {
    const set = deterministicSet(pool, new Set(), 1)
    expect(set[0]).toEqual({ character: '一', pinyin: ['yī'], complexity: 1 })
  })
})
