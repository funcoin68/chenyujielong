/**
 * Stroke-count → difficulty complexity, shared by the character ingest
 * pipeline. Pure function so the formula is unit-testable without a DB.
 */

/**
 * Complexity is always an integer in [1,10]: min(10, ceil(strokes / 3)).
 * Throws on non-integer or non-positive stroke counts — those are data
 * errors the ingest plan routes to the review report, never to the DB.
 */
export function complexityFromStrokes(strokes: number): number {
  if (!Number.isInteger(strokes) || strokes < 1) {
    throw new Error(`unverifiable stroke count: ${strokes}`)
  }
  return Math.min(10, Math.ceil(strokes / 3))
}
