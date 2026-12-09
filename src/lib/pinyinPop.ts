/**
 * Pinyin Pop 拼音消消乐 game logic (CYJ-60). Frontend-only: never imported
 * by the Deno Edge Function (onboarding pack §6), so plain extensionless TS
 * imports are safe here — same client-only posture as src/lib/charQuest.ts.
 * Pure functions + injectable rand so tests stay deterministic via seeded
 * randomness (no module-level state).
 */
import { CHAR_CARDS } from './charQuest'

export const GRID_TILES = 16
export const POINTS_PER_POP = 10
export const START_HEARTS = 3
export const HINTS_PER_RUN = 3

export interface PopTile {
  char: string
  /** Every reading the character accepts, tone marks included. A tile
      matches the target when this array CONTAINS it (exact compare), so
      same-reading tiles (木/目 both mù) both pop — unlike the quiz, where
      that ambiguity is a bug, here it is the AC #5 multi-match rule. */
  pinyin: string[]
  /** CYJ-69: a correct match no longer removes the tile — it turns green
      (`matched: true`) and stays inert on the board. Game logic (win check,
      target re-pick, hints, speaker) must route through unmatchedTiles so
      green tiles are invisible to it while remaining in the DOM. */
  matched?: boolean
}

export type BuildGridResult =
  | { ok: true; tiles: PopTile[] }
  | { ok: false; reason: string }

/**
 * Builds the 4×4 grid from server next-set rows (or the guest deck). Rows
 * are deduped by character; anything short of 16 distinct characters is an
 * error result, never a silently truncated grid (rule 12) — the screen
 * renders the visible error+retry state instead.
 */
export function buildGrid(
  rows: ReadonlyArray<{ character: string; pinyin: string[] }>,
): BuildGridResult {
  const seen = new Set<string>()
  const tiles: PopTile[] = []
  for (const row of rows) {
    if (seen.has(row.character)) continue
    seen.add(row.character)
    tiles.push({ char: row.character, pinyin: row.pinyin })
  }
  if (tiles.length !== GRID_TILES) {
    return { ok: false, reason: `expected ${GRID_TILES} distinct characters, got ${tiles.length}` }
  }
  return { ok: true, tiles }
}

/** Tone-sensitive exact compare against every reading of the tile. */
export function isMatch(tile: PopTile, target: string): boolean {
  return tile.pinyin.includes(target)
}

/**
 * CYJ-69: the single "still in play" filter. A matched (green) tile stays in
 * the tiles array but must be invisible to every game-logic decision —
 * win check, target re-pick, hint selection, speaker lookup. One shared
 * filter so no code path can forget the exclusion.
 */
export function unmatchedTiles(tiles: ReadonlyArray<PopTile>): PopTile[] {
  return tiles.filter((t) => !t.matched)
}

/**
 * CYJ-65 (CYJ-69 revision): picks the tiles a hint should highlight — the
 * first ≤2 DISTINCT tiles passing `isMatch(tile, target)`, i.e. valid moves
 * against the CURRENT target under the exact validation `resolveTap` applies.
 * Implemented via isMatch (never a parallel comparison) so a future
 * matching-rule change (e.g. CYJ-64 first-pinyin-only) flows through
 * automatically. Matched (green) tiles are excluded first, so a hint can
 * never highlight one (CYJ-69 AC #4). Deterministic grid-order selection;
 * degenerate single-match grids yield one tile, and a grid with no live
 * match yields [] (defensive — pickTarget guarantees ≥1 among unmatched).
 */
export function pickHintTiles(tiles: ReadonlyArray<PopTile>, target: string): PopTile[] {
  return unmatchedTiles(tiles).filter((t) => isMatch(t, target)).slice(0, 2)
}

/**
 * Picks the next target uniformly at random from the DISTINCT readings still
 * present on the grid — so at least one tile always matches and the game can
 * never deadlock. `rand` is injectable so tests can seed it.
 */
export function pickTarget(tiles: ReadonlyArray<PopTile>, rand: () => number = Math.random): string {
  const readings = [...new Set(tiles.flatMap((t) => t.pinyin))]
  return readings[Math.floor(rand() * readings.length)]
}

export interface TapResolution {
  popped: boolean
  points: number
  hearts: number
  gameOver: boolean
}

/**
 * Resolves one tile tap against the current target and heart count. A match
 * pops for +10 and never ends the game; a miss scores nothing, costs one
 * heart, and ends the game when the hearts reach 0.
 */
export function resolveTap(tile: PopTile, target: string, hearts: number): TapResolution {
  if (isMatch(tile, target)) {
    return { popped: true, points: POINTS_PER_POP, hearts, gameOver: false }
  }
  const left = hearts - 1
  return { popped: false, points: 0, hearts: left, gameOver: left <= 0 }
}

/**
 * Guest round (CharQuest.tsx precedent): a 16-card draw from the local
 * CHAR_CARDS deck — zero network calls, no session-gated save. Runs through
 * the same buildGrid validation so a degenerate deck fails loudly here too,
 * never as a short grid.
 */
export function drawGuestTiles(rand: () => number = Math.random): BuildGridResult {
  const deck = [...CHAR_CARDS]
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return buildGrid(deck.slice(0, GRID_TILES).map((c) => ({ character: c.char, pinyin: [c.pinyin] })))
}
