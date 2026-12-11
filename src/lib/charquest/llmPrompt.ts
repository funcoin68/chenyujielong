/**
 * Char Quest LLM prompt builder + output parser (CYJ-41). Pure functions so
 * the prompt contract and the strict output validation are Vitest-covered;
 * the Edge Function owns the HTTP call to the Kimi (Anthropic-compatible)
 * Messages API and maps a null parse to the deterministic fallback (never a
 * silent failure).
 */

import type { CharacterPoolRow } from './deterministicSet.ts'
import type { GameType } from './parseResultBody.ts'
import type { ReinforcementCaps, SessionHistoryEntry } from './nextSetDecision.ts'

/**
 * Builds the next-set prompt: the caller's recent per-character outcomes
 * (with complexity from the pool) and per-run score, plus an instruction to
 * answer with a JSON array of exactly `size` characters. The LLM only ever
 * SELECTS — its output is validated against chinese_characters before use and
 * never written to the DB, so prompt content can't become a write primitive.
 *
 * CYJ-67: each session line carries the run's score (e.g. "score 7/10") so
 * the LLM decision is derived from score + correct/wrong characters (AC #1).
 */
export function buildNextSetPrompt(
  history: SessionHistoryEntry[],
  size: number,
  pool: CharacterPoolRow[],
  caps?: ReinforcementCaps,
  game?: GameType,
): string {
  const complexityByCharacter = new Map(pool.map((row) => [row.character, row.complexity]))
  const lines = history.map((session, i) => {
    const outcomes = session.results
      .map((r) => {
        const complexity = complexityByCharacter.get(r.character)
        return `${r.character} (${r.correct ? 'correct' : 'incorrect'}${complexity === undefined ? '' : `, complexity ${complexity}`})`
      })
      .join(', ')
    return `Session ${i + 1}: ${outcomes || '(no recorded outcomes)'} — score ${session.score}`
  })
  return [
    'You are picking the next set of Chinese characters for a learner.',
    'Their recent quiz sessions (most recent first):',
    ...lines,
    '',
    `Pick exactly ${size} Chinese characters for their next quiz: mostly characters they got wrong or have not seen, at a difficulty matching their level.`,
    ...(game === 'pinyin_quest' && size === 10 && history.length > 0
      ? ['Retake target: include exactly 3 characters they got right in Session 1 and 7 they got wrong in Session 1 (or as many as they got right/wrong if fewer than that); fill any remaining slots with unseen characters.']
      : caps
        ? [`Reinforcement caps: include at most ${caps.maxCorrect} characters they got right in Session 1 and at most ${caps.maxWrong} they got wrong in Session 1; prioritize characters they got wrong last run or have not seen.`]
        : []),
    `Respond with a JSON array of exactly ${size} single characters and nothing else — no prose, no markdown, no explanation.`,
  ].join('\n')
}

/**
 * Strictly parses the LLM's reply: the ENTIRE text must be a JSON array of
 * non-empty single-code-point strings. Anything else — prose around the
 * JSON, an object, multi-character entries, non-strings — returns null,
 * which the decision layer maps to the deterministic fallback. Known-
 * character filtering happens in nextSetDecision (against chinese_characters).
 */
export function parseLlmCharacterList(text: string): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.trim())
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const out: string[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string' || entry === '') return null
    if (Array.from(entry).length !== 1) return null
    out.push(entry)
  }
  return out
}
