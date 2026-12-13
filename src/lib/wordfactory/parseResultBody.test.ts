import { describe, it, expect } from 'vitest'
import { parseResultBody } from './parseResultBody.ts'

const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const ten = Object.fromEntries(NUMS.map((n, i) => [`词语${n}`, i % 3 === 0 ? 'n' : 'y']))

describe('CYJ-99 Word Factory POST /result validation (AC #6)', () => {
  it('accepts a 10-word multi-character CJK result map with matching score', () => {
    const parsed = parseResultBody({ timestamp: '2026-12-13T10:00:00.000Z', result: ten, score: '6/10' })
    expect(parsed.ok).toBe(true)
  })

  it('rejects single-char keys, non-CJK keys, >10 entries, mismatched score, and bad timestamps', () => {
    const base = { timestamp: '2026-12-13T10:00:00.000Z', result: ten, score: '6/10' }
    expect(parseResultBody({ ...base, result: { 学: 'y' }, score: '1/1' }).ok).toBe(false)
    expect(parseResultBody({ ...base, result: { 学校a: 'y' }, score: '1/1' }).ok).toBe(false)
    expect(parseResultBody({ ...base, result: { '学,校': 'y' }, score: '1/1' }).ok).toBe(false)
    const eleven = { ...ten, 词语十一: 'y' }
    expect(parseResultBody({ ...base, result: eleven, score: '7/11' }).ok).toBe(false)
    expect(parseResultBody({ ...base, score: '7/10' }).ok).toBe(false)
    expect(parseResultBody({ ...base, timestamp: 'not-a-date' }).ok).toBe(false)
    expect(parseResultBody(null).ok).toBe(false)
    expect(parseResultBody({ ...base, result: [] }).ok).toBe(false)
    expect(parseResultBody({ ...base, result: {} }).ok).toBe(false)
    expect(parseResultBody({ ...base, result: { 学校: 'maybe' }, score: '0/1' }).ok).toBe(false)
  })
})
