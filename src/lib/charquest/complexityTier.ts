/**
 * CYJ-107: per-quest adaptive complexity tier + set composition, shared
 * verbatim by Vitest and the Deno char-quest Edge Function. Pure and
 * deterministic (CLAUDE.md rule 5 — no counting or promotion math in prompts):
 *
 * - Window: only the quest's latest 10 completed sets (all when fewer exist).
 * - Promotion: pooled window accuracy >= 0.80 AND every valid pool character
 *   at the current tier has been seen in this quest → advance one non-empty
 *   higher tier (never past 10). Ties for the current tier break higher.
 * - Composition: up to 2 previously missed review items (a later 'y' clears an
 *   earlier 'n'), then unseen target-tier rows, rotated seen target-tier rows,
 *   and nearest higher tiers. A promoted learner is never padded back down to
 *   tier 1 unless the entire valid pool is tier 1.
 */

import { deterministicSet } from './deterministicSet.ts'
import type { CharacterPoolRow } from './deterministicSet.ts'
import type { SessionHistoryEntry } from './nextSetDecision.ts'

export const QUEST_WINDOW_SIZE = 10
export const PROMOTION_ACCURACY = 0.8
export const REVIEW_ITEM_COUNT = 2
export const MAX_COMPLEXITY_TIER = 10

/** Pooled correct / total outcomes across the quest's latest <=10 sets. */
export function windowAccuracy(history: readonly SessionHistoryEntry[]): number {
  let correct = 0
  let total = 0
  for (const entry of history.slice(0, QUEST_WINDOW_SIZE)) {
    for (const result of entry.results) {
      total += 1
      if (result.correct) correct += 1
    }
  }
  return total === 0 ? 0 : correct / total
}

/**
 * Mode complexity of the latest set's characters resolved against the pool;
 * ties break toward the higher tier; no history (or no resolvable rows) → 1.
 */
export function deriveCurrentTier(
  history: readonly SessionHistoryEntry[],
  pool: readonly CharacterPoolRow[],
): number {
  const latest = history[0]
  if (!latest) return 1
  const complexityByCharacter = new Map(pool.map((row) => [row.character, row.complexity]))
  const counts = new Map<number, number>()
  for (const result of latest.results) {
    const tier = complexityByCharacter.get(result.character)
    if (tier === undefined) continue
    counts.set(tier, (counts.get(tier) ?? 0) + 1)
  }
  let bestTier = 1
  let bestCount = 0
  for (const [tier, count] of counts) {
    if (count > bestCount || (count === bestCount && tier > bestTier)) {
      bestTier = tier
      bestCount = count
    }
  }
  return bestTier
}

/** Fallback seen-set for direct callers without the full-quest RPC row. */
export function deriveSeenCharacters(history: readonly SessionHistoryEntry[]): string[] {
  const seen = new Set<string>()
  for (const entry of history.slice(0, QUEST_WINDOW_SIZE)) {
    for (const result of entry.results) seen.add(result.character)
  }
  return [...seen]
}

/**
 * Characters in the latest <=10 sets whose most recent outcome is a miss,
 * most-recent-miss first (ties broken by code point). Mirrors the SQL
 * quest_set_context RPC for callers that only pass history.
 */
export function deriveReviewCharacters(history: readonly SessionHistoryEntry[]): string[] {
  const latestByCharacter = new Map<string, { correct: boolean; setIndex: number }>()
  history.slice(0, QUEST_WINDOW_SIZE).forEach((entry, setIndex) => {
    for (const result of entry.results) {
      if (!latestByCharacter.has(result.character)) {
        latestByCharacter.set(result.character, { correct: result.correct, setIndex })
      }
    }
  })
  return [...latestByCharacter.entries()]
    .filter(([, value]) => !value.correct)
    .sort(
      ([charA, a], [charB, b]) =>
        a.setIndex - b.setIndex || (charA < charB ? -1 : charA > charB ? 1 : 0),
    )
    .map(([character]) => character)
}

/**
 * Selects the base complexity tier for the next set: advances one non-empty
 * higher tier only when window accuracy >= 0.80 and full current-tier
 * coverage holds; otherwise retains the current tier (never above 10).
 */
export function selectTargetTier(args: {
  history: readonly SessionHistoryEntry[]
  pool: readonly CharacterPoolRow[]
  seenCharacters: readonly string[]
}): number {
  const pool = args.pool.filter((row) => row.pinyin.length > 0)
  const currentTier = deriveCurrentTier(args.history, pool)
  if (currentTier >= MAX_COMPLEXITY_TIER) return currentTier
  if (windowAccuracy(args.history) < PROMOTION_ACCURACY) return currentTier

  const seen = new Set(args.seenCharacters)
  const currentTierRows = pool.filter((row) => row.complexity === currentTier)
  if (!currentTierRows.every((row) => seen.has(row.character))) return currentTier

  for (let tier = currentTier + 1; tier <= MAX_COMPLEXITY_TIER; tier++) {
    if (pool.some((row) => row.complexity === tier)) return tier
  }
  return currentTier
}

