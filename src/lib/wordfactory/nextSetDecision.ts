/**
 * CYJ-99 Word Factory next-set decision layer (AC #3–#6). Transport-free so
 * Vitest and the Deno Edge Function share it verbatim. Validates an optional
 * Kimi word list against the learner's eligible pool and the reinforcement
 * target; otherwise composes deterministically: sampled reinforcement words,
 * then unseen words, then least-recently-seen seen words. Never returns
 * duplicates or crosses eligible complexity levels.
 *
 * CYJ-102: reinforcement target raised from 2 to 4. Reinforcement words are
 * randomly sampled (Fisher–Yates with injectable rand) from eligible missed
 * words first, topped up with randomly sampled eligible correct-seen words
 * (or all eligible seen words when total seen history is <4).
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
export const REINFORCEMENT_TARGET = 4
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

function shuffle<T>(arr: readonly T[], rand: () => number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function eligiblePoolOf(
  pool: readonly WordFactoryWordRow[],
  eligibleComplexities: readonly number[],
): WordFactoryWordRow[] {
  const seenWords = new Set<string>()
  return pool.filter((row) => {
    if (!eligibleComplexities.includes(row.complexity) || seenWords.has(row.word)) return false
    seenWords.add(row.word)
    return true
  })
}

/** Latest outcome per word by attempt timestamp (first row wins ties in desc-ordered history). */
function latestOutcomes(history: readonly WordAnswerHistoryRow[]): Map<string, WordAnswerHistoryRow> {
  const latest = new Map<string, WordAnswerHistoryRow>()
  for (const row of history) {
    const prev = latest.get(row.word)
    if (!prev || row.answered_at > prev.answered_at) latest.set(row.word, row)
  }
  return latest
}

/**
 * Samples up to min(REINFORCEMENT_TARGET, target, seenCount) distinct eligible
 * seen words: previously missed words first, topped up with previously correct
 * words. Shared by the Edge Function (prompt + validation) and fallback.
 */
export function selectWordFactoryReinforcement(args: {
  history: readonly WordAnswerHistoryRow[]
  pool: readonly WordFactoryWordRow[]
  eligibleComplexities: readonly number[]
  target?: number
  rand?: () => number
}): WordFactoryWordRow[] {
  const { history, rand = Math.random } = args
  const target = Math.min(args.target ?? DEFAULT_SIZE, REINFORCEMENT_TARGET)
  const eligible = eligiblePoolOf(args.pool, args.eligibleComplexities)
  const latest = latestOutcomes(history)
  const byRecency = (a: WordFactoryWordRow, b: WordFactoryWordRow) =>
    latest.get(b.word)!.answered_at.localeCompare(latest.get(a.word)!.answered_at) ||
    byCodePoint(a.word, b.word)
  const missed = eligible.filter((row) => latest.get(row.word)?.correct === false).sort(byRecency)
  const correctSeen = eligible.filter((row) => latest.get(row.word)?.correct === true).sort(byRecency)
  const limit = Math.min(target, missed.length + correctSeen.length)
  const missedCount = Math.min(limit, missed.length)
  return [
    ...shuffle(missed, rand).slice(0, missedCount),
    ...shuffle(correctSeen, rand).slice(0, limit - missedCount),
  ]
}

export function nextSetDecision(args: {
  history: WordAnswerHistoryRow[]
  pool: WordFactoryWordRow[]
  eligibleComplexities: number[]
  size?: number
  llmOutput?: string[] | null
  reinforcementPool?: WordFactoryWordRow[]
  rand?: () => number
}): WordSetDecision {
  const { history, eligibleComplexities, llmOutput } = args
  const size = args.size ?? DEFAULT_SIZE
  const eligible = eligiblePoolOf(args.pool, eligibleComplexities)
  const byWord = new Map(eligible.map((row) => [row.word, row]))
  const latest = latestOutcomes(history)

  const unseen = eligible
    .filter((row) => !latest.has(row.word))
    .sort((a, b) => a.complexity - b.complexity || byCodePoint(a.word, b.word))

  const target = Math.min(size, eligible.length)
  const reinforcement = (
    args.reinforcementPool
      ? args.reinforcementPool
          .filter((row) => byWord.has(row.word) && latest.has(row.word))
          .map((row) => byWord.get(row.word)!)
      : selectWordFactoryReinforcement({ history, pool: eligible, eligibleComplexities, target, rand: args.rand })
  ).slice(0, Math.min(REINFORCEMENT_TARGET, target))

  const reinforcementCount = reinforcement.length
  const unseenCount = Math.min(target - reinforcementCount, unseen.length)
  const refillCount = target - reinforcementCount - unseenCount

  const reinforcementWords = new Set(reinforcement.map((r) => r.word))
  const unseenWords = new Set(unseen.map((r) => r.word))
  if (history.length > 0 && llmOutput && llmOutput.length === target && new Set(llmOutput).size === target) {
    if (
      llmOutput.every((w) => byWord.has(w)) &&
      llmOutput.filter((w) => reinforcementWords.has(w)).length === reinforcementCount &&
      llmOutput.filter((w) => unseenWords.has(w)).length === unseenCount
    ) {
      return { status: 200, body: { questions: llmOutput.map((w) => toFixture(byWord.get(w)!)), fallback: false } }
    }
  }

  // Unpicked seen words refill short unseen pools, least-recently-seen first.
  const refill = eligible
    .filter((row) => latest.has(row.word) && !reinforcementWords.has(row.word))
    .sort((a, b) => latest.get(a.word)!.answered_at.localeCompare(latest.get(b.word)!.answered_at) || byCodePoint(a.word, b.word))
    .slice(0, refillCount)
  const picked = [
    ...reinforcement,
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
