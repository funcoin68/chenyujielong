/**
 * Pure ingest-plan builder for the chinese_characters table.
 *
 * Two hard guarantees (CYJ-40):
 *  - Shape validation ABORTS (throws) before any DB write is attempted —
 *    the CLI must be able to call this with an empty `existing` set and
 *    trust that invalid input never reaches the insert partition.
 *  - Questionable entries (unverifiable strokes, pinyin conflicts) go to
 *    the review list with an explicit reason — never silently dropped.
 */

import { complexityFromStrokes } from './complexity.ts'

export interface CharacterRow {
  character: string
  pinyin: string[]
  complexity: number
}

export interface ReviewEntry {
  character: string
  reason: string
}

export interface IngestPlan {
  insert: CharacterRow[]
  /** Characters already present in the DB (idempotency diff) — skipped. */
  skip: string[]
  /** Excluded from the insert batch, with a reason, for the review report. */
  review: ReviewEntry[]
}

/** Thrown on invalid input shape; the CLI maps this to a non-zero exit. */
export class IngestValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IngestValidationError'
  }
}

function isSingleCharacter(value: unknown): value is string {
  return typeof value === 'string' && Array.from(value).length === 1
}

/**
 * Build the insert/skip/review partitions for one ingest run.
 *
 * @param input        parsed JSON file contents (unknown shape — validated here)
 * @param existing     PKs already in chinese_characters
 * @param expectedCount  exactly this many entries required (default 5000)
 */
export function buildIngestPlan(
  input: unknown,
  existing: ReadonlySet<string>,
  expectedCount = 5000,
): IngestPlan {
  if (!Array.isArray(input)) {
    throw new IngestValidationError('input must be a JSON array of character entries')
  }
  if (input.length !== expectedCount) {
    throw new IngestValidationError(
      `expected exactly ${expectedCount} entries, got ${input.length}`,
    )
  }

  const seen = new Set<string>()
  for (const entry of input) {
    const character = (entry as { character?: unknown })?.character
    if (!isSingleCharacter(character)) {
      throw new IngestValidationError(`entry has no single-character "character": ${JSON.stringify(character)}`)
    }
    if (seen.has(character)) {
      throw new IngestValidationError(`duplicate character in input: ${character}`)
    }
    seen.add(character)

    const pinyin = (entry as { pinyin?: unknown })?.pinyin
    if (!Array.isArray(pinyin) || pinyin.length === 0) {
      throw new IngestValidationError(`entry ${character} has a missing or empty pinyin array`)
    }
  }

  const insert: CharacterRow[] = []
  const skip: string[] = []
  const review: ReviewEntry[] = []

  for (const entry of input as { character: string; pinyin: unknown[]; strokes?: unknown }[]) {
    const { character, pinyin } = entry

    const pinyinValues = pinyin as unknown[]
    const nonString = pinyinValues.find((p) => typeof p !== 'string')
    const emptyValue = pinyinValues.find((p) => typeof p === 'string' && p.length === 0)
    const duplicateValue = pinyinValues.some((p, i) => pinyinValues.indexOf(p) !== i)
    if (nonString !== undefined) {
      review.push({ character, reason: `non-string pinyin value: ${JSON.stringify(nonString)}` })
      continue
    }
    if (emptyValue !== undefined) {
      review.push({ character, reason: 'empty pinyin value' })
      continue
    }
    if (duplicateValue) {
      review.push({ character, reason: 'duplicate pinyin value' })
      continue
    }

    const strokes = entry.strokes
    if (!Number.isInteger(strokes) || (strokes as number) < 1) {
      review.push({ character, reason: `unverifiable stroke count: ${JSON.stringify(strokes)}` })
      continue
    }

    if (existing.has(character)) {
      skip.push(character)
      continue
    }

    insert.push({
      character,
      pinyin: pinyinValues as string[],
      complexity: complexityFromStrokes(strokes as number),
    })
  }

  return { insert, skip, review }
}
