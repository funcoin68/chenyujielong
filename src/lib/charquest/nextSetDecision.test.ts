import { describe, it, expect } from 'vitest'
import { nextSetDecision, recentSessionsPath, gameResultRowToHistoryEntry } from './nextSetDecision.ts'
import { gameResultInsertRow } from './recordResultDecision.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { GameResultRow, SessionHistoryEntry } from './nextSetDecision.ts'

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
    score: '1/2',
    results: [
      { character: '一', correct: true },
      { character: '学', correct: false },
    ],
  },
  {
    sessionId: 's-2',
    score: '1/1',
    results: [{ character: '二', correct: true }],
  },
]

describe('CYJ-64 first-pinyin-only responses', () => {
  // The DB stores the full reading list per character; the API contract is
  // first-entry-only so the quiz's correct answer is unambiguous (AC #1).
  const polyPool: CharacterPoolRow[] = [
    { character: '好', pinyin: ['hǎo', 'hào'], complexity: 1 },
    { character: '长', pinyin: ['cháng', 'zhǎng'], complexity: 1 },
    { character: '一', pinyin: ['yī'], complexity: 1 },
    { character: '学', pinyin: ['xué'], complexity: 1 },
  ]

  const assertFirstOnly = (rows: CharacterPoolRow[]) => {
    for (const row of rows) {
      expect(row.pinyin).toHaveLength(1)
    }
  }

  it('no-history path exposes only the first pinyin entry per character (AC #1)', () => {
    const decision = nextSetDecision({ history: [], pool: polyPool, size: 4, llmOutput: null })
    expect(decision.status).toBe(200)
    assertFirstOnly(decision.body.characters)
    expect(decision.body.characters.find((r) => r.character === '好')!.pinyin).toEqual(['hǎo'])
    expect(decision.body.characters.find((r) => r.character === '长')!.pinyin).toEqual(['cháng'])
  })

  it('LLM-derived path exposes only the first pinyin entry per character (AC #1)', () => {
    const decision = nextSetDecision({
      history: [history[0]],
      pool: polyPool,
      size: 2,
      llmOutput: ['学', '好'],
    })
    expect(decision.body.fallback).toBe(false)
    assertFirstOnly(decision.body.characters)
    expect(decision.body.characters.map((r) => r.pinyin)).toEqual([['xué'], ['hǎo']])
  })

  it('fallback path exposes only the first pinyin entry per character (AC #1)', () => {
    const polyHistory: SessionHistoryEntry[] = [
      { sessionId: 's-1', score: '1/2', results: [{ character: '学', correct: true }, { character: '一', correct: false }] },
    ]
    const decision = nextSetDecision({ history: polyHistory, pool: polyPool, size: 4, llmOutput: null })
    expect(decision.body.fallback).toBe(true)
    assertFirstOnly(decision.body.characters)
    expect(decision.body.characters.find((r) => r.character === '好')!.pinyin).toEqual(['hǎo'])
    expect(decision.body.characters.find((r) => r.character === '长')!.pinyin).toEqual(['cháng'])
  })

  it('a row with an empty pinyin list is dropped, never echoed as an unusable row', () => {
    // The client transport rejects a row whose pinyin array is empty
    // (questClient array validation); one bad DB row must not poison a round.
    const withEmpty: CharacterPoolRow[] = [
      { character: '空', pinyin: [], complexity: 1 },
      { character: '好', pinyin: ['hǎo', 'hào'], complexity: 1 },
      { character: '长', pinyin: ['cháng', 'zhǎng'], complexity: 1 },
    ]
    const decision = nextSetDecision({ history: [], pool: withEmpty, size: 2, llmOutput: null })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['好', '长'])
    assertFirstOnly(decision.body.characters)
  })
})

