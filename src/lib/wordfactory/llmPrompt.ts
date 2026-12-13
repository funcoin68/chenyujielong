/**
 * CYJ-99 Word Factory Kimi prompt builder + strict output parser (AC #4, #6).
 * The LLM only SELECTS from eligible bank words; every reply is validated in
 * nextSetDecision before use and never written to the DB.
 *
 * CYJ-102: the Edge Function samples the reinforcement words up front (via
 * selectWordFactoryReinforcement) and passes them here so the prompt names the
 * exact words Kimi must include, plus up to 60 unseen / least-recently-seen
 * candidates for the remaining slots.
 */
import type { WordAnswerHistoryRow, WordFactoryWordRow } from './nextSetDecision.ts'

const MAX_PROMPT_WORDS = 60
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function buildNextSetPrompt(
  history: WordAnswerHistoryRow[],
  eligiblePool: WordFactoryWordRow[],
  size: number,
  reinforcementWords: string[],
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
  const reinforcementSet = new Set(reinforcementWords)
  const shortlist = eligiblePool
    .filter((w) => !reinforcementSet.has(w.word))
    .sort((a, b) => {
      const aTime = latest.get(a.word)?.answered_at
      const bTime = latest.get(b.word)?.answered_at
      if (aTime !== bTime) {
        if (aTime === undefined) return -1
        if (bTime === undefined) return 1
        return aTime.localeCompare(bTime) || byCodePoint(a.word, b.word)
      }
      return a.complexity - b.complexity || byCodePoint(a.word, b.word)
    })
    .slice(0, MAX_PROMPT_WORDS)
    .map((w) => `${w.word} (${w.meaning}, complexity ${w.complexity})`)
  const remaining = size - reinforcementWords.length
  return [
    'You are picking the next set of Chinese words for a Word Factory learner.',
    'Their recent answers (most recent first):',
    ...recentLines,
    '',
    `Pick exactly ${size} distinct words in total.`,
    `Include these ${reinforcementWords.length} reinforcement words: ${reinforcementWords.join(', ')}.`,
    `Choose the remaining ${remaining} words from this eligible bank (prioritizing words they have never seen, then least-recently-seen words): ${shortlist.join(', ')}`,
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
