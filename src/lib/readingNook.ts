/**
 * Reading Nook 阅读小书屋 rule logic (CYJ-127). Transport-free so Vitest and
 * the Deno Edge Function share it verbatim (explicit .ts extensions): XP →
 * tier resolution, story/question validation, story selection, and the
 * POST /result payload parser. Replaces CYJ-109's client-only fixture deck
 * (no "never shared with Deno" constraint anymore) — content lives in the
 * reading_nook_* Postgres tables seeded by migration
 * 20261230000002_reading_nook_seed.sql, and every malformed payload is a
 * loud throw / {ok:false}, never a silent half-session (rule 12).
 */
import { LEVEL_THRESHOLDS, MAX_XP } from './progress/learnerLevel.ts'

/** Questions per story, keyed by complexity tier (DB CHECK + deferred trigger enforce the same counts). */
export const QUESTION_COUNT_BY_TIER = { 1: 2, 2: 3, 3: 4, 4: 4, 5: 5, 6: 6 } as const
export const READING_NOOK_TIER_MIN = 1
export const READING_NOOK_TIER_MAX = 6
export const READING_NOOK_OPTIONS_PER_QUESTION = 4

export interface ReadingQuestion {
  /** 1-based slot within the story; POST /result keys are q1..qN by position. */
  position: number
  /** Comprehension question about the passage, in Chinese only. */
  prompt: string
  /** Answer choices; the correct one sits at correctIndex. */
  options: readonly string[]
  /** Index into options of the correct answer (0–3). */
  correctIndex: number
}

/** A validated story with its questions, as served by GET /story. */
export interface ReadingStory {
  id: string
  title: string
  body: string
  tier: number
  questions: readonly ReadingQuestion[]
}

// The AC's no-pinyin / no-English rule as one testable invariant: any Latin
// letter anywhere in served content is malformed (migration CHECK constraints
// enforce the same regex in the DB; CJK punctuation and digits pass).
const LATIN_RE = /[A-Za-z]/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SCORE_PATTERN = /^\d+\/\d+$/

/**
 * CYJ-127 tier curve: the learner's whole level (CYJ-110 threshold table,
 * reused — rule 7, no invented second curve) IS the tier, capped at 6.
 * Bands: 0–99 → 1, 100–249 → 2, 250–449 → 3, 450–699 → 4, 700–1199 → 5,
 * 1200+ → 6. Every non-negative XP resolves to a tier; non-finite input
 * clamps to 0 exactly like learnerLevelForXp.
 */
export function readingNookTierForXp(totalXp: number): number {
  const clamped = Number.isFinite(totalXp) ? Math.min(MAX_XP, Math.max(0, Math.round(totalXp))) : 0
  let level = 1
  for (const threshold of LEVEL_THRESHOLDS) {
    if (clamped >= threshold) level += 1
  }
  return Math.min(READING_NOOK_TIER_MAX, level)
}

function assertChineseOnly(label: string, value: string): void {
  if (LATIN_RE.test(value)) {
    throw new Error(`${label} must be Chinese only — no pinyin or English text`)
  }
}

function validateQuestion(question: unknown, expectedPosition: number): ReadingQuestion {
  if (typeof question !== 'object' || question === null) {
    throw new Error('every question must be an object')
  }
  const q = question as Record<string, unknown>
  if (
    typeof q.position !== 'number' ||
    !Number.isInteger(q.position) ||
    q.position !== expectedPosition
  ) {
    throw new Error(
      `question positions must run 1..N in order — expected position ${expectedPosition}`,
    )
  }
  if (typeof q.prompt !== 'string' || q.prompt.trim().length === 0) {
    throw new Error('question prompt must be non-empty')
  }
  assertChineseOnly('question prompt', q.prompt)
  if (!Array.isArray(q.options) || q.options.length !== READING_NOOK_OPTIONS_PER_QUESTION) {
    throw new Error(`every question needs exactly ${READING_NOOK_OPTIONS_PER_QUESTION} options`)
  }
  if (q.options.some((o) => typeof o !== 'string' || o.trim().length === 0)) {
    throw new Error('question options must be non-empty text')
  }
  if (new Set(q.options).size !== q.options.length) {
    throw new Error('question options must be distinct')
  }
  for (const option of q.options) {
    assertChineseOnly('question option', option as string)
  }
  if (
    typeof q.correctIndex !== 'number' ||
    !Number.isInteger(q.correctIndex) ||
    q.correctIndex < 0 ||
    q.correctIndex >= READING_NOOK_OPTIONS_PER_QUESTION
  ) {
    throw new Error(`correctIndex must be an integer in 0..${READING_NOOK_OPTIONS_PER_QUESTION - 1}`)
  }
  return {
    position: q.position,
    prompt: q.prompt,
    options: Object.freeze([...(q.options as string[])]),
    correctIndex: q.correctIndex,
  }
}

/**
 * Validates one story payload (DB row + joined questions, or a GET /story
 * wire body). Throws loudly on anything malformed: empty text, Latin letters
 * (pinyin/English), tier outside 1–6, a question count that does not match
 * the tier, non-contiguous positions, not-exactly-4 or duplicate options, or
 * an out-of-range correctIndex.
 */
