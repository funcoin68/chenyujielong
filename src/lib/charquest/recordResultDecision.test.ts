import { describe, it, expect } from 'vitest'
import { recordResultDecision, quizSessionInsertRow } from './recordResultDecision.ts'

describe('recordResultDecision (CYJ-41)', () => {
  it('maps a submitted character missing from chinese_characters to 400 — never 500 (AC #3)', () => {
    const decision = recordResultDecision({
      unknownCharacters: ['龘'],
      inserted: null,
    })
    expect(decision.status).toBe(400)
    expect(decision.body).toEqual({ error: 'unknown characters: 龘' })
  })

  it('maps a successful insert to 201 with the stored session id (AC #1)', () => {
    const decision = recordResultDecision({
      unknownCharacters: [],
      inserted: { sessionId: 's-1' },
    })
    expect(decision).toEqual({ status: 201, body: { sessionId: 's-1' } })
  })

  it('maps a failed insert to a loud 500 (rule 12)', () => {
    const decision = recordResultDecision({
      unknownCharacters: [],
      inserted: null,
    })
    expect(decision).toEqual({ status: 500, body: { error: 'result recording failed' } })
  })
})

describe('quizSessionInsertRow (AC #9 write scoping)', () => {
  // The Edge Function inserts via this builder verbatim, so a stored session
  // row's user_id is always the session-derived caller — never another user.
  it('carries the caller user id as the row user_id', () => {
    const row = quizSessionInsertRow('user-a', 'char_quest', 20, '2026-12-08T10:00:00.000Z')
    expect(row).toEqual({
      user_id: 'user-a',
      game_type: 'char_quest',
      score: 20,
      played_at: '2026-12-08T10:00:00.000Z',
    })
  })

  it('a row built for user B can never reference user A', () => {
    const rowA = quizSessionInsertRow('user-a', 'char_quest', 20, '2026-12-08T10:00:00.000Z')
    const rowB = quizSessionInsertRow('user-b', 'char_quest', 20, '2026-12-08T10:00:00.000Z')
    expect(rowB.user_id).toBe('user-b')
    expect(rowB).not.toEqual(rowA)
  })
})
