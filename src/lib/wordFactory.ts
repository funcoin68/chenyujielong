/**
 * Word Factory 组词工厂 mockup logic (CYJ-95). Frontend-only: never imported
 * by the Deno Edge Function (onboarding pack §6), so plain extensionless TS
 * imports are safe here — same client-only posture as src/lib/pinyinPop.ts.
 * Pure functions over local fixtures: no network, storage, or timer; the
 * 10-question run draw takes injectable randomness so tests stay deterministic.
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

export const WORD_FACTORY_QUESTIONS_PER_RUN = 10

export const WORD_FACTORY_DECK: readonly WordFactoryFixture[] = [
  WORD_FACTORY_FIXTURE,
  { word: '学习', meaning: 'learn', candidates: ['习', '校', '书', '读', '写', '字'] },
  { word: '朋友', meaning: 'friend', candidates: ['友', '好', '家', '人', '同', '伴'] },
  { word: '老师', meaning: 'teacher', candidates: ['师', '生', '学', '校', '老', '朋'] },
  { word: '学生', meaning: 'student', candidates: ['生', '师', '校', '习', '大', '同'] },
  { word: '中国', meaning: 'China', candidates: ['国', '人', '家', '文', '美', '英'] },
  { word: '天气', meaning: 'weather', candidates: ['气', '晴', '雨', '风', '好', '天'] },
  { word: '今天', meaning: 'today', candidates: ['天', '今', '明', '昨', '年', '日'] },
  { word: '喝水', meaning: 'drink water', candidates: ['水', '喝', '吃', '茶', '饭', '果'] },
  { word: '看书', meaning: 'read a book', candidates: ['书', '看', '读', '写', '本', '页'] },
]

const CJK_WORD_RE = /^[㐀-䶿一-鿿]+$/

function shuffle<T>(arr: readonly T[], rand: () => number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * Draws a 10-question run of distinct words, shuffling each drawn question's
 * candidate bank. Throws loudly when the deck has fewer than 10 valid,
 * distinct entries — never silently starts a short run (rule 12).
 */
export function buildWordFactoryRun(
  deck: readonly WordFactoryFixture[] = WORD_FACTORY_DECK,
  rand: () => number = Math.random,
): WordFactoryFixture[] {
  const seen = new Set<string>()
  const valid = deck.filter((entry) => {
    const chars = Array.from(entry.word)
    if (
      chars.length < 2 ||
      !CJK_WORD_RE.test(entry.word) ||
      entry.meaning.trim() === '' ||
      seen.has(entry.word) ||
      !chars.slice(1).every((c) => entry.candidates.includes(c)) ||
      !entry.candidates.some((c) => !chars.includes(c))
    ) {
      return false
    }
    seen.add(entry.word)
    return true
  })
  if (valid.length < WORD_FACTORY_QUESTIONS_PER_RUN) {
    throw new Error(
      `Word Factory needs ${WORD_FACTORY_QUESTIONS_PER_RUN} distinct valid words, got ${valid.length}`,
    )
  }
  return shuffle(valid, rand)
    .slice(0, WORD_FACTORY_QUESTIONS_PER_RUN)
    .map((entry) => ({ ...entry, candidates: shuffle(entry.candidates, rand) }))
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
