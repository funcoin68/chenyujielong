/**
 * Char Quest question bank: grade-1 level characters with pinyin
 * (tone marks) and a common word for context. Powers the landing-page
 * playable demo. Pure functions + plain data so tests stay deterministic
 * via seeded randomness injected at the call site (no module-level state).
 */
export interface CharCard {
  char: string
  pinyin: string
  word: string
}

export const CHAR_CARDS: CharCard[] = [
  { char: '一', pinyin: 'yī', word: '一个' },
  { char: '二', pinyin: 'èr', word: '二月' },
  { char: '三', pinyin: 'sān', word: '三天' },
  { char: '人', pinyin: 'rén', word: '大人' },
  { char: '口', pinyin: 'kǒu', word: '口水' },
  { char: '手', pinyin: 'shǒu', word: '小手' },
  { char: '日', pinyin: 'rì', word: '生日' },
  { char: '月', pinyin: 'yuè', word: '月亮' },
  { char: '水', pinyin: 'shuǐ', word: '水果' },
  { char: '火', pinyin: 'huǒ', word: '火车' },
  { char: '山', pinyin: 'shān', word: '大山' },
  { char: '石', pinyin: 'shí', word: '石头' },
  { char: '田', pinyin: 'tián', word: '田地' },
  { char: '木', pinyin: 'mù', word: '木头' },
  { char: '上', pinyin: 'shàng', word: '上学' },
  { char: '下', pinyin: 'xià', word: '下雨' },
  { char: '大', pinyin: 'dà', word: '大家' },
  { char: '小', pinyin: 'xiǎo', word: '小鸟' },
  { char: '女', pinyin: 'nǚ', word: '女孩' },
  { char: '目', pinyin: 'mù', word: '目光' },
  { char: '耳', pinyin: 'ěr', word: '耳朵' },
  { char: '虫', pinyin: 'chóng', word: '虫子' },
  { char: '云', pinyin: 'yún', word: '白云' },
  { char: '风', pinyin: 'fēng', word: '大风' },
  { char: '雨', pinyin: 'yǔ', word: '小雨' },
  { char: '花', pinyin: 'huā', word: '花朵' },
  { char: '鸟', pinyin: 'niǎo', word: '小鸟' },
  { char: '鱼', pinyin: 'yú', word: '小鱼' },
  { char: '牛', pinyin: 'niú', word: '水牛' },
  { char: '羊', pinyin: 'yáng', word: '山羊' },
  { char: '马', pinyin: 'mǎ', word: '木马' },
  { char: '龙', pinyin: 'lóng', word: '龙年' },
  { char: '书', pinyin: 'shū', word: '书包' },
  { char: '门', pinyin: 'mén', word: '开门' },
  { char: '王', pinyin: 'wáng', word: '国王' },
  { char: '爸', pinyin: 'bà', word: '爸爸' },
  { char: '妈', pinyin: 'mā', word: '妈妈' },
  { char: '家', pinyin: 'jiā', word: '回家' },
  { char: '学', pinyin: 'xué', word: '学习' },
  { char: '生', pinyin: 'shēng', word: '学生' },
  { char: '爱', pinyin: 'ài', word: '爱心' },
  { char: '好', pinyin: 'hǎo', word: '好人' },
  { char: '朋', pinyin: 'péng', word: '朋友' },
  { char: '友', pinyin: 'yǒu', word: '友好' },
  { char: '工', pinyin: 'gōng', word: '工厂' },
  { char: '刀', pinyin: 'dāo', word: '小刀' },
]

export const QUESTIONS_PER_ROUND = 10
export const PINYIN_QUEST_QUESTIONS_PER_ROUND = 10
export const POINTS_CORRECT = 10

export interface Question {
  card: CharCard
  options: string[]
  answer: string
}

