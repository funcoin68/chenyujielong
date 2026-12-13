import { describe, it, expect } from 'vitest'
import { wordAnswerInsertRows, recordResultDecision } from './recordResultDecision.ts'
import { clampResultTimestamp } from './recordResultDecision.ts'

const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`词语${i + 1}`, i % 3 === 0 ? 'n' : 'y']))

describe('CYJ-99 Word Factory record-result decision (AC #6)', () => {
  it('clamps timestamps to ±5 min and stamps session user_id on all rows', () => {
    const now = new Date('2026-12-13T12:00:00.000Z')
    expect(clampResultTimestamp('2026-12-13T11:00:00.000Z', now)).toBe('2026-12-13T11:55:00.000Z')
    expect(clampResultTimestamp('2026-12-13T13:00:00.000Z', now)).toBe('2026-12-13T12:05:00.000Z')
    const rows = wordAnswerInsertRows('learner-1', now.toISOString(), ten)
    expect(rows).toHaveLength(10)
    expect(rows.every((r) => r.user_id === 'learner-1' && r.answered_at === now.toISOString())).toBe(true)
    expect(rows.find((r) => r.word === '词语1')).toMatchObject({ correct: false })
  })

  it('maps unknown words → 400, insert failure → 500, success → 201 with no XP fields', () => {
    expect(recordResultDecision({ unknownWords: ['不存在'], recorded: null }).status).toBe(400)
    expect(recordResultDecision({ unknownWords: [], recorded: null }).status).toBe(500)
    const ok = recordResultDecision({ unknownWords: [], recorded: 10 })
    expect(ok.status).toBe(201)
    expect(ok.body).toEqual({ recorded: 10 })
  })
})
