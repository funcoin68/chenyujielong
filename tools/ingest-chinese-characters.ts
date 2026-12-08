/**
 * CYJ-40 — Ingest CLI for the chinese_characters table.
 *
 * Usage:
 *   node tools/ingest-chinese-characters.ts <input.json> [--report <path>]
 *
 * Guarantees (see ticket ACs):
 *  - Input is validated BEFORE any DB call; invalid input exits non-zero
 *    with zero rows inserted.
 *  - Idempotent: a second run inserts nothing and reports
 *    `inserted=0, skipped=<row count>`.
 *  - Any INSERT failure other than a duplicate key is LOUD: the offending
 *    characters are printed and the exit code is non-zero (rule 12).
 *  - Entries with unverifiable strokes or pinyin conflicts are written to
 *    a review report file and excluded from the insert batch; their count
 *    is printed — never silently dropped.
 *
 * Access: PostgREST with SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (same
 * pattern as supabase/functions/room-authority). RLS is enabled with no
 * policies, so only the service role can write.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { buildIngestPlan, type CharacterRow, type ReviewEntry } from '../src/lib/characters/ingestPlan.ts'

const EXPECTED_COUNT = 5000
const EXISTING_LOOKUP_CHUNK = 200
const INSERT_CHUNK = 500
const DEFAULT_REPORT = 'chinese-characters-review.json'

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
    fail('usage: node tools/ingest-chinese-characters.ts <input.json> [--report <path>]')
  }
  return { input: positional[0], report }
}

interface Config {
  supabaseUrl: string
  serviceRoleKey: string
}

function loadConfig(): Config {
  const supabaseUrl = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (!supabaseUrl || !serviceRoleKey) {
    fail('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set')
  }
  return { supabaseUrl, serviceRoleKey }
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
async function loadExistingCharacters(
  config: Config,
  characters: string[],
): Promise<Set<string>> {
  const existing = new Set<string>()
  for (let i = 0; i < characters.length; i += EXISTING_LOOKUP_CHUNK) {
    const chunk = characters.slice(i, i + EXISTING_LOOKUP_CHUNK)
    const list = chunk.map((c) => `"${encodeURIComponent(c)}"`).join(',')
    const res = await rest(
      config,
      `/chinese_characters?select=character&character=in.(${list})`,
    )
    if (!res.ok) {
      fail(`existing-character lookup failed (HTTP ${res.status}) for chunk starting at index ${i}`)
    }
    const rows = (await res.json()) as { character: string }[]
    for (const row of rows) existing.add(row.character)
  }
  return existing
}

/**
 * Insert one batch of rows. On a batch-level failure, retry row-by-row to
 * isolate offenders: a residual 409 (duplicate key race) counts as skipped,
 * anything else is fatal and reported with the offending character.
 */
async function insertBatch(
  config: Config,
  rows: CharacterRow[],
  skipped: string[],
): Promise<number> {
  const attempt = (body: string) =>
    rest(config, '/chinese_characters', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body,
    })

  const res = await attempt(JSON.stringify(rows))
  if (res.ok) return rows.length

  let inserted = 0
  const offenders: string[] = []
  for (const row of rows) {
    const single = await attempt(JSON.stringify([row]))
    if (single.ok) {
      inserted++
    } else if (single.status === 409) {
      skipped.push(row.character) // duplicate key race — idempotent skip
    } else {
      offenders.push(row.character)
    }
  }
  if (offenders.length > 0) {
    fail(`INSERT failed for characters: ${offenders.join(' ')}`)
  }
  return inserted
}

async function main(): Promise<void> {
  const { input: inputPath, report: reportPath } = parseArgs(process.argv.slice(2))

  // 1. Parse + validate BEFORE touching the DB (AC #4).
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(inputPath, 'utf8'))
  } catch (err) {
    fail(`cannot read/parse ${inputPath}: ${(err as Error).message}`)
  }
  // existing = empty set here: this call exists purely to abort on invalid
  // input and to classify entries, with zero DB access.
  const preliminary = buildIngestPlan(raw, new Set(), EXPECTED_COUNT)
  const config = loadConfig()

  // 2. Idempotency diff against rows already in the table.
  const existing = await loadExistingCharacters(
    config,
    preliminary.insert.map((r) => r.character),
  )
  const toInsert = preliminary.insert.filter((r) => !existing.has(r.character))
  const skipped: string[] = preliminary.insert
    .filter((r) => existing.has(r.character))
    .map((r) => r.character)

  // 3. Chunked insert with loud per-row failure isolation (AC #3).
  let inserted = 0
  for (let i = 0; i < toInsert.length; i += INSERT_CHUNK) {
    inserted += await insertBatch(config, toInsert.slice(i, i + INSERT_CHUNK), skipped)
  }

  // 4. Review report — questionable entries are visible, not dropped (AC #6).
  const report: { count: number; entries: ReviewEntry[] } = {
    count: preliminary.review.length,
    entries: preliminary.review,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(`review=${report.count} (written to ${reportPath})`)

  console.log(`inserted=${inserted}, skipped=${skipped.length}`)
  process.exit(0)
}

main().catch((err) => {
  fail((err as Error).message ?? String(err))
})
