/**
 * CYJ-99 Word Factory next-set decision layer (AC #3–#6). Transport-free so
 * Vitest and the Deno Edge Function share it verbatim. Validates an optional
 * Kimi word list against the learner's eligible pool and the 2-reinforcement
 * + 8-unseen target; otherwise composes deterministically: up to 2
 * latest-incorrect words, then unseen words, then least-recently-seen seen
 * words. Never returns duplicates or crosses eligible complexity levels.
 */
import type { WordFactoryFixture } from '../wordFactory.ts'

export interface WordFactoryWordRow extends WordFactoryFixture {
  complexity: number
}

export interface WordAnswerHistoryRow {
  word: string
  correct: boolean
  answered_at: string
}

export type WordSetDecision = {
  status: 200
  body: { questions: WordFactoryFixture[]; fallback: boolean }
}

const DEFAULT_SIZE = 10
const REINFORCEMENT_TARGET = 2
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** PostgREST path for the caller's answer history — always scoped to the session user_id. */
export function wordHistoryPath(userId: string): string {
  return (
    `/word_factory_answers?user_id=eq.${encodeURIComponent(userId)}` +
    '&select=word,correct,answered_at&order=answered_at.desc,created_at.desc'
  )
}

function toFixture(row: WordFactoryWordRow): WordFactoryFixture {
  return { word: row.word, meaning: row.meaning, candidates: [...row.candidates] }
}

export function nextSetDecision(args: {
  history: WordAnswerHistoryRow[]
  pool: WordFactoryWordRow[]
  eligibleComplexities: number[]
  size?: number
  llmOutput?: string[] | null
}): WordSetDecision {
  const { history, eligibleComplexities, llmOutput } = args
  const size = args.size ?? DEFAULT_SIZE
  const seenWords = new Set<string>()
  const eligible = args.pool.filter((row) => {
    if (!eligibleComplexities.includes(row.complexity) || seenWords.has(row.word)) return false
    seenWords.add(row.word)
    return true
  })

  // Latest outcome per word by attempt timestamp (first row wins ties in desc-ordered history).
  const latest = new Map<string, WordAnswerHistoryRow>()
  for (const row of history) {
    const prev = latest.get(row.word)
    if (!prev || row.answered_at > prev.answered_at) latest.set(row.word, row)
  }

  const unseen = eligible
    .filter((row) => !latest.has(row.word))
    .sort((a, b) => a.complexity - b.complexity || byCodePoint(a.word, b.word))
  const reinforcement = eligible
    .filter((row) => latest.get(row.word)?.correct === false)
    .sort((a, b) => latest.get(a.word)!.answered_at.localeCompare(latest.get(b.word)!.answered_at) || byCodePoint(a.word, b.word))
  const otherSeen = eligible
    .filter((row) => latest.has(row.word) && latest.get(row.word)!.correct)
    .sort((a, b) => latest.get(a.word)!.answered_at.localeCompare(latest.get(b.word)!.answered_at) || byCodePoint(a.word, b.word))

  const target = Math.min(size, eligible.length)
  const reinforcementCount = Math.min(REINFORCEMENT_TARGET, reinforcement.length, target)
  const unseenCount = Math.min(target - reinforcementCount, unseen.length)
  const refillCount = target - reinforcementCount - unseenCount

  const wrongWords = new Set(reinforcement.map((r) => r.word))
  const unseenWords = new Set(unseen.map((r) => r.word))
  if (history.length > 0 && llmOutput && llmOutput.length === target && new Set(llmOutput).size === target) {
    const byWord = new Map(eligible.map((row) => [row.word, row]))
    if (
      llmOutput.every((w) => byWord.has(w)) &&
      llmOutput.filter((w) => wrongWords.has(w)).length === reinforcementCount &&
      llmOutput.filter((w) => unseenWords.has(w)).length === unseenCount
    ) {
      return { status: 200, body: { questions: llmOutput.map((w) => toFixture(byWord.get(w)!)), fallback: false } }
    }
  }

  const refill = [
    ...otherSeen.slice(0, refillCount),
    ...reinforcement.slice(reinforcementCount, reinforcementCount + Math.max(0, refillCount - otherSeen.length)),
  ]
  const picked = [
    ...reinforcement.slice(0, reinforcementCount),
    ...unseen.slice(0, unseenCount),
    ...refill,
  ]
  return {
    status: 200,
    body: {
      questions: picked.map(toFixture),
      fallback: history.length > 0,
    },
  }
}
