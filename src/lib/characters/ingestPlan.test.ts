import { describe, it, expect } from 'vitest'
import { buildIngestPlan, IngestValidationError } from './ingestPlan.ts'

const EXPECTED_COUNT = 5000

interface RawEntry {
  character: string
  pinyin: string[]
  strokes: number
}

/** Build a syntactically valid 5000-entry input, then apply mutations. */
function makeInput(mutations: (entries: RawEntry[]) => void = () => {}): unknown {
  const entries: RawEntry[] = []
  for (let i = 0; i < EXPECTED_COUNT; i++) {
    const cp = 0x4e00 + i
    entries.push({
      character: String.fromCodePoint(cp),
      pinyin: [`pin${i}`],
      strokes: (i % 20) + 1,
    })
  }
  mutations(entries)
  return entries
}

describe('buildIngestPlan validation (aborts before any DB write)', () => {
  it('rejects input whose top level is not an array', () => {
    expect(() => buildIngestPlan({}, new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
    expect(() => buildIngestPlan('nope', new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
  })

  it('rejects a count other than exactly 5000', () => {
    const tooFew = (makeInput() as RawEntry[]).slice(0, EXPECTED_COUNT - 1)
    expect(() => buildIngestPlan(tooFew, new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
  })

  it('rejects duplicate characters in the input', () => {
    const input = makeInput((entries) => {
      entries[1].character = entries[0].character
    })
    expect(() => buildIngestPlan(input, new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
  })

  it('rejects entries whose character is not a single character', () => {
    const input = makeInput((entries) => {
      entries[0].character = 'ab'
    })
    expect(() => buildIngestPlan(input, new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
  })

  it('rejects entries with a missing or empty pinyin array', () => {
    const input = makeInput((entries) => {
      entries[0].pinyin = []
    })
    expect(() => buildIngestPlan(input, new Set(), EXPECTED_COUNT)).toThrow(IngestValidationError)
  })
})

describe('buildIngestPlan classification (review, never silently dropped)', () => {
  it('routes entries with unverifiable stroke counts to review with a reason', () => {
    const input = makeInput((entries) => {
      entries[0].strokes = 0
      entries[1].strokes = 2.5
      delete (entries[2] as Partial<RawEntry>).strokes
    })
    const plan = buildIngestPlan(input, new Set(), EXPECTED_COUNT)
    expect(plan.review).toHaveLength(3)
    expect(plan.review.map((r) => r.character)).toContain((input as RawEntry[])[0].character)
    expect(plan.review.every((r) => r.reason.length > 0)).toBe(true)
    expect(
      plan.insert.some((row) => row.character === (input as RawEntry[])[0].character),
    ).toBe(false)
  })

  it('routes entries with conflicting pinyin values to review with a reason', () => {
    const input = makeInput((entries) => {
      entries[0].pinyin = ['a', 'a'] // duplicate
      entries[1].pinyin = ['b', '']
      entries[2].pinyin = ['ok', 7 as unknown as string]
    })
    const plan = buildIngestPlan(input, new Set(), EXPECTED_COUNT)
    expect(plan.review).toHaveLength(3)
    expect(plan.review.every((r) => r.reason.length > 0)).toBe(true)
    expect(
      plan.insert.some((row) => row.character === (input as RawEntry[])[2].character),
    ).toBe(false)
  })

  it('computes complexity on insert rows', () => {
    const input = makeInput((entries) => {
      entries[0].strokes = 1
      entries[1].strokes = 16
    })
    const plan = buildIngestPlan(input, new Set(), EXPECTED_COUNT)
    expect(plan.insert.find((r) => r.character === (input as RawEntry[])[0].character)?.complexity).toBe(1)
    expect(plan.insert.find((r) => r.character === (input as RawEntry[])[1].character)?.complexity).toBe(6)
  })

  it('partitions insert + skip + review account for every input entry', () => {
    const input = makeInput((entries) => {
      delete (entries[0] as Partial<RawEntry>).strokes
    })
    const plan = buildIngestPlan(input, new Set(), EXPECTED_COUNT)
    expect(plan.insert.length + plan.skip.length + plan.review.length).toBe(EXPECTED_COUNT)
  })
})

describe('buildIngestPlan idempotency diff', () => {
  it('second run against a fully-populated DB inserts nothing and skips everything insertable', () => {
    const input = makeInput((entries) => {
      delete (entries[0] as Partial<RawEntry>).strokes
    })
    const first = buildIngestPlan(input, new Set(), EXPECTED_COUNT)
    const existing = new Set(first.insert.map((r) => r.character))
    const second = buildIngestPlan(input, existing, EXPECTED_COUNT)
    expect(second.insert).toEqual([])
    expect(second.skip).toHaveLength(first.insert.length)
    expect(second.review).toHaveLength(1)
  })

  it('skips only the characters already present', () => {
    const input = makeInput()
    const existing = new Set([(input as RawEntry[])[0].character])
    const plan = buildIngestPlan(input, existing, EXPECTED_COUNT)
    expect(plan.skip).toEqual([(input as RawEntry[])[0].character])
    expect(plan.insert).toHaveLength(EXPECTED_COUNT - 1)
  })
})
