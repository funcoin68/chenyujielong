import { describe, it, expect, vi } from 'vitest'
import {
  buildWordIngestPlan,
  WordIngestValidationError,
} from './ingestPlan.ts'
import { isEnglishOnlyMeaning } from './englishMeaning.ts'
import type { WordFactoryWordRow } from './nextSetDecision.ts'

function validRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    word: '学校',
    meaning: 'school',
    candidates: ['校', '生', '习', '师', '友'],
    complexity: 1,
    ...overrides,
  }
}

describe('buildWordIngestPlan shape validation (aborts before any DB write)', () => {
  it('throws on non-array input, duplicate words, and malformed fields', async () => {
    const translate = vi.fn()
    await expect(buildWordIngestPlan({}, new Set(), translate)).rejects.toThrow(WordIngestValidationError)
    await expect(
      buildWordIngestPlan([validRow(), validRow()], new Set(), translate),
    ).rejects.toThrow(/duplicate/i)
    await expect(
      buildWordIngestPlan([validRow({ word: 'A校' })], new Set(), translate),
    ).rejects.toThrow(WordIngestValidationError)
    await expect(
      buildWordIngestPlan([validRow({ word: '学' })], new Set(), translate),
    ).rejects.toThrow(WordIngestValidationError)
    await expect(
      buildWordIngestPlan([validRow({ meaning: 42 })], new Set(), translate),
    ).rejects.toThrow(WordIngestValidationError)
    await expect(
      buildWordIngestPlan([validRow({ complexity: 4 })], new Set(), translate),
    ).rejects.toThrow(WordIngestValidationError)
    await expect(
      buildWordIngestPlan([validRow({ candidates: ['校'] })], new Set(), translate),
    ).rejects.toThrow(WordIngestValidationError)
    expect(translate).not.toHaveBeenCalled()
  })
})

describe('buildWordIngestPlan meaning translation + validation (AC #3, #4, #5)', () => {
  it('passes already-English meanings through unchanged without calling the translator (AC #3)', async () => {
    const translate = vi.fn()
    const plan = await buildWordIngestPlan(
      [validRow({ word: '学校', meaning: 'school' }), validRow({ word: '老师', meaning: 'teacher', candidates: ['师', '学', '校'] })],
      new Set(['老师']),
      translate,
    )
    expect(translate).not.toHaveBeenCalled()
    expect(plan.failed).toEqual([])
    expect(plan.insert).toEqual([validRow({ word: '学校', meaning: 'school' })])
    expect(plan.update).toEqual([validRow({ word: '老师', meaning: 'teacher', candidates: ['师', '学', '校'] })])
  })

  it('translates and validates a mixed-language meaning before saving (AC #4)', async () => {
    const translate = vi.fn(async (word: string, meaning: string) => {
      expect(word).toBe('一块儿')
      expect(meaning).toBe('erhua variant of 一塊|一块')
      return 'together; with; at the same time (erhua variant)'
    })
    const row = validRow({
      word: '一块儿',
      meaning: 'erhua variant of 一塊|一块',
      candidates: ['数', '块', '日', '钱', '在', '儿'],
    })
    const plan = await buildWordIngestPlan([row], new Set(), translate)

    expect(translate).toHaveBeenCalledTimes(1)
    expect(plan.failed).toEqual([])
    expect(plan.insert).toHaveLength(1)
    const saved = plan.insert[0] as WordFactoryWordRow
    expect(saved.meaning).toBe('together; with; at the same time (erhua variant)')
    expect(isEnglishOnlyMeaning(saved.meaning)).toBe(true)
    expect(saved.meaning).not.toContain('一塊')
    expect(saved.meaning).not.toContain('一块')
  })

  it('routes null, throwing, empty, and residual-Han translations to failed with no mixed-language fallback (AC #5)', async () => {
    const mixed = 'erhua variant of 一塊|一块'
    const candidates = ['数', '块', '日', '钱', '在', '儿']
    const input = [
      validRow({ word: '一块儿', meaning: mixed, candidates }),
      validRow({ word: '好玩儿', meaning: 'erhua variant of 好玩', candidates: ['实', '玩', '天', '儿'] }),
      validRow({ word: '男孩儿', meaning: 'erhua form of 男孩', candidates: ['孩', '典', '药', '儿'] }),
      validRow({ word: '女孩儿', meaning: 'erhua form of 女孩', candidates: ['到', '且', '忙', '孩', '儿'] }),
      validRow({ word: '小孩儿', meaning: '   ', candidates: ['响', '才', '晴', '儿', '孩'] }),
    ]
    const translate = vi.fn(async (word: string) => {
      if (word === '一块儿') return null
      if (word === '好玩儿') throw new Error('Kimi timeout')
      if (word === '男孩儿') return 'boy 男孩'
      if (word === '女孩儿') return '   '
      return 'should not be called'
    })

    const plan = await buildWordIngestPlan(input, new Set(), translate)

    expect(translate).toHaveBeenCalledTimes(4)
    expect(plan.insert).toEqual([])
    expect(plan.update).toEqual([])
    expect(plan.failed).toHaveLength(5)
    for (const entry of plan.failed) {
      expect(entry.reason.trim().length).toBeGreaterThan(0)
    }
    const serialized = JSON.stringify(plan.failed)
    // Only the reported original input appears — never a saved row.
    expect(serialized).toContain('Kimi timeout')
    expect(plan.failed.find((f) => f.word === '男孩儿')?.reason).toMatch(/Han|English-only/i)
  })
})
