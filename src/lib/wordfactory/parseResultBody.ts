/**
 * CYJ-99 Word Factory result-body parser (AC #6). Accepts one finished
 * 10-question run: { timestamp, result: Record<word, 'y'|'n'>, score: "N/M" }
 * where each key is a 2+-character CJK word. Malformed input maps to 400.
 */

export const MAX_RESULTS = 10
const CJK_WORD_RE = /^[㐀-䶿一-鿿]+$/
const SCORE_PATTERN = /^\d+\/\d+$/

export type WordOutcome = 'y' | 'n'

export interface ParsedWordResult {
  timestamp: string
  result: Record<string, WordOutcome>
  score: string
}

export type ParseWordResultBodyResult =
  | { ok: true; result: ParsedWordResult }
  | { ok: false; reason: string }

export function parseResultBody(input: unknown): ParseWordResultBodyResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reason: 'request body must be a JSON object' }
  }
  const body = input as Record<string, unknown>
  if (typeof body.timestamp !== 'string' || body.timestamp === '' || Number.isNaN(Date.parse(body.timestamp))) {
    return { ok: false, reason: 'timestamp must be a parseable date string' }
  }
  if (typeof body.result !== 'object' || body.result === null || Array.isArray(body.result)) {
    return { ok: false, reason: "result must be an object mapping each word to 'y' or 'n'" }
  }
  const entries = Object.entries(body.result as Record<string, unknown>)
  if (entries.length === 0) return { ok: false, reason: 'result must map at least one word' }
  if (entries.length > MAX_RESULTS) {
    return { ok: false, reason: `result must have at most ${MAX_RESULTS} entries` }
  }
  const result: Record<string, WordOutcome> = {}
  for (const [word, outcome] of entries) {
    if (!CJK_WORD_RE.test(word) || Array.from(word).length < 2) {
      return { ok: false, reason: 'each result word must be a multi-character Chinese word' }
    }
    if (outcome !== 'y' && outcome !== 'n') {
      return { ok: false, reason: "each result value must be 'y' or 'n'" }
    }
    result[word] = outcome
  }
  if (typeof body.score !== 'string' || !SCORE_PATTERN.test(body.score)) {
    return { ok: false, reason: 'score must be text in "N/M" form (e.g. "7/10")' }
  }
  const [correct, total] = body.score.split('/').map(Number)
  const yCount = entries.filter(([, outcome]) => outcome === 'y').length
  if (correct !== yCount || total !== entries.length) {
    return { ok: false, reason: `score must match the result object (${yCount}/${entries.length})` }
  }
  return { ok: true, result: { timestamp: body.timestamp, result, score: body.score } }
}
