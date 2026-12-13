/// <reference types="node" />
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEnglishOnlyMeaning } from './englishMeaning.ts'

const here = dirname(fileURLToPath(import.meta.url))
const migrationsDir = resolve(here, '../../../supabase/migrations')
const seedPath = resolve(migrationsDir, '20261213000001_word_factory_seed.sql')
const cleanupPath = resolve(migrationsDir, '20261213000003_word_factory_english_meanings.sql')

const unescapeSql = (value: string) => value.replace(/''/g, "'")

/** Parses seed INSERT tuples and cleanup UPDATE guards into a final word -> meaning map. */
function loadFinalMeanings(): { seedCount: number; updated: Map<string, { from: string; to: string }>; final: Map<string, string> } {
  const seedSql = readFileSync(seedPath, 'utf8')
  const final = new Map<string, string>()
  const tupleRe = /\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*,\s*ARRAY\[/g
  let match: RegExpExecArray | null
  while ((match = tupleRe.exec(seedSql)) !== null) {
    final.set(unescapeSql(match[1]), unescapeSql(match[2]))
  }
  const seedCount = final.size

  const cleanupSql = readFileSync(cleanupPath, 'utf8')
  const updated = new Map<string, { from: string; to: string }>()
  const updateRe =
    /UPDATE\s+"?public"?\."?word_factory_words"?\s+SET\s+"?meaning"?\s*=\s*'((?:[^']|'')*)'\s+WHERE\s+"?word"?\s*=\s*'((?:[^']|'')*)'\s+AND\s+"?meaning"?\s*=\s*'((?:[^']|'')*)'\s*;/g
  while ((match = updateRe.exec(cleanupSql)) !== null) {
    const to = unescapeSql(match[1])
    const word = unescapeSql(match[2])
    const from = unescapeSql(match[3])
    expect(final.has(word), `UPDATE targets unknown word ${word}`).toBe(true)
    expect(final.get(word), `UPDATE guard for ${word} must match the applied seed meaning`).toBe(from)
    updated.set(word, { from, to })
    final.set(word, to)
  }
  return { seedCount, updated, final }
}

describe('Word Factory English-only word bank migration (CYJ-101 AC #1, #2, #3)', () => {
  it('ships the cleanup migration without editing the applied seed migration', () => {
    const migrations = readdirSync(migrationsDir)
    expect(migrations).toContain('20261213000001_word_factory_seed.sql')
    expect(migrations).toContain('20261213000003_word_factory_english_meanings.sql')
  })

  it('leaves zero Han-containing meanings across all 900 rows and updates only the 17 mixed rows', () => {
    const { seedCount, updated, final } = loadFinalMeanings()
    expect(seedCount).toBe(900)
    expect(updated.size).toBe(17)

    const stillMixed = [...final.entries()].filter(([, meaning]) => !isEnglishOnlyMeaning(meaning))
    expect(stillMixed).toEqual([])

    const cleanedWords = [...updated.keys()].sort()
    expect(cleanedWords).toEqual(
      [
        '一块儿', '一下儿', '一点儿', '男孩儿', '女孩儿', '小孩儿', '好玩儿',
        '面条儿', '干活儿', '快点儿', '这里', '反复', '干吗', '公布', '纪录',
        '比如', '平安',
      ].sort(),
    )
  })

  it('replaces the 一块儿 erhua gloss with an English-only explanation free of 一塊 / 一块', () => {
    const { updated } = loadFinalMeanings()
    const cleaned = updated.get('一块儿')
    expect(cleaned?.from).toBe('erhua variant of 一塊|一块')
    expect(cleaned?.to).toBe('together; with; at the same time (erhua variant)')
    expect(cleaned?.to).not.toContain('一塊')
    expect(cleaned?.to).not.toContain('一块')
  })

  it('guards existing rows with a loud zero-Han assertion and a table CHECK constraint', () => {
    const cleanupSql = readFileSync(cleanupPath, 'utf8')
    expect(cleanupSql).toMatch(/RAISE\s+EXCEPTION/i)
    expect(cleanupSql).toMatch(/word_factory_words_meaning_no_han_check/)
    expect(cleanupSql).toMatch(/CHECK\s*\(\s*"?meaning"?\s*!~\s*'\[㐀-䶿一-鿿豈-﫿𠀀-㓟\]'/)
  })
})