describe('CYJ-67 multi-run adaptivity (AC #1 freeze regression)', () => {
  // 8-char pool, all complexity 1 → deterministicSet orders purely by code
  // point. size 4: once history excludes the whole pool, the fallback reset
  // fires — and must rotate the window so two consecutive runs with differing
  // results never return the identical list (the pre-CYJ-67 reset returned the
  // same complexity-ascending prefix on every call: "identical questions on
  // every run"). LLM output is null throughout: the guarantee must hold even
  // when the LLM route fails (AC #4 fallback path).
  const FREEZE_CHARS = ['一', '二', '三', '四', '五', '六', '七', '八']
  const freezePool: CharacterPoolRow[] = FREEZE_CHARS.map((c, i) => ({
    character: c,
    pinyin: [`p${i}`],
    complexity: 1,
  }))
  const SIZE = 4

  const outcomes = (chars: string[], wrongAt: number[] = []) =>
    chars.map((character, i) => ({ character, correct: !wrongAt.includes(i) }))

  const runTwoConsecutive = (game?: 'char_quest' | 'pinyin_quest' | 'pinyin_pop') => {
    // Run 1: one completed run whose outcomes cover the whole pool → the
    // exclusion-set path is empty and the reset path fires.
    const history1: SessionHistoryEntry[] = [
      { sessionId: 's-a', score: '7/8', results: outcomes(FREEZE_CHARS, [0]) },
    ]
    const run1 = nextSetDecision({
      history: history1,
      pool: freezePool,
      size: SIZE,
      llmOutput: null,
      ...(game ? { game } : {}),
    })
    expect(run1.status).toBe(200)
    expect(run1.body.fallback).toBe(true)
    expect(run1.body.characters.length).toBeGreaterThan(0)
    const run1Chars = run1.body.characters.map((r) => r.character)
    // The player completes run 1 with DIFFERING results; it is recorded and
    // the next decision consumes it (recordResultDecision → game_results →
    // recentSessionsPath → history).
    const history2: SessionHistoryEntry[] = [
      history1[0],
      { sessionId: 's-b', score: '3/4', results: outcomes(run1Chars, [1]) },
    ]
    const run2 = nextSetDecision({
      history: history2,
      pool: freezePool,
      size: SIZE,
      llmOutput: null,
      ...(game ? { game } : {}),
    })
    expect(run2.status).toBe(200)
    expect(run2.body.fallback).toBe(true)
    expect(run2.body.characters.length).toBeGreaterThan(0)
    return { run1Chars, run2Chars: run2.body.characters.map((r) => r.character) }
  }

  it('char_quest: two consecutive runs with differing results never return the identical set, even when the LLM route fails (AC #1)', () => {
    const { run1Chars, run2Chars } = runTwoConsecutive()
    expect(run2Chars).not.toEqual(run1Chars)
  })

  it('pinyin_quest: two consecutive runs with differing results never return the identical set (AC #1/#2)', () => {
    const { run1Chars, run2Chars } = runTwoConsecutive('pinyin_quest')
    expect(run2Chars).not.toEqual(run1Chars)
  })

  it('pinyin_pop: two consecutive runs never return the identical set and the grid stays ≥ size (AC #1/#2)', () => {
    const { run1Chars, run2Chars } = runTwoConsecutive('pinyin_pop')
    expect(run2Chars).not.toEqual(run1Chars)
    expect(run2Chars.length).toBeGreaterThanOrEqual(SIZE)
  })

  it('degenerate pool (pool.length ≤ size) yields the single possible set — rotation offset is 0', () => {
    // Only one set exists when the pool can't fill size, so consecutive runs
    // MUST repeat it; the rotation documents that limit instead of hiding it.
    // 3 < 4 also pins the rotationWindow ≤ 0 guard (offset forced to 0).
    const tinyPool = freezePool.slice(0, SIZE - 1)
    const history1: SessionHistoryEntry[] = [
      { sessionId: 's-a', score: '3/4', results: outcomes(FREEZE_CHARS.slice(0, SIZE), [0]) },
    ]
    const run1 = nextSetDecision({ history: history1, pool: tinyPool, size: SIZE, llmOutput: null })
    const run1Chars = run1.body.characters.map((r) => r.character)
    const history2: SessionHistoryEntry[] = [
      history1[0],
      { sessionId: 's-b', score: '2/4', results: outcomes(run1Chars, [1]) },
    ]
    const run2 = nextSetDecision({ history: history2, pool: tinyPool, size: SIZE, llmOutput: null })
    expect(run2.body.characters.map((r) => r.character)).toEqual(run1Chars)
  })
})