export function validateStory(input: unknown): ReadingStory {
  if (typeof input !== 'object' || input === null) {
    throw new Error('story must be an object')
  }
  const s = input as Record<string, unknown>
  if (typeof s.id !== 'string' || s.id.trim().length === 0) {
    throw new Error('story id must be non-empty text')
  }
  if (typeof s.title !== 'string' || s.title.trim().length === 0) {
    throw new Error('story title must be non-empty')
  }
  assertChineseOnly('story title', s.title)
  if (typeof s.body !== 'string' || s.body.trim().length === 0) {
    throw new Error('story body must be non-empty')
  }
  assertChineseOnly('story body', s.body)
  if (
    typeof s.tier !== 'number' ||
    !Number.isInteger(s.tier) ||
    s.tier < READING_NOOK_TIER_MIN ||
    s.tier > READING_NOOK_TIER_MAX
  ) {
    throw new Error(`story tier must be an integer in ${READING_NOOK_TIER_MIN}..${READING_NOOK_TIER_MAX}`)
  }
  const expectedCount = QUESTION_COUNT_BY_TIER[s.tier as keyof typeof QUESTION_COUNT_BY_TIER]
  if (!Array.isArray(s.questions) || s.questions.length !== expectedCount) {
    throw new Error(`a tier ${s.tier} story needs exactly ${expectedCount} questions`)
  }
  const questions = s.questions.map((q, i) => validateQuestion(q, i + 1))
  return { id: s.id, title: s.title, body: s.body, tier: s.tier, questions }
}

/**
 * Uniformly picks ONE story from a tier's candidate pool (pickReadingSet
 * precedent, CYJ-109). Validates every candidate first and throws loudly on
 * an empty pool, a story from another tier sneaking in, or any malformed
 * row — the Edge Function maps the throw to a loud 500, never a 200 with a
 * null/short story (rule 12). `rand` is injectable for deterministic tests.
 */
export function pickStory(
  candidates: readonly unknown[],
  tier: number,
  rand: () => number = Math.random,
): ReadingStory {
  if (
    !Number.isInteger(tier) ||
    tier < READING_NOOK_TIER_MIN ||
    tier > READING_NOOK_TIER_MAX
  ) {
    throw new Error(`tier must be an integer in ${READING_NOOK_TIER_MIN}..${READING_NOOK_TIER_MAX}`)
  }
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error(`Reading Nook has no stories for tier ${tier}`)
  }
  const stories = candidates.map(validateStory)
  if (stories.some((story) => story.tier !== tier)) {
    throw new Error(`the tier ${tier} story pool contains a story from another tier`)
  }
  const index = Math.min(stories.length - 1, Math.floor(rand() * stories.length))
  return stories[index]
}

export interface ParsedReadingNookResult {
  story_id: string
  timestamp: string
  /** q1..qN (N = the story's tier question count) mapped to 'y' | 'n'. */
  result: Record<string, 'y' | 'n'>
  score: string
}

export type ParseReadingNookResultBodyResult =
  | { ok: true; result: ParsedReadingNookResult }
  | { ok: false; reason: string }

// The server knows the story's tier, so the expected key set is exact —
// anything else is a 400, never a DB error or a silently partial save.
const MAX_QUESTIONS_PER_RESULT = 50

/**
 * Validates the POST /result payload: { story_id, timestamp, result, score }.
 * result keys must be EXACTLY q1..qN where N is the story's tier question
 * count (the Edge Function passes it in after verifying the story row), each
 * value 'y'|'n', and score must agree ("N/M" with N = the 'y' count, M = the
 * key count) so a stored row can never contradict its own payload.
 */
export function parseReadingNookResultBody(
  input: unknown,
  expectedCount: number,
): ParseReadingNookResultBodyResult {
  if (
    typeof expectedCount !== 'number' ||
    !Number.isInteger(expectedCount) ||
    expectedCount < 1 ||
    expectedCount > MAX_QUESTIONS_PER_RESULT
  ) {
    return { ok: false, reason: 'question count is invalid' }
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reason: 'request body must be a JSON object' }
  }
  const body = input as Record<string, unknown>

  if (typeof body.story_id !== 'string' || !UUID_RE.test(body.story_id)) {
    return { ok: false, reason: 'story_id must be a story uuid' }
  }

  if (
    typeof body.timestamp !== 'string' ||
    body.timestamp === '' ||
    Number.isNaN(Date.parse(body.timestamp))
  ) {
    return { ok: false, reason: 'timestamp must be a parseable date string' }
  }

  if (typeof body.result !== 'object' || body.result === null || Array.isArray(body.result)) {
    return { ok: false, reason: "result must be an object mapping each question to 'y' or 'n'" }
  }
  const entries = Object.entries(body.result as Record<string, unknown>)
  if (entries.length !== expectedCount) {
    return {
      ok: false,
      reason: `result must map exactly ${expectedCount} questions (q1..q${expectedCount})`,
    }
  }
  const expectedKeys = new Set(Array.from({ length: expectedCount }, (_, i) => `q${i + 1}`))
  const result: Record<string, 'y' | 'n'> = {}
  for (const [key, outcome] of entries) {
    if (!expectedKeys.has(key)) {
      return { ok: false, reason: `result keys must be exactly q1..q${expectedCount}` }
    }
    if (outcome !== 'y' && outcome !== 'n') {
      return { ok: false, reason: "each result value must be 'y' or 'n'" }
    }
    result[key] = outcome
  }

  if (typeof body.score !== 'string' || !SCORE_PATTERN.test(body.score)) {
    return { ok: false, reason: 'score must be text in "N/M" form (e.g. "3/4")' }
  }
  const [correct, total] = body.score.split('/').map(Number)
  const yCount = entries.filter(([, outcome]) => outcome === 'y').length
  if (correct !== yCount || total !== expectedCount) {
    return {
      ok: false,
      reason: `score must match the result object (${yCount}/${expectedCount})`,
    }
  }

  return {
    ok: true,
    result: { story_id: body.story_id, timestamp: body.timestamp, result, score: body.score },
  }
}
