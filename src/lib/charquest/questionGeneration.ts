/**
 * CYJ-94 AC #5: LLM short-pool question generation prompt + strict output
 * validation for chinese_characters (pure, shared with the Edge Function).
 * Mirrors the ingest shape rules in src/lib/characters/ingestPlan.ts.
 */
import type { CharacterPoolRow } from './deterministicSet.ts'

export function buildQuestionGenerationPrompt(
  existingCharacters: readonly string[],
  needed: number,
  complexity = 1,
): string {
  // Cap the avoid-list so a large dictionary never produces an unbounded prompt.
  const avoid = existingCharacters.slice(0, 200).join('、') || '(none)'
  return [
    `Create ${needed} new single Chinese characters at complexity ${complexity} (1 = beginner) for a quiz dictionary.`,
    `Do not use any of these existing characters: ${avoid}.`,
    'Respond with a JSON array of objects only — no prose, no markdown, no explanation. Each object must have: "character" (one Chinese character), "pinyin" (non-empty array of tone-marked readings), "complexity" (integer 1..10).',
  ].join('\n')
}

export function parseGeneratedQuestions(
  text: string,
  existingCharacters: ReadonlySet<string>,
  count: number,
  requiredComplexity?: number,
): CharacterPoolRow[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.trim())
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const seen = new Set(existingCharacters)
  const rows: CharacterPoolRow[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) return null
    const { character, pinyin, complexity } = entry as Record<string, unknown>
    if (typeof character !== 'string' || Array.from(character).length !== 1) return null
    if (
      !Array.isArray(pinyin) ||
      pinyin.length === 0 ||
      pinyin.some((p) => typeof p !== 'string' || p.trim() === '')
    ) {
      return null
    }
    if (
      !Number.isInteger(complexity) ||
      (complexity as number) < 1 ||
      (complexity as number) > 10 ||
      (requiredComplexity !== undefined && complexity !== requiredComplexity)
    ) {
      return null
    }
    if (seen.has(character)) continue
    seen.add(character)
    if (rows.length < count) {
      rows.push({ character, pinyin: pinyin as string[], complexity: complexity as number })
    }
  }
  return rows
}
