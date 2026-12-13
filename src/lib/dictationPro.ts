/**
 * Dictation Pro 听写小达人 logic (CYJ-104, CYJ-105). The run/slot helpers are
 * client-only; buildDictationBank + validateDictationSet are shared verbatim
 * with the Deno dictation-pro Edge Function (explicit .ts extensions in any
 * imports, onboarding pack §6). Pure functions: no network, storage, speech,
 * or timer; randomness is injectable for deterministic tests.
 */
export interface DictationQuestion {
  /** Target Chinese word, e.g. '学校'. Hidden from the learner until reveal. */
  word: string
  /** Shuffled single Chinese characters: every target character plus distractors. */
  characters: readonly string[]
}

export const DICTATION_QUESTIONS_PER_RUN = 10
export const MAX_WRONG_ATTEMPTS = 3
export const DICTATION_ADVANCE_MS = 10000

export const DICTATION_DECK: readonly DictationQuestion[] = [
  { word: '学校', characters: ['学', '校', '生', '师', '友', '天'] },
  { word: '老师', characters: ['老', '师', '学', '生', '朋', '友'] },
  { word: '朋友', characters: ['朋', '友', '好', '家', '人', '同'] },
  { word: '天气', characters: ['天', '气', '晴', '雨', '风', '今'] },
  { word: '喝水', characters: ['喝', '水', '吃', '茶', '饭', '果'] },
  { word: '打电话', characters: ['打', '电', '话', '手', '机', '玩'] },
  { word: '看书', characters: ['看', '书', '读', '写', '本', '页'] },
  { word: '学习', characters: ['学', '习', '书', '读', '写', '字'] },
  { word: '中国', characters: ['中', '国', '人', '家', '文', '美'] },
  { word: '谢谢', characters: ['谢', '谢', '你', '不', '客', '气'] },
]

const CJK_WORD_RE = /^[㐀-䶿一-鿿]+$/
const CJK_CHAR_RE = /^[㐀-䶿一-鿿]$/

function shuffle<T>(arr: readonly T[], rand: () => number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function isValidEntry(entry: unknown, seen: Set<string>): entry is DictationQuestion {
  if (typeof entry !== 'object' || entry === null) return false
  const row = entry as Record<string, unknown>
  if (
    typeof row.word !== 'string' ||
    !Array.isArray(row.characters) ||
    row.characters.some((c) => typeof c !== 'string' || !CJK_CHAR_RE.test(c))
  ) {
    return false
  }
  const chars = Array.from(row.word)
  const bank = row.characters as string[]
  return (
    chars.length >= 2 &&
    CJK_WORD_RE.test(row.word) &&
    !seen.has(row.word) &&
    chars.every((c) => bank.filter((tile) => tile === c).length >= chars.filter((x) => x === c).length) &&
    bank.filter((tile) => !chars.includes(tile)).length >= 2
  )
}

/**
 * Draws a 10-question run of distinct words, shuffling both question order
 * and each drawn question's character bank. Throws loudly when the deck has
 * fewer than 10 valid, distinct entries — never silently starts a short run
 * (rule 12).
 */
export function buildDictationRun(
  deck: readonly DictationQuestion[] = DICTATION_DECK,
  rand: () => number = Math.random,
): DictationQuestion[] {
  const seen = new Set<string>()
  const valid = deck.filter((entry) => {
    if (!isValidEntry(entry, seen)) return false
    seen.add(entry.word)
    return true
  })
  if (valid.length < DICTATION_QUESTIONS_PER_RUN) {
    throw new Error(
      `Dictation Pro needs ${DICTATION_QUESTIONS_PER_RUN} distinct valid words, got ${valid.length}`,
    )
  }
  return shuffle(valid, rand)
    .slice(0, DICTATION_QUESTIONS_PER_RUN)
    .map((entry) => ({ word: entry.word, characters: shuffle(entry.characters, rand) }))
}

/**
 * CYJ-105: converts a Word Factory bank row into a full Dictation Pro bank.
 * Word Factory omits the first target character and stores one copy for
 * doubled words (常常 → ['常', ...]); Dictation Pro needs EVERY target
 * character with multiplicity plus >=2 non-target distractors, topped up from
 * the eligible pool's characters when the row itself leaves fewer than 2.
 */
export function buildDictationBank(
  row: { word: string; candidates: readonly string[] },
  poolChars: readonly string[] = [],
  rand: () => number = Math.random,
): string[] {
  const targetChars = Array.from(row.word)
  const isTarget = (c: string) => targetChars.includes(c)
  const distractors = [...new Set(row.candidates.filter((c) => CJK_CHAR_RE.test(c) && !isTarget(c)))]
  for (const c of poolChars) {
    if (distractors.length >= 2) break
    if (CJK_CHAR_RE.test(c) && !isTarget(c) && !distractors.includes(c)) distractors.push(c)
  }
  return shuffle([...targetChars, ...distractors], rand)
}

/**
 * CYJ-105: validates a backend GET /dictation-pro/next-set payload. Requires
 * EXACTLY 10 distinct valid entries — a short, duplicate, or incomplete set
 * throws loudly rather than starting a partial run (rule 12).
 */
export function validateDictationSet(entries: unknown): DictationQuestion[] {
  if (!Array.isArray(entries)) {
    throw new Error('Dictation Pro question set must be an array')
  }
  const seen = new Set<string>()
  const valid: DictationQuestion[] = []
  for (const entry of entries) {
    if (!isValidEntry(entry, seen)) {
      throw new Error('Dictation Pro question set contains an invalid or duplicate entry')
    }
    seen.add(entry.word)
    valid.push({ word: entry.word, characters: [...entry.characters] })
  }
  if (valid.length !== DICTATION_QUESTIONS_PER_RUN) {
    throw new Error(
      `Dictation Pro needs exactly ${DICTATION_QUESTIONS_PER_RUN} distinct valid words, got ${valid.length}`,
    )
  }
  return valid
}

/** Unicode code-point length (surrogate-pair safe). */
export function targetLengthOf(word: string): number {
  return Array.from(word).length
}

/** Appends to the next empty slot; a no-op once the answer reaches targetLength. */
export function appendCharacter(
  selected: readonly string[],
  char: string,
  targetLength: number,
): string[] {
  if (selected.length >= targetLength) return [...selected]
  return [...selected, char]
}

/** Removes the most recent pick; empty slots are allowed. */
export function undoCharacter(selected: readonly string[]): string[] {
  return selected.slice(0, -1)
}

/** Resets to empty answer slots (Dictation Pro never pre-fills the target). */
export function clearSelection(): string[] {
  return []
}

export function canSubmitDictation(selected: readonly string[], targetLength: number): boolean {
  return targetLength > 0 && selected.length === targetLength
}

export function isDictationCorrect(selected: readonly string[], word: string): boolean {
  const chars = Array.from(word)
  return selected.length > 0 && selected.length === chars.length && selected.join('') === word
}
