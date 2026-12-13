import { describe, it, expect } from 'vitest'
import { wordAnswerInsertRows, recordResultDecision } from './recordResultDecision.ts'
import { clampResultTimestamp } from './recordResultDecision.ts'

const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const ten = Object.fromEntries(NUMS.map((n, i) => [`词语${n}`, i % 3 === 0 ? ('n' as const) : ('y' as const)]))

describe('CYJ-99 Word Factory record-result decision (AC #6)', () => {
  it('clamps timestamps to ±5 min and stamps session user_id on all rows', () => {
    const now = new Date('2026-12-13T12:00:00.000Z')
    expect(clampResultTimestamp('2026-12-13T11:00:00.000Z', now)).toBe('2026-12-13T11:55:00.000Z')
    expect(clampResultTimestamp('2026-12-13T13:00:00.000Z', now)).toBe('2026-12-13T12:05:00.000Z')
    const rows = wordAnswerInsertRows('learner-1', now.toISOString(), ten)
    expect(rows).toHaveLength(10)
    expect(rows.every((r) => r.user_id === 'learner-1' && r.answered_at === now.toISOString())).toBe(true)
    expect(rows.find((r) => r.word === '词语一')).toMatchObject({ correct: false })
  })

  it('maps unknown words → 400, insert failure → 500, success → 201 with recorded count', () => {
    expect(recordResultDecision({ unknownWords: ['不存在'], inserted: null }).status).toBe(400)
    expect(recordResultDecision({ unknownWords: [], inserted: null }).status).toBe(500)
    const ok = recordResultDecision({ unknownWords: [], inserted: { recorded: 10, sessionId: 'gr-0' } })
    expect(ok.status).toBe(201)
    expect(ok.body).toEqual({ recorded: 10, sessionId: 'gr-0' })
  })

  it('includes sessionId / xpAwarded / totalXp when the game_results insert awarded XP (CYJ-100)', () => {
    const ok = recordResultDecision({
      unknownWords: [],
      inserted: { recorded: 10, sessionId: 'gr-1', xpAwarded: 25, totalXp: 40 },
    })
    expect(ok).toEqual({
      status: 201,
      body: { recorded: 10, sessionId: 'gr-1', xpAwarded: 25, totalXp: 40 },
    })
    const duplicate = recordResultDecision({
      unknownWords: [],
      inserted: { recorded: 10, sessionId: 'gr-2', xpAwarded: 0, totalXp: 40 },
    })
    expect(duplicate.status).toBe(201)
    expect(duplicate.body).toEqual({ recorded: 10, sessionId: 'gr-2', xpAwarded: 0, totalXp: 40 })
  })
})
