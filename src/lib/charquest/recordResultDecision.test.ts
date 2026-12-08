import { describe, it, expect } from 'vitest'
import { recordResultDecision } from './recordResultDecision.ts'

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
