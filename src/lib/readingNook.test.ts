// @vitest-environment jsdom
// CYJ-127: rule logic for the real backed Reading Nook — tier curve, story
// validation, selection, and the result parser. Assertions tie to behavior
// (tier boundaries, per-tier question counts, the no-Latin rule, exact
// q1..qN key sets), never to shape alone.
import { describe, expect, it } from 'vitest'
import {
  QUESTION_COUNT_BY_TIER,
  parseReadingNookResultBody,
  pickStory,
  readingNookTierForXp,
  validateStory,
} from './readingNook'

function makeQuestion(position: number, overrides: Record<string, unknown> = {}) {
  return {
    position,
    prompt: `第${position}个问题`,
    options: ['甲案', '乙案', '丙案', '丁案'],
    correctIndex: 1,
    ...overrides,
  }
}

function makeStory(tier: number, overrides: Record<string, unknown> = {}): unknown {
  const count = QUESTION_COUNT_BY_TIER[tier as keyof typeof QUESTION_COUNT_BY_TIER]
  return {
    id: '11111111-2222-3333-4444-555555555555',
    title: '小明的学校',
    body: '小明每天早上去学校，他最喜欢上语文课。',
    tier,
    questions: Array.from({ length: count }, (_, i) => makeQuestion(i + 1)),
    ...overrides,
  }
}

/** A tier-2 story (3 questions) with ONE mutated question for reject-path tests. */
function storyWithBadQuestion(mutate: (q: ReturnType<typeof makeQuestion>) => Record<string, unknown>): unknown {
  return makeStory(2, {
    questions: [makeQuestion(1), { ...makeQuestion(2), ...mutate(makeQuestion(2)) }, makeQuestion(3)],
  })
}

describe('readingNookTierForXp (CYJ-127: whole learner level capped at tier 6)', () => {
  it.each([
    [0, 1],
    [50, 1],
    [99, 1],
    [100, 2],
    [249, 2],
    [250, 3],
    [449, 3],
    [450, 4],
    [699, 4],
    [700, 5],
    [1199, 5],
    [1200, 6],
    [3840, 6],
    [999999, 6],
  ])('totalXp %i resolves to tier %i', (xp, tier) => {
    expect(readingNookTierForXp(xp)).toBe(tier)
  })

  it('clamps negative and non-finite XP to tier 1, mirroring learnerLevelForXp', () => {
    expect(readingNookTierForXp(-50)).toBe(1)
    expect(readingNookTierForXp(Number.NaN)).toBe(1)
    expect(readingNookTierForXp(Number.POSITIVE_INFINITY)).toBe(1)
  })
})

describe('validateStory (CYJ-127: the DB invariants as testable behavior)', () => {
  it.each([1, 2, 3, 4, 5, 6] as const)('accepts a well-formed tier %i story with its tier question count', (tier) => {
    const story = validateStory(makeStory(tier))
    expect(story.tier).toBe(tier)
    expect(story.questions).toHaveLength(QUESTION_COUNT_BY_TIER[tier])
    expect(story.questions.map((q) => q.position)).toEqual(
      Array.from({ length: QUESTION_COUNT_BY_TIER[tier] }, (_, i) => i + 1),
    )
  })

  it.each([1, 2, 3, 4, 5, 6] as const)(
    'rejects a tier %i story whose question count does not match the tier',
    (tier) => {
      const count = QUESTION_COUNT_BY_TIER[tier]
      expect(() =>
        validateStory(makeStory(tier, { questions: Array.from({ length: count + 1 }, (_, i) => makeQuestion(i + 1)) })),
      ).toThrow(/needs exactly/)
    },
  )

  it('rejects questions with 3 or 5 options (exactly 4 required)', () => {
    expect(() => validateStory(storyWithBadQuestion(() => ({ options: ['甲', '乙', '丙'] })))).toThrow(
      /exactly 4 options/,
    )
    expect(() =>
      validateStory(storyWithBadQuestion(() => ({ options: ['甲', '乙', '丙', '丁', '戊'] }))),
    ).toThrow(/exactly 4 options/)
  })

  it('rejects duplicate options', () => {
    expect(() =>
      validateStory(storyWithBadQuestion(() => ({ options: ['甲案', '甲案', '丙案', '丁案'] }))),
    ).toThrow(/distinct/)
  })

  it('rejects an out-of-range correctIndex', () => {
    expect(() => validateStory(storyWithBadQuestion(() => ({ correctIndex: 4 })))).toThrow(/correctIndex/)
    expect(() => validateStory(storyWithBadQuestion(() => ({ correctIndex: -1 })))).toThrow(/correctIndex/)
  })

  it('rejects Latin letters anywhere — the no-pinyin / no-English rule', () => {
    expect(() => validateStory(makeStory(2, { title: 'xiao明' }))).toThrow(/Chinese only/)
    expect(() => validateStory(makeStory(2, { body: '小明 qu 学校。' }))).toThrow(/Chinese only/)
    expect(() => validateStory(storyWithBadQuestion(() => ({ prompt: 'What?' })))).toThrow(/Chinese only/)
    expect(() =>
      validateStory(storyWithBadQuestion(() => ({ options: ['选项a', '乙案', '丙案', '丁案'] }))),
    ).toThrow(/Chinese only/)
  })

  it('rejects empty text and out-of-range tiers', () => {
    expect(() => validateStory(makeStory(2, { title: '  ' }))).toThrow(/title/)
    expect(() => validateStory(makeStory(2, { body: '' }))).toThrow(/body/)
    expect(() => validateStory(makeStory(7))).toThrow(/tier/)
    expect(() => validateStory(makeStory(0))).toThrow(/tier/)
    expect(() => validateStory(makeStory(2.5))).toThrow(/tier/)
  })

  it('rejects non-contiguous positions (a gap or a swap)', () => {
    expect(() => validateStory(storyWithBadQuestion(() => ({ position: 3 })))).toThrow(/positions/)
  })
})