describe('CYJ-107 Pinyin Pop 16-tile adaptive composition (supersedes CYJ-66/93)', () => {
  const POP_CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八',
    '九', '十', '人', '口', '手', '足', '目', '耳',
    '山', '水', '火', '木', '金', '土', '日', '月',
    '田', '石', '禾', '竹', '米', '刀', '弓', '车',
  ]
  const popPool: CharacterPoolRow[] = [
    ...POP_CHARS.map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 })),
    ...['龘', '齉', '靐', '麤', '毳', '淼', '焱', '垚', '爨', '鬱', '鸞', '黷', '鑿', '鷹', '麒', '麟'].map((c, i) => ({ character: c, pinyin: [`h${i}`], complexity: 8 })),
  ]
  const TIER1 = POP_CHARS.slice(0, 16)
  const TIER8 = popPool.filter((r) => r.complexity === 8).map((r) => r.character)
  const charsOf = (decision: ReturnType<typeof nextSetDecision>) => decision.body.characters.map((r) => r.character)

  const session = (id: string, correct: string[], wrong: string[] = []): SessionHistoryEntry => ({
    sessionId: id,
    score: `${correct.length}/${correct.length + wrong.length}`,
    results: [
      ...correct.map((character) => ({ character, correct: true })),
      ...wrong.map((character) => ({ character, correct: false })),
    ],
  })

  it('16/16 perfect run + unseen tier-1 rows remaining → stays tier 1 and serves 16 unseen rows, fallback: false', () => {
    const decision = nextSetDecision({
      history: [session('pp-perfect', TIER1)],
      pool: popPool,
      size: 16,
      llmOutput: POP_CHARS.slice(16),
      game: 'pinyin_pop',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.characters.map((r) => r.character)).toEqual(POP_CHARS.slice(16))
    expect(decision.body.fallback).toBe(false)
  })

  it('>=80% with all tier-1 characters seen → promotes to tier 8 (nearest non-empty higher tier): 2 review + 14 tier-8 rows = 16', () => {
    const wrong = ['一', '二']
    const history = [session('pp-promote', TIER1.filter((c) => !wrong.includes(c)), wrong)]
    const decision = nextSetDecision({ history, pool: popPool, size: 16, llmOutput: null, game: 'pinyin_pop', seenCharacters: POP_CHARS })
    const chars = charsOf(decision)
    expect(decision.body.fallback).toBe(true)
    expect(chars).toHaveLength(16)
    expect(new Set(chars).size).toBe(16)
    expect(chars.filter((c) => TIER8.includes(c))).toHaveLength(14)
    expect(chars.filter((c) => wrong.includes(c))).toHaveLength(2)
  })

  it('valid LLM output with the 2 required review items + 14 target-tier items passes through in LLM order', () => {
    const history = [session('pp-llm', TIER1.filter((c) => c !== '一' && c !== '二'), ['一', '二'])]
    const llmSet = ['二', TIER8[0], '一', ...TIER8.slice(1, 14)]
    const decision = nextSetDecision({ history, pool: popPool, size: 16, llmOutput: llmSet, game: 'pinyin_pop', seenCharacters: POP_CHARS })
    expect(decision.body.fallback).toBe(false)
    expect(charsOf(decision)).toEqual(llmSet)
  })

  it('LLM output omitting a required review item or dropping to tier 1 after promotion falls back deterministically', () => {
    const history = [session('pp-bad-llm', TIER1.filter((c) => c !== '一' && c !== '二'), ['一', '二'])]
    const missingReview = nextSetDecision({
      history,
      pool: popPool,
      size: 16,
      llmOutput: TIER8.slice(0, 16),
      game: 'pinyin_pop',
      seenCharacters: POP_CHARS,
    })
    expect(missingReview.body.fallback).toBe(true)
    expect(charsOf(missingReview)).toHaveLength(16)

    const tierRegression = nextSetDecision({
      history,
      pool: popPool,
      size: 16,
      llmOutput: ['一', '二', ...POP_CHARS.slice(2, 16)],
      game: 'pinyin_pop',
      seenCharacters: POP_CHARS,
    })
    expect(tierRegression.body.fallback).toBe(true)
    expect(charsOf(tierRegression).filter((c) => TIER8.includes(c))).toHaveLength(14)
  })
})

