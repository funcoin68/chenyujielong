import { describe, it, expect } from 'vitest'
import {
  GRID_TILES,
  HINTS_PER_RUN,
  POINTS_PER_POP,
  START_HEARTS,
  buildGrid,
  drawGuestTiles,
  isMatch,
  pickHintTiles,
  pickTarget,
  resolveTap,
  unmatchedTiles,
  type PopTile,
} from './pinyinPop'
import { CHAR_CARDS } from './charQuest'

const row = (character: string, ...pinyin: string[]) => ({ character, pinyin })

/** N rows with distinct characters and distinct readings (一/二/… style). */
function distinctRows(n: number) {
  return Array.from({ length: n }, (_, i) =>
    row(String.fromCodePoint(0x4e00 + i), `p${i}`),
  )
}

function tile(char: string, ...pinyin: string[]): PopTile {
  return { char, pinyin }
}

describe('buildGrid (CYJ-60)', () => {
  it('builds a 16-tile grid from 16 distinct character rows (AC #2)', () => {
    const result = buildGrid(distinctRows(GRID_TILES))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.tiles).toHaveLength(16)
    expect(new Set(result.tiles.map((t) => t.char)).size).toBe(16)
  })

  it('keeps every reading of a multi-reading character', () => {
    const rows = distinctRows(15)
    rows.push(row('好', 'hǎo', 'hào'))
    const result = buildGrid(rows)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.tiles.find((t) => t.char === '好')?.pinyin).toEqual(['hǎo', 'hào'])
  })

  it('errors on fewer than 16 distinct characters — never a short grid (rule 12)', () => {
    const result = buildGrid(distinctRows(15))
    expect(result).toEqual({
      ok: false,
      reason: 'expected 16 distinct characters, got 15',
    })
  })

  it('dedupes repeated characters before counting, and errors if that leaves fewer than 16', () => {
    const rows = distinctRows(15)
    rows.push(row('一', 'yī')) // duplicate of rows[0]
    const result = buildGrid(rows)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/16 distinct/)
  })
})

describe('isMatch (CYJ-60)', () => {
  it('matches a reading exactly, tone marks included (tone-sensitive, AC #3)', () => {
    const mu = tile('木', 'mù')
    expect(isMatch(mu, 'mù')).toBe(true)
    expect(isMatch(mu, 'mū')).toBe(false) // different tone
    expect(isMatch(mu, 'mǔ')).toBe(false)
    expect(isMatch(mu, 'mu')).toBe(false) // tone marks stripped ≠ match
    expect(isMatch(mu, 'mù ')).toBe(false)
  })

  it('matches ANY reading of the tile, not just the first', () => {
    expect(isMatch(tile('好', 'hǎo', 'hào'), 'hào')).toBe(true)
  })

  it('two tiles with the same reading both match that target (AC #5)', () => {
    expect(isMatch(tile('木', 'mù'), 'mù')).toBe(true)
    expect(isMatch(tile('目', 'mù'), 'mù')).toBe(true)
  })
})

