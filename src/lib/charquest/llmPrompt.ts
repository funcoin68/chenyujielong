/**
 * Char Quest LLM prompt builder + output parser (CYJ-41). Pure functions so
 * the prompt contract and the strict output validation are Vitest-covered;
 * the Edge Function owns the HTTP call to the Kimi (Anthropic-compatible)
 * Messages API and maps a null parse to the deterministic fallback (never a
 * silent failure).
 */

import type { CharacterPoolRow } from './deterministicSet.ts'
import type { GameType } from './parseResultBody.ts'
import type { SessionHistoryEntry } from './nextSetDecision.ts'

export interface NextSetPromptOptions {
  targetTier?: number
  requiredReview?: readonly string[]
  seenCharacters?: readonly string[]
  game?: GameType
}

/**
 * Builds the next-set prompt: the caller's recent per-character outcomes
 * (with complexity from the pool) and per-run score, plus the deterministic
 * target tier, required review characters, and unseen target-tier candidates.
 * The LLM only ever SELECTS — its output is validated against chinese_characters
 * and the CYJ-107 composition rules before use and never written to the DB.
 */
export function buildNextSetPrompt(
  history: SessionHistoryEntry[],
  size: number,
  pool: CharacterPoolRow[],
  options: NextSetPromptOptions = {},
): string {
  const { targetTier, requiredReview = [], seenCharacters = [] } = options
  const complexityByCharacter = new Map(pool.map((row) => [row.character, row.complexity]))
  const seenSet = new Set(seenCharacters)
  const lines = history.map((session, i) => {
    const outcomes = session.results
      .map((r) => {
        const complexity = complexityByCharacter.get(r.character)
        return `${r.character} (${r.correct ? 'correct' : 'incorrect'}${complexity === undefined ? '' : `, complexity ${complexity}`})`
      })
      .join(', ')
    return `Session ${i + 1}: ${outcomes || '(no recorded outcomes)'} — score ${session.score}`
  })
  const unseenTarget =
    targetTier === undefined
      ? []
      : pool.filter(
          (row) => row.pinyin.length > 0 && row.complexity === targetTier && !seenSet.has(row.character),
        )
  return [
    'You are picking the next set of Chinese characters for a learner.',
    ...(history.length > 0 ? ['Their recent quiz sessions (most recent first):', ...lines, ''] : []),
    `Pick exactly ${size} Chinese characters for their next quiz: mostly characters they got wrong or have not seen, at a difficulty matching their level.`,
    ...(targetTier !== undefined
      ? [`Target complexity tier: ${targetTier} (1-10). Fill every non-review slot with characters at complexity ${targetTier} (or the nearest higher tier if this tier is exhausted).`]
      : []),
    ...(requiredReview.length > 0
      ? [`Required review characters (previously missed — include ALL of them): ${requiredReview.join('、')}.`]
      : []),
    ...(targetTier !== undefined
      ? [`Unseen characters at complexity ${targetTier}: ${unseenTarget.slice(0, 50).map((r) => r.character).join('、') || '(none — rotate already-seen characters at this tier)'}.`]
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