describe('CYJ-107 10-question adaptive composition (supersedes CYJ-92/93/94)', () => {
  const CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
    '人', '口', '手', '足', '目', '耳', '山', '水', '火', '木',
    '金', '土', '日', '月',
  ]
  const bigPool: CharacterPoolRow[] = [
    ...CHARS.slice(0, 10).map((c, i) => ({ character: c, pinyin: [`t1-${i}`], complexity: 1 })),
    ...CHARS.slice(10, 20).map((c, i) => ({ character: c, pinyin: [`t2-${i}`], complexity: 2 })),
    ...CHARS.slice(20).map((c, i) => ({ character: c, pinyin: [`t3-${i}`], complexity: 3 })),
  ]
  const T1 = CHARS.slice(0, 10)
  const T2 = CHARS.slice(10, 20)
  const T3 = CHARS.slice(20)
  const twentyTier1Pool: CharacterPoolRow[] = [...T1, ...T2].map((c, i) => ({ character: c, pinyin: [`t1-${i}`], complexity: 1 }))
  const charsOf = (decision: ReturnType<typeof nextSetDecision>) => decision.body.characters.map((r) => r.character)
  const countIn = (chars: string[], subset: string[]) => chars.filter((c) => subset.includes(c)).length
  const session = (id: string, correct: string[], wrong: string[] = []): SessionHistoryEntry => ({
    sessionId: id,
    score: `${correct.length}/${correct.length + wrong.length}`,
    results: [
      ...correct.map((character) => ({ character, correct: true })),
      ...wrong.map((character) => ({ character, correct: false })),
    ],
  })

  it('first-time attempt for all three games returns exactly 10 (or 16) distinct complexity-1 rows, fallback: false', () => {
    for (const [game, size] of [['char_quest', 10], ['pinyin_quest', 10], ['pinyin_pop', 16]] as const) {
      const decision = nextSetDecision({ history: [], pool: twentyTier1Pool, size, llmOutput: null, game })
      expect(decision.body.fallback).toBe(false)
      expect(decision.body.characters).toHaveLength(size)
      expect(new Set(charsOf(decision)).size).toBe(size)
      expect(decision.body.characters.every((r) => r.complexity === 1)).toBe(true)
    }
  })

  it('80% boundary with full tier-1 coverage promotes to tier 2: 2 review + 8 unseen tier-2 rows = 10', () => {
    const history = [session('s1', T1.slice(0, 8), T1.slice(8))]
    const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: null, game: 'char_quest' })
    const chars = charsOf(decision)
    expect(decision.body.fallback).toBe(true)
    expect(chars).toHaveLength(10)
    expect(new Set(chars).size).toBe(10)
    expect(countIn(chars, T2)).toBe(8)
    expect(countIn(chars, ['九', '十'])).toBe(2)
  })

  it('below 80% retains tier 1 even with full coverage: 2 review + 8 unseen tier-1 rows', () => {
    const history = [session('s1', T1.slice(0, 7), T1.slice(7))]
    const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    const chars = charsOf(decision)
    expect(countIn(chars, T1)).toBe(10)
    expect(countIn(chars, T2)).toBe(0)
  })

  it('100% accuracy without full tier-1 coverage retains tier 1 and serves the unseen tier-1 rows first', () => {
    const history = [session('s1', T1.slice(0, 9))]
    const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: null, game: 'char_quest' })
    const chars = charsOf(decision)
    expect(chars).toHaveLength(10)
    expect(countIn(chars, T1)).toBe(10)
    expect(chars).toContain('十')
  })

  it('a valid LLM set containing the required review items + target-tier rows passes through in LLM order', () => {
    const history = [session('s1', T1.slice(0, 8), T1.slice(8))]
    const llmSet = ['十', T2[0], '九', ...T2.slice(1, 8)]
    const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: llmSet, game: 'pinyin_quest' })
    expect(decision.body.fallback).toBe(false)
    expect(charsOf(decision)).toEqual(llmSet)
  })

  it('an LLM set missing required review items or regressing to tier 1 falls back deterministically', () => {
    const history = [session('s1', T1.slice(0, 8), T1.slice(8))]
    const missingReview = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: T2, game: 'char_quest' })
    expect(missingReview.body.fallback).toBe(true)
    expect(charsOf(missingReview)).toHaveLength(10)
    expect(countIn(charsOf(missingReview), ['九', '十'])).toBe(2)

    const regressed = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: [...T1], game: 'char_quest' })
    expect(regressed.body.fallback).toBe(true)
    expect(countIn(charsOf(regressed), T2)).toBe(8)
  })

  it('a later correct outcome clears an earlier miss from review slots', () => {
    const history = [session('s2', ['九']), session('s1', T1.slice(0, 7), ['八', '九', '十'])]
    const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: null, game: 'char_quest' })
    const chars = charsOf(decision)
    expect(countIn(chars, ['八', '十'])).toBe(2)
    expect(countIn(chars, T1)).toBe(10)
  })

  it('per-quest isolation: high-accuracy tier-1 history in one quest never promotes another quest with unseen tier-1 rows', () => {
    const charHistory = [session('cq-1', T1)]
    const pinyinHistory = [session('pq-1', T1.slice(0, 8), T1.slice(8, 9))] // 8/9, but 十 unseen
    const charSet = nextSetDecision({ history: charHistory, pool: bigPool, size: 10, llmOutput: null, game: 'char_quest' })
    const pinyinSet = nextSetDecision({ history: pinyinHistory, pool: bigPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    expect(countIn(charsOf(charSet), T2)).toBe(10)
    expect(countIn(charsOf(pinyinSet), T2)).toBe(0)
    expect(pinyinSet.body.based_on_sessions).toEqual(['pq-1'])
  })
})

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

  it('no history → ONLY complexity-1 characters, never padded with higher complexity (AC #4)', () => {
    const decision = nextSetDecision({ history: [], pool, size: 5, llmOutput: null })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['一', '三', '二'])
    expect(decision.body.characters.every((r) => r.complexity === 1)).toBe(true)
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

  it('null LLM output → CYJ-107 deterministic review + target-tier fill, fallback: true (AC #7)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: null })
    // 学 (required review) + 爱 (unseen tier 5 above target tier 4) + 三 (non-promoted lower-tier backfill).
    expect(decision.body.characters.map((r) => r.character)).toEqual(['学', '爱', '三'])
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with only unknown characters → fallback: true, never an empty set (AC #6/#7)', () => {
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: ['龘', '齉'] })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['学', '爱'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with fewer valid picks than size → fallback: true (never short-and-silent)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: ['爱', '龘'] })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters.map((r) => r.character)).toEqual(['学', '爱', '三'])
  })

  it('a promoted learner is never padded back down to tier 1 when the pool above tier 1 is sparse', () => {
    const fullHistory: SessionHistoryEntry[] = [
      { sessionId: 's-1', score: '5/5', results: pool.map((row) => ({ character: row.character, correct: true })) },
    ]
    const decision = nextSetDecision({ history: fullHistory, pool, size: 3, llmOutput: null })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['学', '爱'])
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.based_on_sessions).toEqual(['s-1'])
  })

  it('based_on_sessions carries ONLY the ids of the history it was given (cross-user isolation, AC #9)', () => {
    // The transport filters history by the caller's user_id; the decision
    // layer must never invent or retain ids beyond that input.
    const decision = nextSetDecision({ history, pool, size: 1, llmOutput: ['学'] })
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    const empty = nextSetDecision({ history: [], pool, size: 1, llmOutput: null })
    expect(empty.body.based_on_sessions).toEqual([])
  })

  it('cross-user: one user\'s response never references another user\'s sessions (AC #9)', () => {
    // Isolation holds by construction — the transport loads history via
    // recentSessionsPath(sessionDerivedUserId), so the decision layer only
    // ever sees the caller's rows. This test pins the seam: given user A's
    // history, user B's session ids appear nowhere in A's response.
    const historyA: SessionHistoryEntry[] = [
      { sessionId: 'a-1', score: '1/1', results: [{ character: '一', correct: true }] },
    ]
    const historyB: SessionHistoryEntry[] = [
      { sessionId: 'b-1', score: '0/1', results: [{ character: '二', correct: false }] },
    ]
    const decisionA = nextSetDecision({ history: historyA, pool, size: 2, llmOutput: null })
    expect(decisionA.body.based_on_sessions).toEqual(['a-1'])
    expect(decisionA.body.based_on_sessions).not.toContain('b-1')
    const decisionB = nextSetDecision({ history: historyB, pool, size: 2, llmOutput: null })
    expect(decisionB.body.based_on_sessions).toEqual(['b-1'])
    expect(decisionB.body.based_on_sessions).not.toContain('a-1')
  })

  it('at most the latest 10 session ids appear when 12 history entries are passed (AC #1)', () => {
    const twelve: SessionHistoryEntry[] = Array.from({ length: 12 }, (_, i) => ({
      sessionId: `s-${i + 1}`,
      score: '1/1',
      results: [{ character: '一', correct: true }],
    }))
    const decision = nextSetDecision({ history: twelve, pool, size: 2, llmOutput: null })
    expect(decision.body.based_on_sessions).toEqual([
      's-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7', 's-8', 's-9', 's-10',
    ])
  })
})

