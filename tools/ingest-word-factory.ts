/**
 * CYJ-101 — Ingest CLI for public.word_factory_words with English-only
 * meaning enforcement.
 *
 * Usage:
 *   node tools/ingest-word-factory.ts <input.json> [--report <path>]
 *
 * Guarantees (see ticket ACs #3–#5):
 *  - Input shape is validated BEFORE any DB write; invalid shape exits
 *    non-zero with zero writes.
 *  - Already-English meanings pass through unchanged without an LLM call.
 *  - Han-containing meanings are translated via Kimi (temperature 0) and
 *    validated as English-only BEFORE being saved; mixed-language text is
 *    never persisted and never used as a fallback.
 *  - Every untranslatable or residual-Han row is written to --report with an
 *    explicit reason, excluded from writes, and makes the CLI exit non-zero.
 *  - Any DB write failure is surfaced loudly (non-zero exit, offending words).
 *
 * Access: PostgREST with SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (RLS is
 * enabled with no policies on word_factory_words; only the service role writes).
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { buildWordIngestPlan, type FailedWordEntry } from '../src/lib/wordfactory/ingestPlan.ts'
import type { WordFactoryWordRow } from '../src/lib/wordfactory/nextSetDecision.ts'

const EXISTING_LOOKUP_CHUNK = 200
const INSERT_CHUNK = 500
const DEFAULT_REPORT = 'word-factory-review.json'

function fail(message: string): never {
  console.error(`error: ${message}`)
  process.exit(1)
}

function parseArgs(argv: string[]): { input: string; report: string } {
  const positional: string[] = []
  let report = DEFAULT_REPORT
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--report') {
      const value = argv[++i]
      if (!value) fail('--report requires a path')
      report = value
    } else {
      positional.push(argv[i])
    }
  }
  if (positional.length !== 1) {
    fail('usage: node tools/ingest-word-factory.ts <input.json> [--report <path>]')
  }
  return { input: positional[0], report }
}

interface Config {
  supabaseUrl: string
  serviceRoleKey: string
  kimiApiKey: string
  kimiModel: string
  kimiBaseUrl: string
}

function loadConfig(): Config {
  const supabaseUrl = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  const kimiApiKey = process.env.KIMI_API_KEY ?? ''
  const kimiModel = process.env.KIMI_MODEL ?? ''
  const kimiBaseUrl = (process.env.KIMI_BASE_URL ?? '').replace(/\/+$/, '')
  const missing = [
    ['SUPABASE_URL', supabaseUrl],
    ['SUPABASE_SERVICE_ROLE_KEY', serviceRoleKey],
    ['KIMI_API_KEY', kimiApiKey],
    ['KIMI_MODEL', kimiModel],
    ['KIMI_BASE_URL', kimiBaseUrl],
  ].filter(([, value]) => !value).map(([name]) => name)
  if (missing.length > 0) {
    fail(`missing required env vars: ${missing.join(', ')}`)
  }
  return { supabaseUrl, serviceRoleKey, kimiApiKey, kimiModel, kimiBaseUrl }
}

async function rest(config: Config, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${config.supabaseUrl}/rest/v1${path}`, {
    ...init,
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
}

/** Load every PK already in the table, in URL-safe chunks. */
async function loadExistingWords(config: Config, words: string[]): Promise<Set<string>> {
  const existing = new Set<string>()
  for (let i = 0; i < words.length; i += EXISTING_LOOKUP_CHUNK) {
    const chunk = words.slice(i, i + EXISTING_LOOKUP_CHUNK)
    const list = chunk.map((w) => `"${encodeURIComponent(w)}"`).join(',')
    const res = await rest(config, `/word_factory_words?select=word&word=in.(${list})`)
    if (!res.ok) {
      fail(`existing-word lookup failed (HTTP ${res.status}) for chunk starting at index ${i}`)
    }
    const rows = (await res.json()) as { word: string }[]
    for (const row of rows) existing.add(row.word)
  }
  return existing
}