function shuffle<T>(arr: T[], rand: () => number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * Build one question: a random card + 3 distractors with distinct pinyin
 * (same-pinyin distractors like 木/目 would make the question ambiguous).
 * `rand` is injectable so tests can seed it.
 */
export function buildQuestion(
  excludeChars: ReadonlySet<string>,
  rand: () => number = Math.random,
): Question {
  const pool = CHAR_CARDS.filter((c) => !excludeChars.has(c.char))
  const card = pool[Math.floor(rand() * pool.length)]
  const distractors = shuffle(
    CHAR_CARDS.filter((c) => c.char !== card.char && c.pinyin !== card.pinyin),
    rand,
  ).slice(0, 3)
  const options = shuffle([card.pinyin, ...distractors.map((d) => d.pinyin)], rand)
  return { card, options, answer: card.pinyin }
}

/** Build a full round of N unique-character questions. */
export function buildRound(n: number = QUESTIONS_PER_ROUND, rand: () => number = Math.random): Question[] {
  const qs: Question[] = []
  const seen = new Set<string>()
  for (let i = 0; i < n; i++) {
    const q = buildQuestion(seen, rand)
    seen.add(q.card.char)
    qs.push(q)
  }
  return qs
}

/** One next-set API row, as validated by the client transport (CYJ-43). */
export interface NextSetRow {
  character: string
  pinyin: string[]
}

/**
 * Build a round from server-returned characters (CYJ-43). The server's row
 * order IS the question order — the rendered characters are exactly the rows
 * returned, never re-drawn from the local deck. The answer is the row's
 * first listed reading; distractors are distinct first readings of the OTHER
 * returned rows. `word` is '' because the API has no example-word column —
 * the card hides that line when empty. Fewer than 4 rows degrades to fewer
 * options, never a throw.
 */
export function buildRoundFromCharacters(
  rows: NextSetRow[],
  rand: () => number = Math.random,
): Question[] {
  return rows.map((row, i) => {
    const answer = row.pinyin[0]
    const distractors = shuffle(
      [
        ...new Set(
          rows.filter((_, j) => j !== i).map((r) => r.pinyin[0]).filter((p) => p !== answer),
        ),
      ],
      rand,
    ).slice(0, 3)
    return {
      card: { char: row.character, pinyin: answer, word: '' },
      options: shuffle([answer, ...distractors], rand),
      answer,
    }
  })
}

/**
 * CYJ-49 reverse direction (pinyin → character): the prompt is the card's
 * pinyin, the options are characters. The ambiguity rule mirrors
 * buildQuestion's, flipped: two options sharing a reading (木/目 both mù)
 * would both be correct for a "mù" prompt, so same-pinyin distractors are
 * excluded and every question has exactly one correct answer (AC #2).
 */
export function buildReverseQuestion(
  excludeChars: ReadonlySet<string>,
  rand: () => number = Math.random,
): Question {
  const pool = CHAR_CARDS.filter((c) => !excludeChars.has(c.char))
  const card = pool[Math.floor(rand() * pool.length)]
  const distractors = shuffle(
    CHAR_CARDS.filter((c) => c.char !== card.char && c.pinyin !== card.pinyin),
    rand,
  ).slice(0, 3)
  const options = shuffle([card.char, ...distractors.map((d) => d.char)], rand)
  return { card, options, answer: card.char }
}

/** Build a full reverse round of N unique-character questions. */
export function buildReverseRound(
  n: number = QUESTIONS_PER_ROUND,
  rand: () => number = Math.random,
): Question[] {
  const qs: Question[] = []
  const seen = new Set<string>()
  for (let i = 0; i < n; i++) {
    const q = buildReverseQuestion(seen, rand)
    seen.add(q.card.char)
    qs.push(q)
  }
  return qs
}

/**
 * Reverse-direction counterpart of buildRoundFromCharacters (CYJ-49). The
 * server's row order IS the question order; the answer is the row's
 * character and the prompt is its first listed reading. A distractor row is
 * eligible only if its pinyin array does NOT intersect the answer row's —
 * matching ANY reading of the answer (not just the displayed one) would make
 * the question ambiguous. Fewer than 4 eligible rows degrades to fewer
 * options, never a throw.
 */
export function buildReverseRoundFromCharacters(
  rows: NextSetRow[],
  rand: () => number = Math.random,
): Question[] {
  return rows.map((row, i) => {
    const prompt = row.pinyin[0]
    const distractors = shuffle(
      [
        ...new Set(
          rows
            .filter((_, j) => j !== i)
            .filter((r) => r.character !== row.character)
            .filter((r) => !r.pinyin.some((p) => row.pinyin.includes(p)))
            .map((r) => r.character),
        ),
      ],
      rand,
    ).slice(0, 3)
    return {
      card: { char: row.character, pinyin: prompt, word: '' },
      options: shuffle([row.character, ...distractors], rand),
      answer: row.character,
    }
  })
}