describe('recentSessionsPath (CYJ-45 read scoping + last-10 selection)', () => {
  // The Edge Function fetches history via this builder verbatim, so these
  // assertions cover the exact query PostgREST receives: the only user the
  // query can return rows for is the session-derived caller.
  const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

  it('targets game_results, newest-first by timestamp, capped at exactly 10 (AC #1)', () => {
    // The select list carries only the columns the row consumer reads — the
    // quoted "timestamp" is needed only in the order clause (PostgREST does
    // not require ordering columns in the select list).
    expect(recentSessionsPath(USER_A, 'char_quest')).toBe(
      `/game_results?user_id=eq.${USER_A}&game_enum=eq.char_quest&select=id,result,score&order="timestamp".desc&limit=10`,
    )
  })

  it('scopes the history query to the caller via user_id=eq.<caller>', () => {
    const path = recentSessionsPath(USER_A, 'char_quest')
    expect(path).toContain(`user_id=eq.${USER_A}`)
    expect(path).not.toContain(USER_B)
  })

  it('two callers get two disjointly-scoped queries — no shared or unscoped read', () => {
    const pathA = recentSessionsPath(USER_A, 'char_quest')
    const pathB = recentSessionsPath(USER_B, 'char_quest')
    expect(pathA).not.toBe(pathB)
    expect(pathA.replace(USER_A, USER_B)).toBe(pathB)
    expect(pathB).toContain(`user_id=eq.${USER_B}`)
    expect(pathB).not.toContain(USER_A)
  })

  // CYJ-49 (AC #8): each game passes only its OWN last-10 results to the Kimi
  // prompt — the game_enum filter is the per-game scoping boundary.
  it('scopes the history query to the requested game via game_enum=eq.<gameType>', () => {
    expect(recentSessionsPath(USER_A, 'char_quest')).toContain('game_enum=eq.char_quest')
    expect(recentSessionsPath(USER_A, 'pinyin_quest')).toContain('game_enum=eq.pinyin_quest')
    expect(recentSessionsPath(USER_A, 'pinyin_pop')).toContain('game_enum=eq.pinyin_pop')
  })

  it('the two games get disjointly-scoped queries for the same caller', () => {
    const charPath = recentSessionsPath(USER_A, 'char_quest')
    const pinyinPath = recentSessionsPath(USER_A, 'pinyin_quest')
    expect(charPath).not.toBe(pinyinPath)
    expect(charPath.replace('char_quest', 'pinyin_quest')).toBe(pinyinPath)
  })
})