/** Translate one Chinese-containing CC-CEDICT gloss into a concise English-only meaning. */
async function translateMeaning(config: Config, word: string, meaning: string): Promise<string | null> {
  const res = await fetch(`${config.kimiBaseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': config.kimiApiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: config.kimiModel,
      max_tokens: 256,
      temperature: 0,
      thinking: { type: 'disabled' },
      messages: [
        {
          role: 'user',
          content:
            `Translate the dictionary gloss of the Chinese word ${word} into a concise English-only meaning for language learners.\n` +
            `Original gloss: ${meaning}\n` +
            'Preserve the original semantic meaning (including erhua/variant labels in parentheses if present). ' +
            'Reply with ONLY the English translation — no Chinese characters, no quotes, no markdown, no explanation.',
        },
      ],
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    console.error(`word-factory ingest: LLM request for ${word} failed: HTTP ${res.status}`)
    return null
  }
  const data = (await res.json()) as { content?: { text?: unknown }[] }
  return typeof data.content?.[0]?.text === 'string' ? data.content[0].text : null
}

async function insertRows(config: Config, rows: WordFactoryWordRow[]): Promise<number> {
  const attempt = (body: string) =>
    rest(config, '/word_factory_words', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body,
    })

  let inserted = 0
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const chunk = rows.slice(i, i + INSERT_CHUNK)
    const res = await attempt(JSON.stringify(chunk))
    if (res.ok) {
      inserted += chunk.length
      continue
    }
    // Isolate batch-level failures row-by-row so offenders are named loudly.
    for (const row of chunk) {
      const single = await attempt(JSON.stringify([row]))
      if (single.ok) {
        inserted++
      } else {
        fail(`INSERT failed for word ${row.word} (HTTP ${single.status})`)
      }
    }
  }
  return inserted
}

async function updateRows(config: Config, rows: WordFactoryWordRow[]): Promise<number> {
  let updated = 0
  for (const row of rows) {
    const res = await rest(config, `/word_factory_words?word=eq.${encodeURIComponent(row.word)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        meaning: row.meaning,
        candidates: row.candidates,
        complexity: row.complexity,
      }),
    })
    if (!res.ok) {
      fail(`UPDATE failed for word ${row.word} (HTTP ${res.status})`)
    }
    updated++
  }
  return updated
}

async function main(): Promise<void> {
  const { input: inputPath, report: reportPath } = parseArgs(process.argv.slice(2))

  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(inputPath, 'utf8'))
  } catch (err) {
    fail(`cannot read/parse ${inputPath}: ${(err as Error).message}`)
  }
  const config = loadConfig()

  // 1. Validate shape + translate/validate meanings BEFORE any DB write.
  const preliminary = await buildWordIngestPlan(raw, new Set(), (word, meaning) =>
    translateMeaning(config, word, meaning),
  )

  // 2. Read-only idempotency diff to split valid rows into insert vs update.
  const existing = await loadExistingWords(config, preliminary.insert.map((r) => r.word))
  const toInsert = preliminary.insert.filter((r) => !existing.has(r.word))
  const toUpdate = preliminary.insert.filter((r) => existing.has(r.word))

  // 3. Persist only validated English-only rows.
  const inserted = await insertRows(config, toInsert)
  const updated = await updateRows(config, toUpdate)

  // 4. Loud per-row failure report — never silently dropped (AC #5, rule 12).
  const failed: FailedWordEntry[] = preliminary.failed
  const report = {
    inserted,
    updated,
    failed: failed.length,
    entries: failed,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(`inserted=${inserted}, updated=${updated}, failed=${failed.length} (report: ${reportPath})`)

  if (failed.length > 0) {
    process.exit(1)
  }
}

main().catch((err) => {
  fail((err as Error).message ?? String(err))
})
