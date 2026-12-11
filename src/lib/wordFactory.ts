/**
 * Word Factory 组词工厂 mockup logic (CYJ-95). Frontend-only: never imported
 * by the Deno Edge Function (onboarding pack §6), so plain extensionless TS
 * imports are safe here — same client-only posture as src/lib/pinyinPop.ts.
 * Pure functions over local fixtures: no network, storage, timer, or scoring.
 */
export interface WordFactoryFixture {
  /** Target Chinese word, e.g. '学校'. */
  word: string
  /** English meaning shown as the prompt. */
  meaning: string
  /** Single Chinese characters: the target remainder plus distractors. */
  candidates: readonly string[]
}

export const WORD_FACTORY_FIXTURE: WordFactoryFixture = {
  word: '学校',
  meaning: 'school',
  candidates: ['校', '生', '习', '师', '友', '天'],
}

/** Unicode code-point length (surrogate-pair safe). */
export function targetLengthOf(word: string): number {
  return Array.from(word).length
}

/** First Chinese character of the target word; '' for empty input. */
export function firstCharOf(word: string): string {
  return Array.from(word)[0] ?? ''
}

/** Initial answer: slot 1 pre-filled with the target's first character. */
export function createAnswer(word: string): string[] {
  const first = firstCharOf(word)
  return first ? [first] : []
}

/** Appends to the next empty slot; a no-op once the answer reaches targetLength. */
export function appendCandidate(
  answer: readonly string[],
  char: string,
  targetLength: number,
): string[] {
  if (answer.length >= targetLength) return [...answer]
  return [...answer, char]
}

/** Removes the most recent pick; never drops the pre-filled first character. */
export function undoAnswer(answer: readonly string[]): string[] {
  if (answer.length <= 1) return [...answer]
  return answer.slice(0, -1)
}

/** Resets the answer to just the pre-filled first character. */
export function clearAnswer(word: string): string[] {
  return createAnswer(word)
}

export function canSubmit(answer: readonly string[], targetLength: number): boolean {
  return targetLength > 0 && answer.length === targetLength
}

export function isCorrectAnswer(answer: readonly string[], word: string): boolean {
  const chars = Array.from(word)
  return answer.length > 0 && answer.length === chars.length && answer.join('') === word
}
