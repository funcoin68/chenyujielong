/**
 * Pure Word Factory ingestion planner (CYJ-101).
 *
 * Guarantees:
 *  - Row shape is validated BEFORE any translation or DB write; invalid input
 *    throws WordIngestValidationError so the CLI aborts with zero writes.
 *  - Already-English meanings pass through unchanged (no translator call).
 *  - Han-containing meanings are translated via the injected translateMeaning
 *    and re-validated as English-only before entering insert/update.
 *  - Untranslatable or residual-Han results land in `failed` with an explicit
 *    reason — never saved and never fallen back to the mixed-language input.
 */
import { isEnglishOnlyMeaning } from './englishMeaning.ts'
import type { WordFactoryWordRow } from './nextSetDecision.ts'

export type TranslateMeaning = (word: string, meaning: string) => Promise<string | null>

export interface FailedWordEntry {
  word: string
  meaning: string
  reason: string
}

export interface WordIngestPlan {
  /** Valid rows whose word is not yet in the bank. */
  insert: WordFactoryWordRow[]
  /** Valid rows whose word already exists in the bank. */
  update: WordFactoryWordRow[]
  /** Excluded from every write, with an explicit reason for the report. */
  failed: FailedWordEntry[]
}

export class WordIngestValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WordIngestValidationError'
  }
}

const CJK_WORD_RE = /^[㐀-䶿一-鿿]+$/u
const SINGLE_CJK_RE = /^[㐀-䶿一-鿿]$/u

type ValidatedRow = WordFactoryWordRow

function validateRow(entry: unknown, index: number): ValidatedRow {
  const row = entry as Partial<Record<'word' | 'meaning' | 'candidates' | 'complexity', unknown>> | null
  const word = row?.word
  if (typeof word !== 'string' || Array.from(word).length < 2 || !CJK_WORD_RE.test(word)) {
    throw new WordIngestValidationError(
      `entry ${index} has an invalid multi-character CJK "word": ${JSON.stringify(word)}`,
    )
  }
  const meaning = row?.meaning
  if (typeof meaning !== 'string') {
    throw new WordIngestValidationError(`entry ${word} has a non-string "meaning"`)
  }
  const candidates = row?.candidates
  const chars = Array.from(word)
  if (
    !Array.isArray(candidates) ||
    candidates.length === 0 ||
    !candidates.every((c): c is string => typeof c === 'string' && SINGLE_CJK_RE.test(c)) ||
    new Set(candidates).size !== candidates.length ||
    !chars.slice(1).every((c) => candidates.includes(c)) ||
    !candidates.some((c) => !chars.includes(c))
  ) {
    throw new WordIngestValidationError(`entry ${word} has an invalid "candidates" bank`)
  }
  const complexity = row?.complexity
  if (typeof complexity !== 'number' || !Number.isInteger(complexity) || complexity < 1 || complexity > 3) {
    throw new WordIngestValidationError(`entry ${word} has an invalid "complexity" (must be an integer 1–3)`)
  }
  return { word, meaning, candidates: [...candidates], complexity }
}

/**
 * Build the insert/update/failed partitions for one Word Factory ingest run.
 *
 * @param input            parsed JSON array of { word, meaning, candidates, complexity }
 * @param existing         words already present in public.word_factory_words
 * @param translateMeaning injected Chinese-gloss -> English-only translator
 */
export async function buildWordIngestPlan(
  input: unknown,
  existing: ReadonlySet<string>,
  translateMeaning: TranslateMeaning,
): Promise<WordIngestPlan> {
  if (!Array.isArray(input)) {
    throw new WordIngestValidationError('input must be a JSON array of word entries')
  }
  const rows: ValidatedRow[] = []
  const seen = new Set<string>()
  for (let i = 0; i < input.length; i++) {
    const row = validateRow(input[i], i)
    if (seen.has(row.word)) {
      throw new WordIngestValidationError(`duplicate word in input: ${row.word}`)
    }
    seen.add(row.word)
    rows.push(row)
  }

  const insert: WordFactoryWordRow[] = []
  const update: WordFactoryWordRow[] = []
  const failed: FailedWordEntry[] = []

  for (const row of rows) {
    if (isEnglishOnlyMeaning(row.meaning)) {
      const target = existing.has(row.word) ? update : insert
      target.push(row)
      continue
    }
    if (row.meaning.trim().length === 0) {
      failed.push({ word: row.word, meaning: row.meaning, reason: 'meaning is empty' })
      continue
    }

    let translated: string | null
    try {
      translated = await translateMeaning(row.word, row.meaning)
    } catch (err) {
      failed.push({
        word: row.word,
        meaning: row.meaning,
        reason: `translation error: ${err instanceof Error ? err.message : String(err)}`,
      })
      continue
    }
    if (translated === null) {
      failed.push({ word: row.word, meaning: row.meaning, reason: 'translation returned no result' })
      continue
    }
    if (!isEnglishOnlyMeaning(translated)) {
      failed.push({
        word: row.word,
        meaning: row.meaning,
        reason:
          translated.trim().length === 0
            ? 'translated meaning is empty'
            : 'translated meaning is not English-only (still contains Han characters)',
      })
      continue
    }
    const target = existing.has(row.word) ? update : insert
    target.push({ ...row, meaning: translated.trim() })
  }

  return { insert, update, failed }
}