describe('pickTarget (CYJ-60)', () => {
  const tiles = [tile('木', 'mù'), tile('目', 'mù'), tile('好', 'hǎo', 'hào'), tile('一', 'yī')]

  it('always picks a reading that at least one remaining tile matches (no deadlock, AC #5)', () => {
    // Sweep seeded rand across [0,1) — Math.random's actual range: whatever
    // is picked must be matchable, so the game can never stall on an
    // impossible target.
    for (let i = 0; i < 50; i++) {
      const r = i / 50
      const target = pickTarget(tiles, () => r)
      expect(tiles.some((t) => isMatch(t, target))).toBe(true)
    }
  })

  it('draws only from the distinct readings still on the grid', () => {
    const readings = [...new Set(tiles.flatMap((t) => t.pinyin))]
    expect(readings.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(['hào', 'hǎo', 'mù', 'yī'])
    for (let i = 0; i < 50; i++) {
      const target = pickTarget(tiles, () => i / 50)
      expect(readings).toContain(target)
    }
  })

  it('picks the first reading at rand 0 and the last at rand just under 1 (uniform over distinct readings)', () => {
    expect(pickTarget(tiles, () => 0)).toBe('mù')
    expect(pickTarget(tiles, () => 0.9999)).toBe('yī')
  })
})

describe('unmatchedTiles (CYJ-69)', () => {
  it('excludes green matched tiles while keeping every unmatched one (AC #1)', () => {
    const tiles = [
      { ...tile('木', 'mù'), matched: true },
      tile('一', 'yī'),
      { ...tile('目', 'mù'), matched: true },
      tile('好', 'hǎo', 'hào'),
    ]
    expect(unmatchedTiles(tiles).map((t) => t.char)).toEqual(['一', '好'])
  })

  it('leaves tiles without the flag untouched (matched is opt-in)', () => {
    const tiles = [tile('木', 'mù'), tile('一', 'yī')]
    expect(unmatchedTiles(tiles)).toHaveLength(2)
  })
})

describe('pickHintTiles (CYJ-65)', () => {
  const tiles = [tile('木', 'mù'), tile('目', 'mù'), tile('好', 'hǎo', 'hào'), tile('一', 'yī')]

  it('exposes 3 hints per run (AC: counter ×3 → ×0)', () => {
    expect(HINTS_PER_RUN).toBe(3)
  })

  it('every returned tile passes the same isMatch validation resolveTap uses (AC: hinted pair is actually matchable)', () => {
    // Sweep every distinct reading of the grid as the target — including the
    // multi-reading 好 — and assert each hint tile satisfies isMatch, the
    // exact check a player tap goes through.
    const readings = [...new Set(tiles.flatMap((t) => t.pinyin))]
    for (const target of readings) {
      for (const hinted of pickHintTiles(tiles, target)) {
        expect(isMatch(hinted, target)).toBe(true)
      }
    }
  })

  it('returns two DISTINCT tiles when at least two match the target (AC #5 multi-match)', () => {
    const hinted = pickHintTiles(tiles, 'mù')
    expect(hinted).toHaveLength(2)
    expect(new Set(hinted.map((t) => t.char)).size).toBe(2)
  })

  it('returns the single matching tile when exactly one matches (hào → only 好)', () => {
    const hinted = pickHintTiles(tiles, 'hào')
    expect(hinted.map((t) => t.char)).toEqual(['好'])
  })

  it('returns an empty array when nothing matches (defensive — pickTarget guarantees ≥1)', () => {
    expect(pickHintTiles(tiles, 'zz')).toEqual([])
  })

  it('deterministically picks the first matching tiles in grid order', () => {
    expect(pickHintTiles(tiles, 'mù').map((t) => t.char)).toEqual(['木', '目'])
  })

  it('never returns a green matched tile (CYJ-69, AC #4)', () => {
    const grid = [
      { ...tile('木', 'mù'), matched: true },
      tile('目', 'mù'),
      tile('好', 'hǎo', 'hào'),
      tile('一', 'yī'),
    ]
    const hinted = pickHintTiles(grid, 'mù')
    expect(hinted.map((t) => t.char)).toEqual(['目'])
    for (const t of hinted) expect(t.matched).not.toBe(true)
  })

  it('yields [] on a fully matched grid (CYJ-69 degenerate case)', () => {
    const grid = [tile('木', 'mù'), tile('目', 'mù')].map((t) => ({ ...t, matched: true }))
    expect(pickHintTiles(grid, 'mù')).toEqual([])
  })
})

describe('resolveTap (CYJ-60)', () => {
  it('a matching tap pops for +10 and never ends the game (AC #3)', () => {
    expect(resolveTap(tile('木', 'mù'), 'mù', START_HEARTS)).toEqual({
      popped: true,
      points: POINTS_PER_POP,
      hearts: START_HEARTS,
      gameOver: false,
    })
  })

  it('a non-matching tap keeps the tile, scores nothing, and costs one heart (AC #4)', () => {
    expect(resolveTap(tile('一', 'yī'), 'mù', START_HEARTS)).toEqual({
      popped: false,
      points: 0,
      hearts: START_HEARTS - 1,
      gameOver: false,
    })
  })

  it('reports gameOver when the tap empties the hearts (AC #7b)', () => {
    expect(resolveTap(tile('一', 'yī'), 'mù', 1).gameOver).toBe(true)
    expect(resolveTap(tile('一', 'yī'), 'mù', 2).gameOver).toBe(false)
  })
})

describe('drawGuestTiles (CYJ-60)', () => {
  it('draws 16 distinct characters from the local CHAR_CARDS deck (guest path, zero network)', () => {
    const result = drawGuestTiles(() => 0.42)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.tiles).toHaveLength(16)
    const chars = result.tiles.map((t) => t.char)
    expect(new Set(chars).size).toBe(16)
    const deckChars = new Set(CHAR_CARDS.map((c) => c.char))
    for (const ch of chars) expect(deckChars.has(ch)).toBe(true)
  })

  it('draws a playable grid for any seed — every tile has its deck reading', () => {
    for (const seed of [0, 0.13, 0.5, 0.87, 0.9999]) {
      const result = drawGuestTiles(() => seed)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      for (const t of result.tiles) {
        const card = CHAR_CARDS.find((c) => c.char === t.char)!
        expect(t.pinyin).toEqual([card.pinyin])
      }
    }
  })
})
