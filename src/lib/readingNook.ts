/**
 * Reading Nook 阅读小书屋 logic (CYJ-109). Client-only fixtures + selection:
 * no network, storage, speech, or timers; randomness is injectable for
 * deterministic tests (buildDictationRun precedent). pickReadingSet validates
 * the deck loudly — a malformed fixture throws instead of silently starting a
 * short or broken session (rule 12). Never shared with Deno.
 */

export interface ReadingQuestion {
  /** Comprehension question about the passage, in Chinese. */
  prompt: string
  /** Answer choices; the correct one sits at correctIndex. */
  options: readonly string[]
  /** Index into options of the correct answer. */
  correctIndex: number
}

export interface ReadingSet {
  id: string
  title: string
  passage: string
  questions: readonly ReadingQuestion[]
}

export const READING_NOOK_SET_COUNT = 3
export const READING_NOOK_QUESTIONS_PER_SET = 3

export const READING_NOOK_SETS: readonly ReadingSet[] = [
  {
    id: 'school-day',
    title: '小明的学校',
    passage: '小明每天早上去学校。他最喜欢上语文课，因为可以读很多有趣的故事。放学后，他和同学一起踢足球。',
    questions: [
      {
        prompt: '小明最喜欢什么课？',
        options: ['语文课', '数学课', '英语课', '体育课'],
        correctIndex: 0,
      },
      {
        prompt: '放学以后，小明做什么？',
        options: ['和同学一起踢足球', '回家看电视', '去图书馆看书', '在家弹钢琴'],
        correctIndex: 0,
      },
      {
        prompt: '小明什么时候去学校？',
        options: ['每天早上', '中午', '下午', '晚上'],
        correctIndex: 0,
      },
    ],
  },
  {
    id: 'birthday-cake',
    title: '小红的生日',
    passage: '今天是小红的生日。妈妈给她做了一个大蛋糕，上面有五根蜡烛。晚上，全家人一起为她唱生日歌，小红开心极了。',
    questions: [
      {
        prompt: '谁给小红做了蛋糕？',
        options: ['妈妈', '爸爸', '奶奶', '姐姐'],
        correctIndex: 0,
      },
      {
        prompt: '蛋糕上面有什么？',
        options: ['五根蜡烛', '七根蜡烛', '很多水果', '一朵花'],
        correctIndex: 0,
      },
      {
        prompt: '小红的心情怎么样？',
        options: ['开心极了', '有点难过', '非常生气', '很害怕'],
        correctIndex: 0,
      },
    ],
  },
  {
    id: 'kitten-and-goldfish',
    title: '小猫和金鱼',
    passage: '我家有一只小猫，它叫花花。花花最喜欢趴在鱼缸旁边看金鱼游来游去。有一天，金鱼跳出水面，花花吓得跑开了。',
    questions: [
      {
        prompt: '小猫叫什么名字？',
        options: ['花花', '白白', '咪咪', '球球'],
        correctIndex: 0,
      },
      {
        prompt: '花花最喜欢看什么？',
        options: ['金鱼游来游去', '小鸟飞来飞去', '蝴蝶在花丛中飞', '小狗跑来跑去'],
        correctIndex: 0,
      },
      {
        prompt: '金鱼跳出水面以后，花花怎么样了？',
        options: ['吓得跑开了', '高兴地跳了起来', '静静地睡着了', '把金鱼吃了'],
        correctIndex: 0,
      },
    ],
  },
]

function isValidQuestion(question: unknown, seenPrompts: Set<string>): question is ReadingQuestion {
  if (typeof question !== 'object' || question === null) return false
  const q = question as Record<string, unknown>
  if (
    typeof q.prompt !== 'string' ||
    q.prompt.trim().length === 0 ||
    seenPrompts.has(q.prompt) ||
    !Array.isArray(q.options) ||
    q.options.length < 2 ||
    q.options.some((o) => typeof o !== 'string' || o.trim().length === 0) ||
    new Set(q.options).size !== q.options.length ||
    typeof q.correctIndex !== 'number' ||
    !Number.isInteger(q.correctIndex) ||
    q.correctIndex < 0 ||
    q.correctIndex >= q.options.length
  ) {
    return false
  }
  seenPrompts.add(q.prompt)
  return true
}

function isValidSet(set: unknown, seenIds: Set<string>): set is ReadingSet {
  if (typeof set !== 'object' || set === null) return false
  const s = set as Record<string, unknown>
  if (
    typeof s.id !== 'string' ||
    s.id.trim().length === 0 ||
    seenIds.has(s.id) ||
    typeof s.title !== 'string' ||
    s.title.trim().length === 0 ||
    typeof s.passage !== 'string' ||
    s.passage.trim().length === 0 ||
    !Array.isArray(s.questions)
  ) {
    return false
  }
  seenIds.add(s.id)
  const seenPrompts = new Set<string>()
  const valid = s.questions.filter((q) => isValidQuestion(q, seenPrompts))
  return valid.length === s.questions.length && valid.length === READING_NOOK_QUESTIONS_PER_SET
}

/**
 * Randomly selects ONE passage set for a session. Validates the whole deck
 * first and throws loudly on anything malformed — exactly three sets, each
 * with a non-empty passage and exactly three distinct questions with distinct
 * options and an in-range correctIndex (rule 12).
 */
export function pickReadingSet(
  sets: readonly ReadingSet[] = READING_NOOK_SETS,
  rand: () => number = Math.random,
): ReadingSet {
  if (!Array.isArray(sets) || sets.length !== READING_NOOK_SET_COUNT) {
    throw new Error(
      `Reading Nook needs exactly ${READING_NOOK_SET_COUNT} passage sets, got ${
        Array.isArray(sets) ? sets.length : 'none'
      }`,
    )
  }
  const seenIds = new Set<string>()
  if (sets.some((set) => !isValidSet(set, seenIds))) {
    throw new Error(
      'Reading Nook passage sets are malformed — every set needs a non-empty passage and exactly 3 distinct questions with distinct options and an in-range correctIndex',
    )
  }
  const index = Math.min(sets.length - 1, Math.floor(rand() * sets.length))
  return sets[index]
}
