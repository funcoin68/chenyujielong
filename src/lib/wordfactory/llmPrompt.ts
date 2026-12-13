/**
 * CYJ-99 Word Factory Kimi prompt builder + strict output parser (AC #4, #6).
 * The LLM only SELECTS from eligible bank words; every reply is validated in
 * nextSetDecision before use and never written to the DB.
 */
import type { WordAnswerHistoryRow, WordFactoryWordRow } from './nextSetDecision.ts'

const MAX_PROMPT_WORDS = 60
const MAX_REINFORCEMENT_SHORTLIST = 20

export function buildNextSetPrompt(
  history: WordAnswerHistoryRow[],
  eligiblePool: WordFactoryWordRow[],
  size: number,
  reinforcementTarget: number,
): string {
  const meaningByWord = new Map(eligiblePool.map((w) => [w.word, w.meaning]))
  const recentLines = history.slice(0, 20).map(
    (r) => `${r.word} (${meaningByWord.get(r.word) ?? 'unknown'}): ${r.correct ? 'correct' : 'incorrect'}`,
  )
  const latest = new Map<string, WordAnswerHistoryRow>()
  for (const r of history) {
    const prev = latest.get(r.word)
    if (!prev || r.answered_at > prev.answered_at) latest.set(r.word, r)
  }
  const seen = new Set(history.map((r) => r.word))
  // Reserve shortlist room for the unseen words nextSetDecision requires.
  const reinforcementCap = Math.min(
    MAX_REINFORCEMENT_SHORTLIST,
    Math.max(reinforcementTarget, MAX_PROMPT_WORDS - (size - reinforcementTarget)),
  )
  const shortlist = [
    ...eligiblePool.filter((w) => latest.get(w.word)?.correct === false).slice(0, reinforcementCap),
    ...eligiblePool.filter((w) => !seen.has(w.word)),
    ...eligiblePool.filter((w) => latest.get(w.word)?.correct === true),
  ]
    .slice(0, MAX_PROMPT_WORDS)
    .map((w) => `${w.word} (${w.meaning}, complexity ${w.complexity})`)
  return [
    'You are picking the next set of Chinese words for a Word Factory learner.',
    'Their recent answers (most recent first):',
    ...recentLines,
    '',
    `Pick exactly ${size} distinct words from this eligible bank: ${shortlist.join(', ')}`,
    `Include exactly ${reinforcementTarget} of the words they got wrong most recently, prioritizing the remaining slots for words they have never seen, then least-recently-seen words.`,
    `Respond with a JSON array of exactly ${size} Chinese word strings and nothing else — no prose, no markdown, no explanation.`,
  ].join('\n')
}

/** Strictly parses a JSON array of non-empty CJK word strings; anything else returns null. */
export function parseLlmWordList(text: string): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.trim())
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const out: string[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string' || !/^[㐀-䶿一-鿿]+$/.test(entry) || Array.from(entry).length < 2) return null
    out.push(entry)
  }
  return out
}
