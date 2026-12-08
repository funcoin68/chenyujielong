import { describe, it, expect } from 'vitest'
import { nextSetDecision } from './nextSetDecision.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { SessionHistoryEntry } from './nextSetDecision.ts'

const pool: CharacterPoolRow[] = [
  { character: '一', pinyin: ['yī'], complexity: 1 },
  { character: '二', pinyin: ['èr'], complexity: 1 },
  { character: '三', pinyin: ['sān'], complexity: 1 },
  { character: '学', pinyin: ['xué'], complexity: 4 },
  { character: '爱', pinyin: ['ài'], complexity: 5 },
]

const history: SessionHistoryEntry[] = [
  {
    sessionId: 's-1',
    results: [
      { character: '一', correct: true },
      { character: '学', correct: false },
    ],
  },
  {
    sessionId: 's-2',
    results: [{ character: '二', correct: false }],
  },
]

describe('nextSetDecision (CYJ-41)', () => {
  it('no history → deterministic complexity-1 set, empty based_on_sessions, no fallback (AC #4)', () => {
    const decision = nextSetDecision({ history: [], pool, size: 2, llmOutput: null })
    expect(decision.status).toBe(200)
    expect(decision.body).toEqual({
      characters: [
        { character: '一', pinyin: ['yī'], complexity: 1 },
        { character: '三', pinyin: ['sān'], complexity: 1 },
      ],
      based_on_sessions: [],
      fallback: false,
    })
  })

  it('history + valid LLM output → the LLM-derived set, based_on_sessions populated, fallback false (AC #5)', () => {
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: ['爱', '学'] })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['爱', '学'])
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    expect(decision.body.fallback).toBe(false)
  })

  it('dedupes duplicate LLM picks, keeping first occurrence', () => {
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: ['爱', '爱', '学'] })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['爱', '学'])
    expect(decision.body.fallback).toBe(false)
  })

  it('null LLM output → deterministic fallback excluding based-on characters, fallback: true (AC #7)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: null })
    // 一/学/二 are excluded (they appear in the based-on sessions).
    expect(decision.body.characters.map((r) => r.character)).toEqual(['三', '爱'])
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with only unknown characters → fallback: true, never an empty set (AC #6/#7)', () => {
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: ['龘', '齉'] })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['三', '爱'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with fewer valid picks than size → fallback: true (never short-and-silent)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: ['爱', '龘'] })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters.map((r) => r.character)).toEqual(['三', '爱'])
  })

  it('based_on_sessions carries ONLY the ids of the history it was given (cross-user isolation, AC #9)', () => {
    // The transport filters history by the caller's user_id; the decision
    // layer must never invent or retain ids beyond that input.
    const decision = nextSetDecision({ history, pool, size: 1, llmOutput: ['爱'] })
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    const empty = nextSetDecision({ history: [], pool, size: 1, llmOutput: null })
    expect(empty.body.based_on_sessions).toEqual([])
  })

  it('only the last 5 session ids appear when more history exists (transport limits; decision passes through)', () => {
    const five: SessionHistoryEntry[] = ['s-1', 's-2', 's-3', 's-4', 's-5'].map((id) => ({
      sessionId: id,
      results: [{ character: '一', correct: true }],
    }))
    const decision = nextSetDecision({ history: five, pool, size: 1, llmOutput: ['爱'] })
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5'])
  })
})
