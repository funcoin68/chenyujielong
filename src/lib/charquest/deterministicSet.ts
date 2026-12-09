/**
 * Char Quest deterministic set selection (CYJ-41). Pure and RNG-free (unlike
 * the client-demo buildRound in src/lib/charQuest.ts, which stays a client
 * concern): ordering is complexity asc, then character asc by code point, so
 * the same input always yields the same set — the LLM-fallback path and the
 * no-history path both depend on that stability.
 */

export interface CharacterPoolRow {
  character: string
  pinyin: string[]
  complexity: number
}

/**
 * Selects up to `size` characters from the pool, excluding `exclude`,
 * ordered complexity asc then character asc. Returns fewer than `size` when
 * the pool is exhausted — never pads, never throws.
 *
 * CYJ-67: `offset` (default 0) shifts the selection window along that same
 * deterministic order — used only by the fallback's pool-exhaustion reset so
 * consecutive runs rotate instead of returning the identical prefix. The
 * offset is clamped into range, so the result is never empty when the pool
 * has any unexcluded row.
 */
export function deterministicSet(
  pool: CharacterPoolRow[],
  exclude: ReadonlySet<string>,
  size: number,
  offset = 0,
): CharacterPoolRow[] {
  const ordered = pool
    .filter((row) => !exclude.has(row.character))
    .sort((a, b) => a.complexity - b.complexity || (a.character < b.character ? -1 : a.character > b.character ? 1 : 0))
  const start = Math.min(Math.max(offset, 0), Math.max(ordered.length - size, 0))
  return ordered.slice(start, start + size)
}
