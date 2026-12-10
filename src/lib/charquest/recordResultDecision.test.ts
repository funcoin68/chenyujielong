import { describe, it, expect } from 'vitest'
import { recordResultDecision, gameResultInsertRow, clampResultTimestamp, TIMESTAMP_MAX_SKEW_MS } from './recordResultDecision.ts'

describe('recordResultDecision (CYJ-45)', () => {
  it('maps a submitted character missing from chinese_characters to 400 — never 500 (AC #3)', () => {
    const decision = recordResultDecision({
      unknownCharacters: ['龘'],
      inserted: null,
    })
    expect(decision.status).toBe(400)
    expect(decision.body).toEqual({ error: 'unknown characters: 龘' })
  })

  it('maps a successful insert to 201 with the stored row id (AC #2)', () => {
    const decision = recordResultDecision({
      unknownCharacters: [],
      inserted: { sessionId: 'r-1' },
    })
    expect(decision).toEqual({ status: 201, body: { sessionId: 'r-1' } })
  })

  it('maps a failed insert to a loud 500 (rule 12)', () => {
    const decision = recordResultDecision({
      unknownCharacters: [],
      inserted: null,
    })
    expect(decision).toEqual({ status: 500, body: { error: 'result recording failed' } })
  })
})

describe('gameResultInsertRow (AC #2/#9 write scoping)', () => {
  // The Edge Function inserts via this builder verbatim, so a stored
  // game_results row's user_id is always the session-derived caller — never
  // another user (a body-supplied user_id never reaches this builder).
  const RESULT = { 一: 'y', 二: 'n' } as const

  it('builds the game_results row: caller user_id, game_enum, timestamp, jsonb result, "N/M" score', () => {
    const row = gameResultInsertRow('user-a', 'char_quest', '2026-12-08T10:00:00.000Z', { ...RESULT }, '1/2')
    expect(row).toEqual({
      user_id: 'user-a',
      game_enum: 'char_quest',
      timestamp: '2026-12-08T10:00:00.000Z',
      result: { 一: 'y', 二: 'n' },
      score: '1/2',
      set_key: null,
      set_difficulty: null,
      xp_awarded: 0,
    })
  })

  it('a row built for user B can never reference user A', () => {
    const rowA = gameResultInsertRow('user-a', 'char_quest', '2026-12-08T10:00:00.000Z', { ...RESULT }, '1/2')
    const rowB = gameResultInsertRow('user-b', 'char_quest', '2026-12-08T10:00:00.000Z', { ...RESULT }, '1/2')
    expect(rowB.user_id).toBe('user-b')
    expect(rowB).not.toEqual(rowA)
  })
})

describe('CYJ-84 learner XP persistence (AC #5)', () => {
  const RESULT = { 一: 'y', 二: 'n' } as const

  it('defaults XP columns to 0 / null when no award is supplied (non-CharQuest or pre-migration callers)', () => {
    expect(gameResultInsertRow('user-a', 'pinyin_quest', '2026-12-10T10:00:00.000Z', { ...RESULT }, '1/2')).toEqual({
      user_id: 'user-a',
      game_enum: 'pinyin_quest',
      timestamp: '2026-12-10T10:00:00.000Z',
      result: { ...RESULT },
      score: '1/2',
      set_key: null,
      set_difficulty: null,
      xp_awarded: 0,
    })
  })

  it('carries the server-derived set_key, set_difficulty, and xp_awarded on the insert row without losing caller scoping', () => {
    const row = gameResultInsertRow('user-b', 'char_quest', '2026-12-10T10:00:00.000Z', { ...RESULT }, '1/2', {
      setKey: '二,一',
      setDifficulty: 'easy',
      xpAwarded: 15,
    })
    expect(row).toMatchObject({
      user_id: 'user-b',
      set_key: '二,一',
      set_difficulty: 'easy',
      xp_awarded: 15,
    })
  })

  it('returns additive xpAwarded and totalXp alongside sessionId on 201', () => {
    expect(
      recordResultDecision({
        unknownCharacters: [],
        inserted: { sessionId: 'r-2', xpAwarded: 15, totalXp: 75 },
      }),
    ).toEqual({ status: 201, body: { sessionId: 'r-2', xpAwarded: 15, totalXp: 75 } })
  })
})

describe('clampResultTimestamp (review round 2 — server-bounded ordering key)', () => {
  const NOW = new Date('2026-12-08T10:00:00.000Z')

  it('keeps a client timestamp inside the now ± skew window unchanged', () => {
    const within = new Date(NOW.getTime() - 60_000).toISOString()
    expect(clampResultTimestamp(within, NOW)).toBe(within)
  })

  it('clamps a far-future timestamp to now + skew (cannot pin rows into future last-5 windows)', () => {
    expect(clampResultTimestamp('2099-01-01T00:00:00.000Z', NOW)).toBe(
      new Date(NOW.getTime() + TIMESTAMP_MAX_SKEW_MS).toISOString(),
    )
  })

  it('clamps a far-past timestamp to now − skew (cannot evict rows from the last-5 window)', () => {
    expect(clampResultTimestamp('1970-01-01T00:00:00.000Z', NOW)).toBe(
      new Date(NOW.getTime() - TIMESTAMP_MAX_SKEW_MS).toISOString(),
    )
  })
})