export interface ComposedQuestSet {
  characters: CharacterPoolRow[]
  targetTier: number
  requiredReview: string[]
}

/**
 * Composes the deterministic next set: up to `min(2, size)` required review
 * rows, then unseen target-tier rows, rotated seen target-tier rows, and
 * nearest higher tiers. Only a non-promoted learner (below 80% or incomplete
 * coverage) backfills lower tiers when all higher tiers are exhausted, and a
 * first-time beginner receives only complexity-1 rows.
 */
export function composeQuestSet(args: {
  history: readonly SessionHistoryEntry[]
  pool: readonly CharacterPoolRow[]
  size: number
  seenCharacters?: readonly string[]
  reviewCharacters?: readonly string[]
}): ComposedQuestSet {
  const history = args.history.slice(0, QUEST_WINDOW_SIZE)
  const pool = args.pool.filter((row) => row.pinyin.length > 0)
  const seenSet = new Set(args.seenCharacters ?? deriveSeenCharacters(history))
  for (const entry of history) {
    for (const result of entry.results) seenSet.add(result.character)
  }
  const targetTier = selectTargetTier({
    history,
    pool,
    seenCharacters: [...seenSet],
  })

  if (history.length === 0) {
    return {
      characters: deterministicSet(pool.filter((row) => row.complexity === 1), new Set(), args.size),
      targetTier,
      requiredReview: [],
    }
  }

  const byCharacter = new Map(pool.map((row) => [row.character, row]))
  const picked = new Set<string>()
  const requiredReview: string[] = []
  const reviewRows: CharacterPoolRow[] = []
  const reviewCharacters = args.reviewCharacters ?? deriveReviewCharacters(history)
  for (const character of reviewCharacters) {
    if (requiredReview.length >= Math.min(REVIEW_ITEM_COUNT, args.size)) break
    if (picked.has(character)) continue
    const row = byCharacter.get(character)
    if (!row) continue
    picked.add(character)
    requiredReview.push(character)
    reviewRows.push(row)
  }

  const remaining = () => args.size - picked.size
  const baseRows: CharacterPoolRow[] = []
  const take = (rows: CharacterPoolRow[], exclude: ReadonlySet<string>, offset = 0) => {
    if (remaining() <= 0) return
    for (const row of deterministicSet(rows, exclude, remaining(), offset)) {
      picked.add(row.character)
      baseRows.push(row)
    }
  }
  const rotationWindow = pool.length - args.size + 1
  const recordedOutcomes = history.reduce((n, h) => n + h.results.length, 0)
  const rotationOffset = rotationWindow > 0 ? recordedOutcomes % rotationWindow : 0
  const unseenExclude = () => new Set([...seenSet, ...picked])
  const atTier = (tier: number) => pool.filter((row) => row.complexity === tier)

  take(atTier(targetTier), unseenExclude())
  take(atTier(targetTier), picked, rotationOffset)
  for (let tier = targetTier + 1; tier <= MAX_COMPLEXITY_TIER && remaining() > 0; tier++) {
    take(atTier(tier), unseenExclude())
    take(atTier(tier), picked, rotationOffset)
  }

  const promoted =
    windowAccuracy(history) >= PROMOTION_ACCURACY && targetTier > deriveCurrentTier(history, pool)
  if (!promoted) {
    for (let tier = 1; tier < targetTier && remaining() > 0; tier++) {
      take(atTier(tier), unseenExclude())
      take(atTier(tier), picked, rotationOffset)
    }
  }

  return {
    characters: [...reviewRows, ...baseRows],
    targetTier,
    requiredReview,
  }
}

/**
 * Accepts Kimi's selection only when it has exactly `size` known rows,
 * includes every required review character, and keeps every non-review slot
 * at the target tier (allowing higher tiers only when target-tier rows run
 * out). Otherwise the caller uses composeQuestSet's deterministic fallback.
 */
export function isValidLlmQuestSet(args: {
  picked: readonly CharacterPoolRow[]
  pool: readonly CharacterPoolRow[]
  size: number
  targetTier: number
  requiredReview: readonly string[]
}): boolean {
  const { picked, size, targetTier, requiredReview } = args
  if (picked.length !== size) return false
  const reviewSet = new Set(requiredReview)
  const pickedCharacters = new Set(picked.map((row) => row.character))
  if (!requiredReview.every((character) => pickedCharacters.has(character))) return false

  const nonReview = picked.filter((row) => !reviewSet.has(row.character))
  const availableTargetRows = args.pool.filter(
    (row) => row.pinyin.length > 0 && row.complexity === targetTier && !reviewSet.has(row.character),
  ).length
  const targetSufficient = availableTargetRows >= nonReview.length
  return nonReview.every(
    (row) => row.complexity >= targetTier && (!targetSufficient || row.complexity === targetTier),
  )
}
