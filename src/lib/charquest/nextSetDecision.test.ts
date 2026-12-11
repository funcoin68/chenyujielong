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
    score: '0/1',
    results: [{ character: '二', correct: false }],
  },
]

describe('CYJ-64 first-pinyin-only responses', () => {
  // The DB stores the full reading list per character; the API contract is
  // first-entry-only so the quiz's correct answer is unambiguous (AC #1).
  const polyPool: CharacterPoolRow[] = [
    { character: '好', pinyin: ['hǎo', 'hào'], complexity: 1 },
    { character: '长', pinyin: ['cháng', 'zhǎng'], complexity: 1 },
    { character: '一', pinyin: ['yī'], complexity: 1 },
    { character: '学', pinyin: ['xué'], complexity: 4 },
  ]

  const assertFirstOnly = (rows: CharacterPoolRow[]) => {
    for (const row of rows) {
      expect(row.pinyin).toHaveLength(1)
    }
  }

  it('no-history path exposes only the first pinyin entry per character (AC #1)', () => {
    const decision = nextSetDecision({ history: [], pool: polyPool, size: 3, llmOutput: null })
    expect(decision.status).toBe(200)
    assertFirstOnly(decision.body.characters)
    expect(decision.body.characters.find((r) => r.character === '好')!.pinyin).toEqual(['hǎo'])
    expect(decision.body.characters.find((r) => r.character === '长')!.pinyin).toEqual(['cháng'])
  })

  it('LLM-derived path exposes only the first pinyin entry per character (AC #1)', () => {
    const decision = nextSetDecision({
      history,
      pool: polyPool,
      size: 2,
      llmOutput: ['好', '长'],
    })
    expect(decision.body.fallback).toBe(false)
    assertFirstOnly(decision.body.characters)
    expect(decision.body.characters.map((r) => r.pinyin)).toEqual([['hǎo'], ['cháng']])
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

describe('CYJ-66 pinyin_pop adaptivity (superseded by CYJ-93 caps)', () => {
  // 32-char pool: the first 16 form a completable perfect run (every outcome
  // correct); the last 16 are the fresh material the next set should draw
  // from. All complexity 1 so deterministicSet orders purely by code point.
  const POP_CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八',
    '九', '十', '人', '口', '手', '足', '目', '耳',
    '山', '水', '火', '木', '金', '土', '日', '月',
    '田', '石', '禾', '竹', '米', '刀', '弓', '车',
  ]
  const popPool: CharacterPoolRow[] = POP_CHARS.map((c, i) => ({
    character: c,
    pinyin: [`p${i}`],
    complexity: 1,
  }))
  const PERFECT_CHARS = POP_CHARS.slice(0, 16)
  const FRESH_CHARS = POP_CHARS.slice(16)

  const perfectHistory: SessionHistoryEntry[] = [
    {
      sessionId: 'pp-perfect',
      score: '16/16',
      results: PERFECT_CHARS.map((c) => ({ character: c, correct: true })),
    },
  ]

  const zeroIntersection = (rows: CharacterPoolRow[], chars: string[]) => {
    const excluded = new Set(chars)
    expect(rows.some((r) => excluded.has(r.character))).toBe(false)
  }

  it('perfect 16/16 run + LLM echoes all 16 → CYJ-93 caps at 5 correct repeats + 11 unseen, fallback: true', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: popPool,
      size: 16,
      llmOutput: [...PERFECT_CHARS],
      game: 'pinyin_pop',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.characters).toHaveLength(16)
    expect(decision.body.fallback).toBe(true)
    const chars = decision.body.characters.map((r) => r.character)
    expect(new Set(chars).size).toBe(16)
    expect(chars.filter((c) => PERFECT_CHARS.includes(c))).toHaveLength(5)
    expect(chars.filter((c) => FRESH_CHARS.includes(c))).toHaveLength(11)
  })

  it('perfect run + LLM returns 16 fresh chars → LLM set passes through in order, fallback: false, zero intersection (AC #1)', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: popPool,
      size: 16,
      llmOutput: [...FRESH_CHARS],
      game: 'pinyin_pop',
    })
    expect(decision.body.characters.map((r) => r.character)).toEqual(FRESH_CHARS)
    expect(decision.body.fallback).toBe(false)
    zeroIntersection(decision.body.characters, PERFECT_CHARS)
  })

  it('perfect run + llmOutput: null → CYJ-93 deterministic mix of 5 correct repeats + 11 fresh rows', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: popPool,
      size: 16,
      llmOutput: null,
      game: 'pinyin_pop',
    })
    expect(decision.body.characters).toHaveLength(16)
    expect(decision.body.fallback).toBe(true)
    const chars = decision.body.characters.map((r) => r.character)
    expect(chars.filter((c) => PERFECT_CHARS.includes(c))).toHaveLength(5)
    expect(chars.filter((c) => FRESH_CHARS.includes(c))).toHaveLength(11)
  })

  it('12/16 recent run (4 wrong) + LLM repeats 8 recent → wrong cap 2 exceeded, deterministic fallback', () => {
    const recentChars = POP_CHARS.slice(0, 16)
    const imperfectHistory: SessionHistoryEntry[] = [
      {
        sessionId: 'pp-imperfect',
        score: '12/16',
        results: recentChars.map((c, i) => ({ character: c, correct: i >= 4 })),
      },
    ]
    const llmPicks = [...recentChars.slice(0, 8), ...FRESH_CHARS.slice(0, 8)]
    const decision = nextSetDecision({
      history: imperfectHistory,
      pool: popPool,
      size: 16,
      llmOutput: llmPicks,
      game: 'pinyin_pop',
    })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters).toHaveLength(16)
  })

  it('1 prior run only → no error, 16 rows with ≤1 correct repeat + 15 fresh rows (AC #2)', () => {
    const oneRun: SessionHistoryEntry[] = [
      { sessionId: 'pp-1', score: '1/1', results: [{ character: '一', correct: true }] },
    ]
    const decision = nextSetDecision({
      history: oneRun,
      pool: popPool,
      size: 16,
      llmOutput: null,
      game: 'pinyin_pop',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.based_on_sessions).toEqual(['pp-1'])
    expect(decision.body.characters).toHaveLength(16)
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters[0].character).toBe('一')
  })

  it('pool exhaustion: 16 popped + 2 fresh → 16 distinct rows topped up from rotated seen rows (AC #6)', () => {
    const smallPool = popPool.slice(0, 18)
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: smallPool,
      size: 16,
      llmOutput: null,
      game: 'pinyin_pop',
    })
    expect(decision.body.characters).toHaveLength(16)
    expect(decision.body.fallback).toBe(true)
    const returned = new Set(decision.body.characters.map((r) => r.character))
    expect(returned.size).toBe(16)
    expect(returned.has('山') && returned.has('水')).toBe(true)
  })

  it('char_quest follows the same CYJ-93 cap: perfect run + LLM echoes all 16 → fallback: true with ≤5 repeats', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: popPool,
      size: 16,
      llmOutput: [...PERFECT_CHARS],
    })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters.filter((r) => PERFECT_CHARS.includes(r.character))).toHaveLength(5)
  })
})

