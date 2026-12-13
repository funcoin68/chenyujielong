/**
 * CYJ-105 Dictation Pro next-set decision layer. Transport-free so Vitest and
 * the Deno dictation-pro Edge Function share it verbatim. Reads ONLY the
 * caller's last-5 dictation_pro game_results rows, flattens them into Word
 * Factory's history shape, and reuses CYJ-102's reinforcement selector (up to
 * 4 missed-first seen words, then unseen, then least-recently-seen refill)
 * without an LLM call.
 */
import { buildDictationBank, validateDictationSet, type DictationQuestion } from '../dictationPro.ts'
import {
  nextSetDecision,
  type WordAnswerHistoryRow,
  type WordFactoryWordRow,
} from '../wordfactory/nextSetDecision.ts'

export interface DictationHistoryRow {
  id: string
  timestamp: string
  result: Record<string, 'y' | 'n'>
}

/** PostgREST path for the caller's last-5 Dictation Pro runs (never word_factory). */
export function dictationHistoryPath(userId: string): string {
  return (
    `/game_results?user_id=eq.${encodeURIComponent(userId)}` +
    '&game_enum=eq.dictation_pro&select=id,timestamp,result&order="timestamp".desc&limit=5'
  )
}

export function flattenDictationHistory(rows: readonly DictationHistoryRow[]): WordAnswerHistoryRow[] {
  return rows.flatMap((row) =>
    Object.entries(row.result).map(([word, outcome]) => ({
      word,
      correct: outcome === 'y',
      answered_at: row.timestamp,
    })),
  )
}

/**
 * Builds a validated 10-question Dictation Pro set with full character banks.
 * Throws loudly when fewer than 10 distinct eligible words exist (rule 12) —
 * the Edge Function maps that to a 500, never a short or fixture-filled set.
 */
export function buildDictationSet(
  rows: readonly DictationHistoryRow[],
  pool: readonly WordFactoryWordRow[],
  eligibleComplexities: readonly number[],
  rand: () => number = Math.random,
): DictationQuestion[] {
  const eligible = pool.filter((r) => eligibleComplexities.includes(r.complexity))
  if (new Set(eligible.map((r) => r.word)).size < 10) {
    throw new Error('Dictation Pro needs at least 10 distinct eligible words')
  }
  const decision = nextSetDecision({
    history: flattenDictationHistory(rows),
    pool: [...pool],
    eligibleComplexities: [...eligibleComplexities],
    size: 10,
    rand,
  })
  if (decision.body.questions.length < 10) {
    throw new Error(`Dictation Pro needs 10 valid words, got ${decision.body.questions.length}`)
  }
  const byWord = new Map(eligible.map((r) => [r.word, r]))
  const poolChars = eligible.flatMap((r) => [...Array.from(r.word), ...r.candidates])
  return validateDictationSet(
    decision.body.questions.map((q) => {
      const row = byWord.get(q.word)!
      return { word: q.word, characters: buildDictationBank(row, poolChars, rand) }
    }),
  )
}