describe('gameResultRowToHistoryEntry (CYJ-45 jsonb → history mapping)', () => {
  it("maps a stored row's y/n jsonb to the SessionHistoryEntry shape", () => {
    const entry = gameResultRowToHistoryEntry({ id: 'r-1', score: '1/2', result: { 一: 'y', 学: 'n' } })
    expect(entry).toEqual({
      sessionId: 'r-1',
      score: '1/2',
      results: [
        { character: '一', correct: true },
        { character: '学', correct: false },
      ],
    })
  })

  it('mapped rows feed nextSetDecision unchanged: y/n outcomes drive the 2-item review slots', () => {
    const history = [
      gameResultRowToHistoryEntry({ id: 'r-1', score: '1/3', result: { 一: 'y', 学: 'n', 二: 'n' } }),
    ]
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: null })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['二', '学'])
    expect(decision.body.based_on_sessions).toEqual(['r-1'])
    expect(decision.body.fallback).toBe(true)
  })

  it('an empty mapped history (0 prior rows) keeps the no-history behavior (AC #5)', () => {
    const decision = nextSetDecision({ history: [], pool, size: 2, llmOutput: null })
    expect(decision.body.based_on_sessions).toEqual([])
    expect(decision.body.fallback).toBe(false)
    expect(decision.body.characters.every((r) => r.complexity === 1)).toBe(true)
  })
})