describe('CYJ-92 pinyin_quest unseen-first attempts (retakes updated to CYJ-94 3/7 split)', () => {
  // 23-character pool, all complexity 1 so deterministicSet orders by code
  // point. size 10 exercises the CYJ-94 3-correct / 7-incorrect retake target.
  const PQ_CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
    '人', '口', '手', '足', '目', '耳', '山', '水', '火', '木',
    '金', '土', '日',
  ]
  const pqPool: CharacterPoolRow[] = PQ_CHARS.map((c, i) => ({
    character: c,
    pinyin: [`p${i}`],
    complexity: 1,
  }))
  const SIZE = 10
  const SEEN_CHARS = PQ_CHARS.slice(0, 10)
  const UNSEEN_CHARS = PQ_CHARS.slice(10)

  const outcomes = (chars: string[], wrongAt: number[] = []) =>
    chars.map((character, i) => ({ character, correct: !wrongAt.includes(i) }))

  const mostlyCorrectHistory: SessionHistoryEntry[] = [
    { sessionId: 'pq-mostly', score: '7/10', results: outcomes(SEEN_CHARS, [0, 3, 7]) },
  ]
  const perfectHistory: SessionHistoryEntry[] = [
    { sessionId: 'pq-perfect', score: '10/10', results: outcomes(SEEN_CHARS) },
  ]

  const expectCappedMix = (decision: ReturnType<typeof nextSetDecision>, expectedCorrect: number, expectedWrong: number, minUnseen: number) => {
    const chars = decision.body.characters.map((r) => r.character)
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(true)
    expect(chars).toHaveLength(SIZE)
    expect(new Set(chars).size).toBe(SIZE)
    const correctSet = new Set(SEEN_CHARS.filter((c) => !['一', '四', '八'].includes(c)))
    const wrongSet = new Set(['一', '四', '八'])
    expect(chars.filter((c) => correctSet.has(c)).length).toBe(expectedCorrect)
    expect(chars.filter((c) => wrongSet.has(c)).length).toBe(expectedWrong)
    expect(chars.filter((c) => UNSEEN_CHARS.includes(c)).length).toBeGreaterThanOrEqual(minUnseen)
  }

  it('mostly-correct (7/10) prior run + LLM echoes seen chars → 3 correct + 3 wrong + 4 unseen, fallback: true', () => {
    const decision = nextSetDecision({
      history: mostlyCorrectHistory,
      pool: pqPool,
      size: SIZE,
      llmOutput: [...SEEN_CHARS],
      game: 'pinyin_quest',
    })
    expectCappedMix(decision, 3, 3, 4)
    expect(decision.body.based_on_sessions).toEqual(['pq-mostly'])
  })

  it('entirely-correct (10/10) prior run + LLM echoes seen chars → 3 correct + 7 unseen, fallback: true', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: pqPool,
      size: SIZE,
      llmOutput: [...SEEN_CHARS],
      game: 'pinyin_quest',
    })
    const chars = decision.body.characters.map((r) => r.character)
    expect(decision.body.fallback).toBe(true)
    expect(chars.filter((c) => SEEN_CHARS.includes(c))).toHaveLength(3)
    expect(chars.filter((c) => UNSEEN_CHARS.includes(c))).toHaveLength(7)
  })

  it('LLM picks 3 seen + 7 unseen (mixed with duplicates) → LLM order kept, fallback: false', () => {
    const sevenUnseen = UNSEEN_CHARS.slice(0, 7)
    const seenPicks = SEEN_CHARS.slice(0, 3)
    const llmOutput = [seenPicks[0], sevenUnseen[0], sevenUnseen[1], sevenUnseen[0], ...seenPicks.slice(1), ...sevenUnseen.slice(2)]
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: pqPool,
      size: SIZE,
      llmOutput,
      game: 'pinyin_quest',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.characters.map((r) => r.character)).toEqual([seenPicks[0], sevenUnseen[0], sevenUnseen[1], ...seenPicks.slice(1), ...sevenUnseen.slice(2)])
    expect(decision.body.fallback).toBe(false)
  })

  it('CYJ-94: LLM picks 1 seen + 9 unseen (under the 3-correct target) → deterministic 3/7 fallback, fallback: true', () => {
    const decision = nextSetDecision({
      history: perfectHistory,
      pool: pqPool,
      size: SIZE,
      llmOutput: [SEEN_CHARS[0], ...UNSEEN_CHARS.slice(0, 9)],
      game: 'pinyin_quest',
    })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters.filter((r) => SEEN_CHARS.includes(r.character))).toHaveLength(3)
    expect(decision.body.characters.filter((r) => UNSEEN_CHARS.includes(r.character))).toHaveLength(7)
  })

  it('null LLM → unseen rows always lead the shortfall after the previous-run picks', () => {
    const mostly = nextSetDecision({ history: mostlyCorrectHistory, pool: pqPool, size: SIZE, llmOutput: null, game: 'pinyin_quest' })
    const perfect = nextSetDecision({ history: perfectHistory, pool: pqPool, size: SIZE, llmOutput: null, game: 'pinyin_quest' })
    expectCappedMix(mostly, 3, 3, 4)
    const perfectChars = perfect.body.characters.map((r) => r.character)
    expect(perfect.body.fallback).toBe(true)
    expect(perfectChars.filter((c) => UNSEEN_CHARS.includes(c))).toHaveLength(7)
  })

  it('fewer unseen (3) than size (10) → 3 unseen + capped recent picks + other seen fillers, distinct, status 200 (null LLM)', () => {
    // 20 seen + 3 unseen in a 23-row pool.
    const history: SessionHistoryEntry[] = [
      { sessionId: 'pq-1', score: '10/10', results: outcomes(PQ_CHARS.slice(0, 10)) },
      { sessionId: 'pq-2', score: '6/10', results: outcomes(PQ_CHARS.slice(10, 20), [1, 4, 6, 8]) },
    ]
    const unseenTail = PQ_CHARS.slice(20)
    const decision = nextSetDecision({ history, pool: pqPool, size: SIZE, llmOutput: null, game: 'pinyin_quest' })
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(true)
    const chars = decision.body.characters.map((r) => r.character)
    expect(chars).toHaveLength(SIZE)
    expect(new Set(chars).size).toBe(SIZE)
    for (const c of unseenTail) expect(chars).toContain(c)
  })

  it('fewer unseen (3) than size (10) + LLM echoes all-seen correct chars → capped mix + all 3 unseen, status 200', () => {
    const history: SessionHistoryEntry[] = [
      { sessionId: 'pq-1', score: '10/10', results: outcomes(PQ_CHARS.slice(0, 10)) },
      { sessionId: 'pq-2', score: '6/10', results: outcomes(PQ_CHARS.slice(10, 20), [1, 4, 6, 8]) },
    ]
    const decision = nextSetDecision({
      history,
      pool: pqPool,
      size: SIZE,
      llmOutput: [...PQ_CHARS.slice(0, 20)],
      game: 'pinyin_quest',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(true)
    const chars = decision.body.characters.map((r) => r.character)
    expect(chars).toHaveLength(SIZE)
    expect(new Set(chars).size).toBe(SIZE)
    for (const c of PQ_CHARS.slice(20)) expect(chars).toContain(c)
  })

  it('tiny pool (fewer rows than size) with 2 unseen → returns the whole pool (unseen + seen)', () => {
    const tinyPool = pqPool.slice(0, 8)
    const seenTiny = PQ_CHARS.slice(0, 6)
    const decision = nextSetDecision({
      history: [{ sessionId: 'pq-tiny', score: '4/6', results: outcomes(seenTiny, [2, 5]) }],
      pool: tinyPool,
      size: SIZE,
      llmOutput: null,
      game: 'pinyin_quest',
    })
    expect(decision.status).toBe(200)
    const chars = decision.body.characters.map((r) => r.character)
    expect(chars).toHaveLength(8)
    expect(chars).toEqual(expect.arrayContaining(PQ_CHARS.slice(0, 8)))
  })

  it('all eligible characters seen → still returns size rows and rotates consecutive attempts', () => {
    const allSeenPool = pqPool.slice(0, 15)
    const history1: SessionHistoryEntry[] = [
      { sessionId: 'pq-all-1', score: '13/15', results: outcomes(PQ_CHARS.slice(0, 15), [0, 7]) },
    ]
    const run1 = nextSetDecision({ history: history1, pool: allSeenPool, size: SIZE, llmOutput: null, game: 'pinyin_quest' })
    expect(run1.status).toBe(200)
    expect(run1.body.fallback).toBe(true)
    expect(run1.body.characters).toHaveLength(SIZE)

    const run1Chars = run1.body.characters.map((r) => r.character)
    const history2: SessionHistoryEntry[] = [
      history1[0],
      { sessionId: 'pq-all-2', score: '8/10', results: outcomes(run1Chars, [2, 5]) },
    ]
    const run2 = nextSetDecision({ history: history2, pool: allSeenPool, size: SIZE, llmOutput: null, game: 'pinyin_quest' })
    expect(run2.status).toBe(200)
    expect(run2.body.characters).toHaveLength(SIZE)
    expect(run2.body.characters.map((r) => r.character)).not.toEqual(run1Chars)
  })

  it('all eligible characters seen in a tiny pool (pool.length ≤ size) → returns the whole pool', () => {
    const tinyPool = pqPool.slice(0, 6)
    const decision = nextSetDecision({
      history: [{ sessionId: 'pq-all-tiny', score: '6/6', results: outcomes(PQ_CHARS.slice(0, 6)) }],
      pool: tinyPool,
      size: SIZE,
      llmOutput: null,
      game: 'pinyin_quest',
    })
    expect(decision.status).toBe(200)
    const chars = decision.body.characters.map((r) => r.character)
    expect(chars).toHaveLength(6)
    expect(chars).toEqual(expect.arrayContaining(PQ_CHARS.slice(0, 6)))
  })

  it('char_quest and pinyin_pop keep CYJ-93 caps: within-cap LLM picks pass through, and short unseen sets pad with seen fillers', () => {
    const withinCap = [SEEN_CHARS[0], SEEN_CHARS[1], ...UNSEEN_CHARS.slice(0, 8)]
    for (const game of ['char_quest', 'pinyin_pop'] as const) {
      const echoed = nextSetDecision({ history: mostlyCorrectHistory, pool: pqPool, size: SIZE, llmOutput: withinCap, game })
      expect(echoed.body.fallback).toBe(false)
      expect(echoed.body.characters.map((r) => r.character)).toEqual(withinCap)
    }

    const shortHistory: SessionHistoryEntry[] = [
      { sessionId: 'cq-1', score: '10/10', results: outcomes(PQ_CHARS.slice(0, 10)) },
      { sessionId: 'cq-2', score: '6/10', results: outcomes(PQ_CHARS.slice(10, 20), [1, 4, 6, 8]) },
    ]
    const shortSet = nextSetDecision({ history: shortHistory, pool: pqPool, size: SIZE, llmOutput: null, game: 'char_quest' })
    const shortChars = shortSet.body.characters.map((r) => r.character)
    expect(shortChars).toHaveLength(10)
    for (const c of PQ_CHARS.slice(20)) expect(shortChars).toContain(c)
  })
})