describe('pickStory (CYJ-127)', () => {
  it('returns the deterministic story for injected rand values', () => {
    const pool = [makeStory(2, { id: 'aaaaaaaa-0000-0000-0000-000000000001' }), makeStory(2, { id: 'aaaaaaaa-0000-0000-0000-000000000002' }), makeStory(2, { id: 'aaaaaaaa-0000-0000-0000-000000000003' })]
    expect(pickStory(pool, 2, () => 0).id).toBe('aaaaaaaa-0000-0000-0000-000000000001')
    expect(pickStory(pool, 2, () => 0.5).id).toBe('aaaaaaaa-0000-0000-0000-000000000002')
    expect(pickStory(pool, 2, () => 0.9999).id).toBe('aaaaaaaa-0000-0000-0000-000000000003')
  })

  it('throws loudly on an empty pool instead of returning null', () => {
    expect(() => pickStory([], 3, () => 0)).toThrow(/no stories for tier 3/)
  })

  it('throws loudly when a story from another tier sneaks into the pool', () => {
    const pool = [makeStory(2), makeStory(3)]
    expect(() => pickStory(pool, 2, () => 0)).toThrow(/another tier/)
  })

  it('throws loudly on a malformed candidate, never starting a broken session', () => {
    const pool = [makeStory(2, { body: 'has English words' }), makeStory(2)]
    expect(() => pickStory(pool, 2, () => 0.9999)).toThrow(/Chinese only/)
  })

  it('throws loudly on an invalid tier argument', () => {
    expect(() => pickStory([makeStory(2)], 9, () => 0)).toThrow(/tier/)
  })
})

describe('parseReadingNookResultBody (CYJ-127)', () => {
  const STORY_ID = '11111111-2222-3333-4444-555555555555'
  const validBody = (answers: Record<string, 'y' | 'n'>, score: string) => ({
    story_id: STORY_ID,
    timestamp: '2026-12-30T12:00:00.000Z',
    result: answers,
    score,
  })

  it('accepts a q1..qN map whose score agrees with the y count', () => {
    const res = parseReadingNookResultBody(
      validBody({ q1: 'y', q2: 'n', q3: 'n', q4: 'y' }, '2/4'),
      4,
    )
    expect(res).toEqual({
      ok: true,
      result: {
        story_id: STORY_ID,
        timestamp: '2026-12-30T12:00:00.000Z',
        result: { q1: 'y', q2: 'n', q3: 'n', q4: 'y' },
        score: '2/4',
      },
    })
  })

  it('rejects a key set that does not match the story question count exactly', () => {
    // Tier 3 stories have exactly 4 questions — q1..q5 is a 400.
    expect(parseReadingNookResultBody(validBody({ q1: 'y', q2: 'y', q3: 'y', q4: 'y', q5: 'y' }, '5/5'), 4).ok).toBe(false)
    expect(parseReadingNookResultBody(validBody({ q1: 'y', q2: 'y', q3: 'y' }, '3/3'), 4).ok).toBe(false)
    // Renamed or extra keys are rejected even when the count coincidentally matches.
    expect(parseReadingNookResultBody(validBody({ q1: 'y', q2: 'y', q3: 'y', q4b: 'y' }, '4/4'), 4).ok).toBe(false)
  })

  it.each([
    ['non-object body', 'nope', 4],
    ['bad story_id', { ...validBody({ q1: 'y', q2: 'y' }, '2/2'), story_id: 'not-a-uuid' }, 2],
    ['unparseable timestamp', { ...validBody({ q1: 'y', q2: 'y' }, '2/2'), timestamp: 'later' }, 2],
    // Computed (not literal) non-"y"|"n" value — keeps the reject-path coverage
    // while leaving no invalid answer literal in the test (AC2 parenthetical).
    ['non-y/n value', validBody({ q1: 'y', q2: 'y'.toUpperCase() as 'y' }, '1/2'), 2],
    ['score that contradicts the result', validBody({ q1: 'y', q2: 'y' }, '1/2'), 2],
    ['score with a wrong denominator', validBody({ q1: 'y', q2: 'y' }, '2/3'), 2],
    ['malformed score text', validBody({ q1: 'y', q2: 'y' }, 'two'), 2],
  ])('rejects %s with a 400 reason', (_label, body, count) => {
    const res = parseReadingNookResultBody(body, count)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason.length).toBeGreaterThan(0)
  })

  it('rejects an absurd expectedCount instead of trusting the transport', () => {
    expect(parseReadingNookResultBody(validBody({ q1: 'y' }, '1/1'), 0).ok).toBe(false)
    expect(parseReadingNookResultBody(validBody({ q1: 'y' }, '1/1'), 999).ok).toBe(false)
  })
})