describe('CYJ-67 record → decision round-trip (AC #3)', () => {
  // A completed run persists via gameResultInsertRow (the recordResultDecision
  // path, already live since CYJ-45); the next run's decision must consume it
  // through the same shared modules all three games reuse.
  const USER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const TIMESTAMP = '2026-12-09T10:00:00.000Z'

  for (const game of ['char_quest', 'pinyin_quest', 'pinyin_pop'] as const) {
    it(`a completed ${game} run appears in the history the next decision consumes`, () => {
      const insert = gameResultInsertRow(USER, game, TIMESTAMP, { 一: 'y', 学: 'n' }, '1/2')
      expect(insert.game_enum).toBe(game)
      expect(insert.score).toBe('1/2')
      // PostgREST returns the stored row with its generated id (read back via
      // recentSessionsPath's select list, which now includes score).
      const stored: GameResultRow = { id: `row-${game}`, score: insert.score, result: insert.result }
      expect(recentSessionsPath(USER, game)).toContain('select=id,result,score')
      const entry = gameResultRowToHistoryEntry(stored)
      expect(entry.sessionId).toBe(`row-${game}`)
      expect(entry.score).toBe('1/2')
      const decision = nextSetDecision({
        history: [entry],
        pool,
        size: 1,
        llmOutput: null,
        game,
      })
      // CYJ-107: at size=1 the missed review item 学 leads.
      expect(decision.body.based_on_sessions).toEqual([`row-${game}`])
      expect(decision.body.characters.map((r) => r.character)).toEqual(['学'])
    })
  }
})