describe('CYJ-94 Pinyin Quest 10-question attempts and 3/7 retakes', () => {
  const CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
    '人', '口', '手', '足', '目', '耳', '山', '水', '火', '木',
    '金', '土', '日', '月',
  ]
  const bigPool: CharacterPoolRow[] = CHARS.map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 }))
  const charsOf = (decision: ReturnType<typeof nextSetDecision>) => decision.body.characters.map((r) => r.character)
  const countIn = (chars: string[], subset: string[]) => chars.filter((c) => subset.includes(c)).length
  const outcomes = (chars: string[], wrongAt: number[] = []) =>
    chars.map((character, i) => ({ character, correct: !wrongAt.includes(i) }))

  it('CYJ-94 AC #1: pinyin_quest first-time attempt with ≥10 complexity-1 rows returns exactly 10 distinct rows (fallback: false)', () => {
    const mixedPool = [...bigPool.slice(0, 12), { character: '龘', pinyin: ['dá'], complexity: 9 }]
    const decision = nextSetDecision({ history: [], pool: mixedPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(false)
    const chars = charsOf(decision)
    expect(chars).toHaveLength(10)
    expect(new Set(chars).size).toBe(10)
    expect(decision.body.characters.every((r) => r.complexity === 1)).toBe(true)
  })

  it('CYJ-94 AC #2/#3: pinyin_quest size-10 retake with ≥3 correct + ≥7 incorrect in history[0] returns exactly 3 recent-correct + 7 recent-incorrect', () => {
    const recentCorrect = ['一', '二', '三', '四']
    const recentWrong = ['五', '六', '七', '八', '九', '十', '人', '口']
    const history: SessionHistoryEntry[] = [
      { sessionId: 'latest', score: '4/12', results: outcomes(recentCorrect).concat(outcomes(recentWrong).map((r) => ({ ...r, correct: false }))) },
      { sessionId: 'older', score: '2/2', results: outcomes(['手', '足']) },
    ]

    for (const llmOutput of [null, [...recentCorrect, ...recentWrong, '手', '足']]) {
      const decision = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput, game: 'pinyin_quest' })
      expect(decision.status).toBe(200)
      expect(decision.body.fallback).toBe(true)
      expect(decision.body.based_on_sessions).toEqual(['latest', 'older'])
      const chars = charsOf(decision)
      expect(chars).toHaveLength(10)
      expect(new Set(chars).size).toBe(10)
      expect(countIn(chars, recentCorrect)).toBe(3)
      expect(countIn(chars, recentWrong)).toBe(7)
      expect(countIn(chars, ['手', '足'])).toBe(0)
    }

    // A valid 3-correct + 7-incorrect LLM reply passes through in LLM order.
    const llmSet = ['五', '一', '六', '二', '七', '三', '八', '九', '十', '人']
    const valid = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: llmSet, game: 'pinyin_quest' })
    expect(valid.body.fallback).toBe(false)
    expect(charsOf(valid)).toEqual(llmSet)

    // A 4-correct + 6-incorrect LLM reply violates the 3/7 split → deterministic 3/7.
    const invalid = nextSetDecision({ history, pool: bigPool, size: 10, llmOutput: ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'], game: 'pinyin_quest' })
    expect(invalid.body.fallback).toBe(true)
    expect(countIn(charsOf(invalid), recentCorrect)).toBe(3)
    expect(countIn(charsOf(invalid), recentWrong)).toBe(7)
  })

  it('CYJ-94 AC #4: short correct category (1 correct, 7 incorrect) fills 2 unseen first, then other seen', () => {
    const recentCorrect = ['一']
    const recentWrong = ['二', '三', '四', '五', '六', '七', '八']
    const history: SessionHistoryEntry[] = [
      { sessionId: 'latest', score: '1/8', results: outcomes(recentCorrect).concat(outcomes(recentWrong).map((r) => ({ ...r, correct: false }))) },
      { sessionId: 'older', score: '2/2', results: outcomes(['人', '口']) },
    ]
    // 10 pool rows: 8 recent + 2 unseen (九, 十) → both unseen slots fill the 2 remaining.
    const unseenPool = bigPool.slice(0, 10)
    const withUnseen = nextSetDecision({ history, pool: unseenPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    expect(charsOf(withUnseen)).toHaveLength(10)
    expect(new Set(charsOf(withUnseen)).size).toBe(10)
    expect(charsOf(withUnseen)).toEqual(expect.arrayContaining(['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']))
    expect(countIn(charsOf(withUnseen), ['人', '口'])).toBe(0)

    // Only 1 unseen row (九) in the pool: the last slot comes from older-seen 人.
    const tightPool = [...bigPool.slice(0, 9), bigPool[10]]
    const withSeenFill = nextSetDecision({ history, pool: tightPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    const chars = charsOf(withSeenFill)
    expect(chars).toHaveLength(10)
    expect(new Set(chars).size).toBe(10)
    expect(countIn(chars, ['九'])).toBe(1)
    expect(countIn(chars, ['人', '口'])).toBe(1)
  })

  it('CYJ-94 AC #4: missing incorrect category (3 correct, 0 incorrect) fills 7 unseen, or other seen when unseen run out', () => {
    const recentCorrect = ['一', '二', '三']
    const history: SessionHistoryEntry[] = [{ sessionId: 'latest', score: '3/3', results: outcomes(recentCorrect) }]
    const unseenChars = ['四', '五', '六', '七', '八', '九', '十']
    const olderSeen = ['人', '口', '手', '足']
    const olderHistory: SessionHistoryEntry[] = [
      { sessionId: 'older', score: '4/4', results: outcomes(olderSeen) },
    ]

    const allUnseen = nextSetDecision({ history: [...history, ...olderHistory], pool: bigPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    expect(allUnseen.body.fallback).toBe(true)
    const allChars = charsOf(allUnseen)
    expect(allChars).toHaveLength(10)
    expect(new Set(allChars).size).toBe(10)
    expect(countIn(allChars, recentCorrect)).toBe(3)
    expect(countIn(allChars, unseenChars)).toBe(7)
    expect(countIn(allChars, olderSeen)).toBe(0)

    // Only 4 unseen rows (七..十) in the pool; the remaining 3 slots come from older-seen rows.
    const shortUnseenPool = [...bigPool.slice(0, 3), ...bigPool.slice(6, 10), ...bigPool.slice(10, 14)]
    const filled = nextSetDecision({ history: [...history, ...olderHistory], pool: shortUnseenPool, size: 10, llmOutput: null, game: 'pinyin_quest' })
    const chars = charsOf(filled)
    expect(chars).toHaveLength(10)
    expect(new Set(chars).size).toBe(10)
    expect(countIn(chars, recentCorrect)).toBe(3)
    expect(countIn(chars, CHARS.slice(6, 10))).toBe(4)
    expect(countIn(chars, olderSeen)).toBe(3)
  })
})

describe('CYJ-93 retake reinforcement (33% correct / 66% incorrect caps)', () => {
  const CHARS = [
    '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
    '人', '口', '手', '足', '目', '耳', '山', '水', '火', '木',
    '金', '土', '日', '月',
  ]
  const bigPool: CharacterPoolRow[] = CHARS.map((c, i) => ({ character: c, pinyin: [`p${i}`], complexity: 1 }))
  const rowsOf = (chars: string[]) => chars.map((character) => bigPool.find((r) => r.character === character)!)
  const charsOf = (decision: ReturnType<typeof nextSetDecision>) => decision.body.characters.map((r) => r.character)
  const countIn = (chars: string[], subset: string[]) => chars.filter((c) => subset.includes(c)).length

  it('AC #1: pinyin_quest size=3 with ≥1 correct + ≥2 incorrect returns 1 correct + 2 incorrect even when LLM echoes all-seen', () => {
    const correct = ['一', '二', '三']
    const wrong = ['四', '五', '六', '七']
    const decision = nextSetDecision({
      history: [{ sessionId: 'r1', score: '3/7', results: [...correct.map((c) => ({ character: c, correct: true })), ...wrong.map((c) => ({ character: c, correct: false }))] }],
      pool: bigPool,
      size: 3,
      llmOutput: [...correct, ...wrong],
      game: 'pinyin_quest',
    })
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(true)
    const chars = charsOf(decision)
    expect(chars).toHaveLength(3)
    expect(new Set(chars).size).toBe(3)
    expect(countIn(chars, correct)).toBe(1)
    expect(countIn(chars, wrong)).toBe(2)
  })

  it('AC #2a: short correct category (0 correct, ≥2 incorrect) fills from unseen eligible characters before other seen', () => {
    const wrong = ['一', '二', '三']
    const decision = nextSetDecision({
      history: [{ sessionId: 'r1', score: '0/3', results: wrong.map((character) => ({ character, correct: false })) }],
      pool: bigPool,
      size: 3,
      llmOutput: null,
      game: 'pinyin_quest',
    })
    const chars = charsOf(decision)
    expect(chars).toHaveLength(3)
    expect(countIn(chars, wrong)).toBe(2)
    expect(countIn(chars, CHARS.slice(3))).toBe(1)
  })

  it('AC #2b: short incorrect category (1 correct, 1 incorrect) fills unseen first, then other seen eligible rows — 3 distinct', () => {
    // Unseen = 五, 六 (2 rows) < 3-question shortfall of 2? Here shortfall is 1:
    // use a pool where only 1 unseen remains so the last slot comes from other seen rows.
    const pool = rowsOf(['一', '二', '三', '四'])
    const history: SessionHistoryEntry[] = [
      { sessionId: 'r1', score: '1/2', results: [{ character: '一', correct: true }, { character: '二', correct: false }] },
      { sessionId: 'r2', score: '0/1', results: [{ character: '三', correct: false }] },
    ]
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: null, game: 'pinyin_quest' })
    expect(decision.status).toBe(200)
    expect(decision.body.fallback).toBe(true)
    const chars = charsOf(decision)
    expect(new Set(chars).size).toBe(3)
    expect(chars).toEqual(expect.arrayContaining(['一', '二', '四']))
  })

  it('AC #3: first-time runs for all three games keep unseen-first complexity-1 selection (size=3 pinyin_quest, fallback: false)', () => {
    const mixedPool = [...bigPool.slice(0, 3), { character: '龘', pinyin: ['dá'], complexity: 9 }]
    for (const [game, size] of [['char_quest', 2], ['pinyin_quest', 3], ['pinyin_pop', 2]] as const) {
      const decision = nextSetDecision({ history: [], pool: mixedPool, size, llmOutput: null, game })
      expect(decision.body.fallback).toBe(false)
      expect(decision.body.characters).toHaveLength(size)
      expect(decision.body.characters.every((r) => r.complexity === 1)).toBe(true)
    }
  })

  it('AC #4: exhausted pool (1/1 correct, 0 incorrect, all seen) still returns 3 distinct repeats and rotates; tiny pool returns whole pool', () => {
    const smallPool = rowsOf(['一', '二', '三', '四'])
    const history1 = [{ sessionId: 'r1', score: '1/1', results: [{ character: '一', correct: true }] }]
    const run1 = nextSetDecision({ history: history1, pool: smallPool, size: 3, llmOutput: null, game: 'pinyin_quest' })
    expect(run1.status).toBe(200)
    expect(new Set(charsOf(run1)).size).toBe(3)

    const history2 = [
      { sessionId: 'r2', score: '2/3', results: [{ character: '二', correct: true }, { character: '三', correct: true }, { character: '四', correct: false }] },
      ...history1,
    ]
    const run2 = nextSetDecision({ history: history2, pool: smallPool, size: 3, llmOutput: null, game: 'pinyin_quest' })
    expect(run2.status).toBe(200)
    expect(new Set(charsOf(run2)).size).toBe(3)
    expect(charsOf(run2)).not.toEqual(charsOf(run1))

    const tiny = nextSetDecision({ history: history1, pool: rowsOf(['一', '二']), size: 3, llmOutput: null, game: 'pinyin_quest' })
    expect(tiny.status).toBe(200)
    expect(charsOf(tiny)).toHaveLength(2)
  })

  it('scaled caps: 6 correct + 4 wrong yields ≤2 correct + ≤2 wrong from that run (size 10 and 16), topped up with unseen; pinyin_pop returns 16 distinct rows', () => {
    const correct = CHARS.slice(0, 6)
    const wrong = CHARS.slice(6, 10)
    const history = [{ sessionId: 'r1', score: '6/10', results: [...correct.map((character) => ({ character, correct: true })), ...wrong.map((character) => ({ character, correct: false }))] }]
    for (const [game, size] of [['char_quest', 10], ['pinyin_pop', 16]] as const) {
      const echoed = nextSetDecision({ history, pool: bigPool, size, llmOutput: [...correct, ...wrong], game })
      expect(echoed.body.fallback).toBe(true)
      const chars = charsOf(echoed)
      expect(new Set(chars).size).toBe(size)
      expect(countIn(chars, correct)).toBeLessThanOrEqual(2)
      expect(countIn(chars, wrong)).toBeLessThanOrEqual(2)
      expect(countIn(chars, CHARS.slice(10))).toBeGreaterThan(0)
    }
  })

  it('LLM set within caps passes through (fallback: false); exceeding the correct cap falls back (fallback: true)', () => {
    const history = [{ sessionId: 'r1', score: '2/4', results: [{ character: '一', correct: true }, { character: '二', correct: true }, { character: '三', correct: false }, { character: '四', correct: false }] }]
    const within = nextSetDecision({ history, pool: bigPool, size: 3, llmOutput: ['一', '三', '五'], game: 'pinyin_quest' })
    expect(within.body.fallback).toBe(false)
    expect(charsOf(within)).toEqual(['一', '三', '五'])

    const overCap = nextSetDecision({ history, pool: bigPool, size: 3, llmOutput: ['一', '二', '五'], game: 'pinyin_quest' })
    expect(overCap.body.fallback).toBe(true)
    expect(countIn(charsOf(overCap), ['一', '二'])).toBe(1)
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

  it('null LLM output → CYJ-93 deterministic reinforcement + unseen fill, fallback: true (AC #7)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: null })
    // 一 (recent correct, cap 1) + 学 (recent wrong, cap 1) + 三 (unseen).
    expect(decision.body.characters.map((r) => r.character)).toEqual(['一', '学', '三'])
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with only unknown characters → fallback: true, never an empty set (AC #6/#7)', () => {
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: ['龘', '齉'] })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['一', '学'])
    expect(decision.body.fallback).toBe(true)
  })

  it('LLM output with fewer valid picks than size → fallback: true (never short-and-silent)', () => {
    const decision = nextSetDecision({ history, pool, size: 3, llmOutput: ['爱', '龘'] })
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.characters.map((r) => r.character)).toEqual(['一', '学', '三'])
  })

  it('fallback never returns empty: exhausted pool repeats rotated characters within caps (AC #7)', () => {
    const fullHistory: SessionHistoryEntry[] = [
      { sessionId: 's-1', score: '5/5', results: pool.map((row) => ({ character: row.character, correct: true })) },
    ]
    const decision = nextSetDecision({ history: fullHistory, pool, size: 3, llmOutput: null })
    // Cap 1 recent correct (二 at rotation offset 5 % 3 = 2; 三 sorts before 二) + 2 seen fillers.
    expect(decision.body.characters.map((r) => r.character)).toEqual(['二', '学', '爱'])
    expect(decision.body.characters.length).toBeGreaterThan(0)
    expect(decision.body.fallback).toBe(true)
    expect(decision.body.based_on_sessions).toEqual(['s-1'])
  })

  it('based_on_sessions carries ONLY the ids of the history it was given (cross-user isolation, AC #9)', () => {
    // The transport filters history by the caller's user_id; the decision
    // layer must never invent or retain ids beyond that input.
    const decision = nextSetDecision({ history, pool, size: 1, llmOutput: ['爱'] })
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

  it('only the last 5 session ids appear when more history exists (transport limits; decision passes through)', () => {
    const five: SessionHistoryEntry[] = ['s-1', 's-2', 's-3', 's-4', 's-5'].map((id) => ({
      sessionId: id,
      score: '1/2',
      results: [{ character: '一', correct: true }],
    }))
    const decision = nextSetDecision({ history: five, pool, size: 1, llmOutput: ['爱'] })
    expect(decision.body.based_on_sessions).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5'])
  })
})

describe('recentSessionsPath (CYJ-45 read scoping + last-5 selection)', () => {
  // The Edge Function fetches history via this builder verbatim, so these
  // assertions cover the exact query PostgREST receives: the only user the
  // query can return rows for is the session-derived caller.
  const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

  it('targets game_results, newest-first by timestamp, capped at exactly 5 (AC #4/#5)', () => {
    // The select list carries only the columns the row consumer reads — the
    // quoted "timestamp" is needed only in the order clause (PostgREST does
    // not require ordering columns in the select list).
    expect(recentSessionsPath(USER_A, 'char_quest')).toBe(
      `/game_results?user_id=eq.${USER_A}&game_enum=eq.char_quest&select=id,result,score&order="timestamp".desc&limit=5`,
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

  // CYJ-49 (AC #8): each game passes only its OWN last-5 results to the Kimi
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

  it('mapped rows feed nextSetDecision unchanged: y/n outcomes drive the CYJ-93 caps', () => {
    const history = [
      gameResultRowToHistoryEntry({ id: 'r-1', score: '1/3', result: { 一: 'y', 学: 'n', 二: 'n' } }),
    ]
    const decision = nextSetDecision({ history, pool, size: 2, llmOutput: null })
    expect(decision.body.characters.map((r) => r.character)).toEqual(['一', '学'])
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
      // CYJ-93: at size=1 the recent correct pick 一 leads (cap 1, wrong cap 0).
      expect(decision.body.based_on_sessions).toEqual([`row-${game}`])
      expect(decision.body.characters.map((r) => r.character)).toEqual(['一'])
    })
  }
})
