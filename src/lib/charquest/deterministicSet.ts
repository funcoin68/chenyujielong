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
 */
export function deterministicSet(
  pool: CharacterPoolRow[],
  exclude: ReadonlySet<string>,
  size: number,
): CharacterPoolRow[] {
  return pool
    .filter((row) => !exclude.has(row.character))
    .sort((a, b) => a.complexity - b.complexity || (a.character < b.character ? -1 : a.character > b.character ? 1 : 0))
    .slice(0, size)
}
