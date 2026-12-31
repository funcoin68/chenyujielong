// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PinyinPop from './PinyinPop'
import { CHAR_CARDS } from '../lib/charQuest'
import type { NextSetCharacter } from '../quest/questClient'
import { memoryStorage } from '../auth/memoryStorage'

const here = dirname(fileURLToPath(import.meta.url))

// Same convention as WaitingRoom.test.tsx: the functions URL is baked at
// build time, so tests provide one.
vi.mock('../config', () => ({ FUNCTIONS_URL: 'https://fn.example', SUPABASE_ANON_KEY: 'anon-key' }))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

const USER = { id: 'u-1', email: 'kid@example.com', display_name: 'Kid', avatar_url: null }

// 16 server rows in a fixed order. 木/目 share the reading mù (two tiles must
// both pop before the target advances, AC #5) and 好 carries two readings.
const API_ROWS: NextSetCharacter[] = [
  { character: '一', pinyin: ['yī'], complexity: 1 },
  { character: '二', pinyin: ['èr'], complexity: 1 },
  { character: '三', pinyin: ['sān'], complexity: 1 },
  { character: '人', pinyin: ['rén'], complexity: 1 },
  { character: '口', pinyin: ['kǒu'], complexity: 1 },
  { character: '手', pinyin: ['shǒu'], complexity: 1 },
  { character: '日', pinyin: ['rì'], complexity: 1 },
  { character: '月', pinyin: ['yuè'], complexity: 1 },
  { character: '水', pinyin: ['shuǐ'], complexity: 1 },
  { character: '火', pinyin: ['huǒ'], complexity: 1 },
  { character: '木', pinyin: ['mù'], complexity: 2 },
  { character: '目', pinyin: ['mù'], complexity: 2 },
  { character: '山', pinyin: ['shān'], complexity: 2 },
  { character: '石', pinyin: ['shí'], complexity: 2 },
  { character: '田', pinyin: ['tián'], complexity: 2 },
  { character: '好', pinyin: ['hǎo', 'hào'], complexity: 2 },
]

function stubFetch(signedIn: boolean) {
  const spy = vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) {
      return Promise.resolve(
        signedIn
          ? new Response(JSON.stringify({ user: USER }), { status: 200 })
          : new Response(JSON.stringify({ error: 'no session' }), { status: 401 }),
      )
    }
    if (url.includes('/char-quest/next-set')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ characters: API_ROWS, based_on_sessions: [], fallback: false }),
          { status: 200 },
        ),
      )
    }
    if (url.includes('/char-quest/result')) {
      return Promise.resolve(new Response('{"sessionId":"s1"}', { status: 201 }))
    }
    return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function renderGame(): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/games/pinyin-pop']}>
        <Routes>
          <Route path="/games/pinyin-pop" element={<PinyinPop />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await flush()
  return container
}

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

const tilesOf = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLButtonElement>('.pp-tile'))
const targetOf = (c: HTMLElement) => c.querySelector('.pp-target-pinyin')!.textContent!.trim()
const scoreLabelOf = (c: HTMLElement) => c.querySelector('[aria-label^="Score "]')?.getAttribute('aria-label')
const heartsLabelOf = (c: HTMLElement) => c.querySelector('[aria-label^="Hearts "]')?.getAttribute('aria-label')

/** The first UNMATCHED tile whose server row carries the current target
    reading (CYJ-69: green tiles stay on the grid and must be skipped). */
function matchingTile(c: HTMLElement) {
  const target = targetOf(c)
  const tile = tilesOf(c).find((t) => {
    if (t.classList.contains('pp-tile--matched')) return false
    const row = API_ROWS.find((r) => r.character === t.textContent!.trim())!
    return row.pinyin.includes(target)
  })
  expect(tile, `an unmatched tile matching ${target}`).toBeDefined()
  return tile!
}

/** The first UNMATCHED tile whose readings do NOT include the current target. */
function nonMatchingTile(c: HTMLElement) {
  const target = targetOf(c)
  const tile = tilesOf(c).find((t) => {
    if (t.classList.contains('pp-tile--matched')) return false
    const row = API_ROWS.find((r) => r.character === t.textContent!.trim())!
    return !row.pinyin.includes(target)
  })
  expect(tile, `an unmatched tile not matching ${target}`).toBeDefined()
  return tile!
}

/** Guest-deck variant: readings come from CHAR_CARDS, not API_ROWS. */
function guestNonMatchingTile(c: HTMLElement) {
  const target = targetOf(c)
  return tilesOf(c).find((t) => CHAR_CARDS.find((card) => card.char === t.textContent!.trim())!.pinyin !== target)!
}

const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

/** The Hint button, wherever it renders in the chips row. */
const hintButtonOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.trim().startsWith('Hint'),
  )

/** Highlighted hint tiles. */
const hintedTilesOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('.pp-tile--hint'))

/** Green (matched) tiles — CYJ-69: they stay on the board, inert. */
const matchedTilesOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('.pp-tile--matched'))

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('PinyinPop screen (CYJ-60)', () => {
  it('renders 16 distinct character tiles and a target pinyin prompt above the grid (AC #2)', async () => {
    stubFetch(true)
    const container = await renderGame()

    const tiles = tilesOf(container)
    expect(tiles).toHaveLength(16)
    const chars = tiles.map((t) => t.textContent!.trim())
    expect(new Set(chars).size).toBe(16)
    // The grid renders exactly the server's set, in server order.
    expect(chars).toEqual(API_ROWS.map((r) => r.character))

    const target = targetOf(container)
    // The target is a real reading of at least one tile on the grid.
    expect(API_ROWS.some((r) => r.pinyin.includes(target))).toBe(true)

    // The prompt sits above the grid in DOM order (AC #2).
    const prompt = container.querySelector('.pp-target')!
    const grid = container.querySelector('.pp-grid')!
    expect(
      prompt.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // The standalone screen has no End Game control (CYJ-62: embedded-only).
    expect(
      Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'End Game'),
    ).toBe(false)
  })

  it('fetches the signed-in set from the char-quest next-set endpoint with game=pinyin_pop (AC #6/#7)', async () => {
    const spy = stubFetch(true)
    await renderGame()
    const call = spy.mock.calls.find(([url]) => String(url).includes('/char-quest/next-set'))
    expect(call).toBeDefined()
    expect(String(call![0])).toBe('https://fn.example/char-quest/next-set?size=16&game=pinyin_pop')
  })

  it('popping a matching tile turns it green, keeps it on the board, and adds 10 points (CYJ-69 AC #1)', async () => {
    stubFetch(true)
    const container = await renderGame()
    expect(scoreLabelOf(container)).toBe('Score 0')

    const char = matchingTile(container).textContent!.trim()
    await click(matchingTile(container))

    const tiles = tilesOf(container)
    expect(tiles).toHaveLength(16)
    const popped = tiles.find((t) => t.textContent!.trim() === char)!
    expect(popped.classList.contains('pp-tile--matched')).toBe(true)
    expect(popped.disabled).toBe(true)
    expect(scoreLabelOf(container)).toBe('Score 10')
  })

  it('clicking a green matched tile is fully inert — no score, heart, or state change (CYJ-69 AC #3)', async () => {
    stubFetch(true)
    const container = await renderGame()

    await click(matchingTile(container))
    const green = matchedTilesOf(container)
    expect(green).toHaveLength(1)

    const before = scoreLabelOf(container)
    const heartsBefore = heartsLabelOf(container)
    const charsBefore = tilesOf(container).map((t) => t.textContent!.trim()).join(',')
    await click(green[0])

    expect(scoreLabelOf(container)).toBe(before)
    expect(heartsLabelOf(container)).toBe(heartsBefore)
    expect(tilesOf(container).map((t) => t.textContent!.trim()).join(',')).toBe(charsBefore)
    // Still one green tile — the click produced no second match attempt.
    expect(matchedTilesOf(container)).toHaveLength(1)
  })

  it('the target pinyin prompt keeps its default styling after a match — never green (CYJ-69 AC #2)', async () => {
    stubFetch(true)
    const container = await renderGame()

    await click(matchingTile(container))
    expect(matchedTilesOf(container)).toHaveLength(1)

    const prompt = container.querySelector('.pp-target-pinyin')!
    expect(prompt.classList.contains('pp-tile--matched')).toBe(false)
    expect(prompt.classList.length).toBe(1) // .pp-target-pinyin only
  })

  it('a wrong tap shakes the tile, keeps it and the score, and costs one heart (AC #4)', async () => {
    stubFetch(true)
    const container = await renderGame()
    const tile = nonMatchingTile(container)

    await click(tile)

    const chars = tilesOf(container).map((t) => t.textContent!.trim())
    expect(chars).toHaveLength(16)
    expect(chars).toContain(tile.textContent!.trim())
    expect(scoreLabelOf(container)).toBe('Score 0')
    expect(heartsLabelOf(container)).toBe('Hearts 2')
    expect(tile.classList.contains('pp-tile--shake')).toBe(true)
    // The grid stays playable after a wrong tap — the tile is not removed.
    expect(tile.disabled).toBe(false)
  })

  it('matching every tile with the target swaps in a new target while green tiles stay on the grid (AC #5, CYJ-69)', async () => {
    stubFetch(true)
    const container = await renderGame()

    let targetChanges = 0
    for (let pop = 0; pop < 16; pop++) {
      const target = targetOf(container)
      const match = matchingTile(container)
      await click(match)
      const tiles = tilesOf(container)
      expect(tiles).toHaveLength(16)
      if (matchedTilesOf(container).length === 16) break // win — covered by its own test
      const nowTarget = targetOf(container)
      const stillHasMatch = tiles.some((t) => {
        if (t.classList.contains('pp-tile--matched')) return false
        const row = API_ROWS.find((r) => r.character === t.textContent!.trim())!
        return row.pinyin.includes(target)
      })
      if (stillHasMatch) {
        // Tiles carrying the target remain → the prompt must not move yet.
        expect(nowTarget).toBe(target)
      } else {
        // All of the target's unmatched tiles are gone → a fresh target from
        // the tiles still live on the grid, guaranteed matchable.
        expect(nowTarget).not.toBe(target)
        const row = API_ROWS.find((r) =>
          tiles.some((t) => !t.classList.contains('pp-tile--matched') && t.textContent!.trim() === r.character && r.pinyin.includes(nowTarget)),
        )
        expect(row).toBeDefined()
        targetChanges++
      }
    }
    expect(targetChanges).toBeGreaterThan(0)
  })

  it('clearing the whole grid wins with the final score and saves exactly one pinyin_pop result — 16 green tiles remain on the board (AC #7a/AC #8, CYJ-69)', async () => {
    const spy = stubFetch(true)
    const container = await renderGame()

    for (let pop = 0; pop < 16; pop++) {
      if (matchedTilesOf(container).length === 16) break
      await click(matchingTile(container))
    }

    const tiles = tilesOf(container)
    expect(tiles).toHaveLength(16)
    for (const tile of tiles) {
      expect(tile.classList.contains('pp-tile--matched')).toBe(true)
      expect(tile.disabled).toBe(true)
    }
    expect(container.querySelector('.pp-over')).not.toBeNull()
    expect(container.querySelector('.pp-over-kicker')!.textContent).toContain('Grid cleared')
    expect(container.querySelector('[aria-label^="Final score "]')?.getAttribute('aria-label')).toBe('Final score 160')

    const saves = resultCallsOf(spy)
    expect(saves).toHaveLength(1)
    const body = JSON.parse((saves[0][1] as RequestInit).body as string)
    expect(body.game_type).toBe('pinyin_pop')
    expect(body.score).toBe('16/16')
    expect(Object.keys(body.result)).toHaveLength(16)
    for (const outcome of Object.values(body.result)) expect(outcome).toBe('y')
    // A settled save must not re-fire on later flushes (CYJ-44 discipline).
    await flush()
    expect(resultCallsOf(spy)).toHaveLength(1)
  })

  it('three wrong taps end the game with the final score and save "0/16" with every character un-popped (AC #4/AC #7b/AC #8)', async () => {
    const spy = stubFetch(true)
    const container = await renderGame()
    const tile = nonMatchingTile(container)

    await click(tile)
    expect(heartsLabelOf(container)).toBe('Hearts 2')
    expect(container.querySelector('.pp-over')).toBeNull()
    await click(tile)
    expect(heartsLabelOf(container)).toBe('Hearts 1')
    await click(tile)

    expect(container.querySelector('.pp-over')).not.toBeNull()
    expect(container.querySelector('.pp-over-kicker')!.textContent).toContain('Out of hearts')
    expect(container.querySelector('[aria-label^="Final score "]')?.getAttribute('aria-label')).toBe('Final score 0')

    const saves = resultCallsOf(spy)
    expect(saves).toHaveLength(1)
    const body = JSON.parse((saves[0][1] as RequestInit).body as string)
    expect(body.game_type).toBe('pinyin_pop')
    expect(body.score).toBe('0/16')
    expect(Object.keys(body.result)).toHaveLength(16)
    for (const outcome of Object.values(body.result)) expect(outcome).toBe('n')
  })

  it('a guest run plays the local deck with zero game-server calls (no next-set, no save)', async () => {
    const spy = stubFetch(false)
    const container = await renderGame()

    const tiles = tilesOf(container)
    expect(tiles).toHaveLength(16)
    const target = targetOf(container)
    expect(CHAR_CARDS.map((c) => c.pinyin)).toContain(target)
    expect(CHAR_CARDS.map((c) => c.char)).toContain(tiles[0].textContent!.trim())

    // Three wrong taps end the guest game…
    const wrong = guestNonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)
    expect(container.querySelector('.pp-over')).not.toBeNull()

    // …but a guest never touches the session-gated endpoints.
    const gameCalls = spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/'))
    expect(gameCalls).toHaveLength(0)
  })

  it('CYJ-107 AC #6: consecutive guest runs draw randomized 16-tile subsets of CHAR_CARDS with zero /next-set or /result calls', async () => {
    const spy = stubFetch(false)
    const container = await renderGame()
    const deckChars = new Set(CHAR_CARDS.map((c) => c.char))
    const seenGrids = new Set<string>()

    for (let run = 0; run < 3; run++) {
      const tiles = tilesOf(container)
      expect(tiles).toHaveLength(16)
      const chars = tiles.map((t) => t.textContent!.trim())
      expect(new Set(chars).size).toBe(16)
      for (const c of chars) expect(deckChars.has(c)).toBe(true)
      seenGrids.add(chars.join(','))

      const wrong = guestNonMatchingTile(container)
      await click(wrong)
      await click(wrong)
      await click(wrong)
      expect(container.querySelector('.pp-over')).not.toBeNull()
      const playAgain = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Play again')!
      await click(playAgain)
    }

    expect(seenGrids.size).toBeGreaterThan(1)
    const gameCalls = spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/'))
    expect(gameCalls).toHaveLength(0)
  })
})

// CYJ-112: no tile may render highlighted/marked selected when the board
// changes — after a pop, after the target re-picks, and after replay. Root
// cause: a tap disables the tapped tile and Chrome relocates focus to the
// next tile, which keeps the focus outline into the next board state. Tiles
// are keyed by character and persist across all of those transitions, so the
// browser precondition is modeled by focusing a live bystander tile
// explicitly (jsdom doesn't replicate relocation-on-disable; documented in
// the plan). Assertions tie to the AC — no tile holds focus — not to the
// implementation (rule 9).
describe('PinyinPop no pre-selected tile (CYJ-112)', () => {
  // Focus only works on nodes connected to the document, so these tests
  // render into a <body>-attached container and clean it up themselves.
  const attached: HTMLElement[] = []

  async function renderGameAttached(): Promise<HTMLElement> {
    const container = document.createElement('div')
    document.body.appendChild(container)
    attached.push(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/games/pinyin-pop']}>
          <Routes>
            <Route path="/games/pinyin-pop" element={<PinyinPop />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await flush()
    return container
  }

  afterEach(() => {
    for (const container of attached.splice(0)) container.remove()
  })

  /** Guest-deck variant of matchingTile: CHAR_CARDS rows carry one pinyin. */
  function guestMatchingTile(c: HTMLElement) {
    const target = targetOf(c)
    return tilesOf(c).find(
      (t) => CHAR_CARDS.find((card) => card.char === t.textContent!.trim())!.pinyin === target,
    )!
  }

  /** The AC assertion, in one place: no grid tile holds focus. */
  function expectNoTileFocused(c: HTMLElement) {
    expect(document.activeElement).toBe(document.body)
    for (const tile of tilesOf(c)) {
      expect(tile).not.toBe(document.activeElement)
    }
  }

  it('after popping a matching tile, no tile keeps the focus outline (AC #2/#3)', async () => {
    stubFetch(false)
    const container = await renderGameAttached()

    // Browser precondition: focus sits on a live bystander tile while the
    // tapped tile goes disabled (Chrome's relocation; placed explicitly).
    const bystander = guestNonMatchingTile(container)
    bystander.focus()
    expect(document.activeElement).toBe(bystander)

    await click(guestMatchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    expectNoTileFocused(container)
  })

  it('when the target re-picks after its matches are gone, no tile keeps focus (AC #3)', async () => {
    stubFetch(true)
    const container = await renderGameAttached()

    const initialTarget = targetOf(container)
    const bystander = tilesOf(container).find((t) => {
      const row = API_ROWS.find((r) => r.character === t.textContent!.trim())!
      return !row.pinyin.includes(initialTarget)
    })!
    bystander.focus()

    // Pop every unmatched tile carrying the target (木/目 both read mù, so
    // this is up to two pops) — the prompt must re-pick from the live grid.
    while (targetOf(container) === initialTarget) {
      await click(matchingTile(container))
    }
    expect(targetOf(container)).not.toBe(initialTarget)
    expectNoTileFocused(container)
  })

  it('after replaying a run, the fresh grid renders with no tile focused (AC #4)', async () => {
    stubFetch(false)
    const container = await renderGameAttached()

    const wrong = guestNonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)
    expect(container.querySelector('.pp-over')).not.toBeNull()

    const again = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Play again',
    )!
    await click(again)
    await flush()

    expect(tilesOf(container)).toHaveLength(16)
    // Literal AC: the fresh grid renders unfocused.
    expectNoTileFocused(container)

    // Teeth: model the browser dropping focus onto a fresh tile, then pop —
    // the leftover focus must not survive the board change on the new run.
    const bystander = guestNonMatchingTile(container)
    bystander.focus()
    await click(guestMatchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    expectNoTileFocused(container)
  })
})

// CYJ-65: the Hint control. Each use highlights tiles that are valid moves
// right now — every highlighted tile passes the same match validation a
// player tap goes through (isMatch against the displayed target).
describe('PinyinPop hints (CYJ-65)', () => {
  it('Hint starts at ×3; one use highlights a pair of tiles that each match the displayed target (AC #1/#2)', async () => {
    stubFetch(true)
    const container = await renderGame()

    const hint = hintButtonOf(container)!
    expect(hint.textContent).toContain('×3')
    expect(hint.disabled).toBe(false)
    expect(hint.getAttribute('aria-label')).toBe('3 of 3 hints remaining')

    await click(hint)

    const target = targetOf(container)
    const hinted = hintedTilesOf(container)
    expect(hinted.length).toBeGreaterThanOrEqual(1)
    expect(hinted.length).toBeLessThanOrEqual(2)
    for (const tile of hinted) {
      // Same match validation as a player move: the tile's readings include
      // the current target.
      const row = API_ROWS.find((r) => r.character === tile.textContent!.trim())!
      expect(row.pinyin.includes(target)).toBe(true)
    }
    // The counter decremented and the label reflects it (AC #3).
    expect(hint.textContent).toContain('×2')
    expect(hint.getAttribute('aria-label')).toBe('2 of 3 hints remaining')
  })

  it('the label progresses ×3 → ×2 → ×1 across three uses, then the button is disabled and inert (AC #3/#4)', async () => {
    stubFetch(true)
    const container = await renderGame()
    const hint = hintButtonOf(container)!

    for (const expected of ['×2', '×1', '×0']) {
      await click(hint)
      expect(hint.textContent).toContain(expected)
      // Clear the highlight so the next use is allowed (a re-tap while
      // highlighted is a deliberate no-op).
      await click(matchingTile(container))
    }

    expect(hint.disabled).toBe(true)
    expect(hint.getAttribute('aria-label')).toBe('0 of 3 hints remaining')
    // Tapping the disabled button changes nothing (AC #4).
    await click(hint)
    expect(hintedTilesOf(container)).toHaveLength(0)
  })

  it('tapping any board tile clears the highlight (AC #2: until the player acts or the board changes)', async () => {
    stubFetch(true)
    const container = await renderGame()
    const hint = hintButtonOf(container)!

    await click(hint)
    expect(hintedTilesOf(container).length).toBeGreaterThan(0)

    // A wrong tap keeps the tile, costs a heart, and clears the highlight.
    await click(nonMatchingTile(container))
    expect(hintedTilesOf(container)).toHaveLength(0)

    // A right tap pops the tile and clears the highlight.
    await click(hint)
    expect(hintedTilesOf(container).length).toBeGreaterThan(0)
    await click(matchingTile(container))
    expect(hintedTilesOf(container)).toHaveLength(0)
  })

  it('starting a new run resets the counter to ×3 and clears any active highlight (AC #5)', async () => {
    stubFetch(true)
    const container = await renderGame()
    const hint = hintButtonOf(container)!

    await click(hint)
    expect(hintedTilesOf(container).length).toBeGreaterThan(0)

    // End the run with three wrong taps, then Play again.
    const wrong = nonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)
    expect(container.querySelector('.pp-over')).not.toBeNull()

    const again = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Play again',
    )!
    await click(again)
    await flush()

    expect(hintButtonOf(container)!.textContent).toContain('×3')
    expect(hintedTilesOf(container)).toHaveLength(0)
  })

  it('a hint never highlights a green matched tile — only currently valid live tiles (CYJ-69 AC #4)', async () => {
    stubFetch(true)
    const container = await renderGame()

    // Match one tile of the mù pair (木/目), leaving its twin live.
    await click(matchingTile(container))
    expect(matchedTilesOf(container)).toHaveLength(1)

    // While the target still has a live match, a hint must not touch green.
    await click(hintButtonOf(container)!)
    const hinted = hintedTilesOf(container)
    expect(hinted.length).toBeGreaterThan(0)
    for (const tile of hinted) {
      expect(tile.classList.contains('pp-tile--matched')).toBe(false)
      const row = API_ROWS.find((r) => r.character === tile.textContent!.trim())!
      expect(row.pinyin.includes(targetOf(container))).toBe(true)
    }

    // A second use after the board has more green: hints still draw only
    // from live tiles (the highlight from use #1 was retired by the tap).
    await click(matchingTile(container))
    expect(matchedTilesOf(container).length).toBeGreaterThanOrEqual(2)
    await click(hintButtonOf(container)!)
    for (const tile of hintedTilesOf(container)) {
      expect(tile.classList.contains('pp-tile--matched')).toBe(false)
    }
  })

  it('a guest run gets hints too — a valid pair highlights with zero game-server calls', async () => {
    const spy = stubFetch(false)
    const container = await renderGame()
    const hint = hintButtonOf(container)!

    await click(hint)

    const target = targetOf(container)
    const hinted = hintedTilesOf(container)
    expect(hinted.length).toBeGreaterThanOrEqual(1)
    for (const tile of hinted) {
      const card = CHAR_CARDS.find((c) => c.char === tile.textContent!.trim())!
      expect(card.pinyin).toBe(target)
    }

    const gameCalls = spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/'))
    expect(gameCalls).toHaveLength(0)
  })
})

// CYJ-72: the board's Chinese characters (tiles + title) resolve to the
// 楷书 --font-idiom stack; the pinyin prompt and mono chips keep their
// pre-existing non-CJK stacks. CYJ-76 supersedes the 楷书 stack with system
// Song (宋体) — the tile test locks the Song faces instead.
// jsdom applies no stylesheets, so resolution
// is asserted against the CSS sources the rendered classes consume
// (tokens.test.ts --font-idiom test idiom).
describe('PinyinPop font resolution (CYJ-72, stack updated CYJ-76)', () => {
  const rootCss = readFileSync(resolve(here, '../index.css'), 'utf8')
  const popCss = readFileSync(resolve(here, 'PinyinPop.css'), 'utf8')

  /** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
  const decl = (css: string, selector: string, prop: string) =>
    (css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '').match(
      new RegExp(`${prop}\\s*:\\s*([^;]+);`),
    )?.[1].trim()

  const rootBlock = rootCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''

  /** Value of a custom property definition `--name: <value>;` in :root. */
  function tokenStack(name: string): string {
    const raw = rootBlock.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]
    expect(raw, `${name} must be defined in :root`).toBeTruthy()
    return raw!.trim()
  }

  const idiomStack = tokenStack('--font-idiom')
  const numeralsStack = tokenStack('--font-numerals')

  it('every grid tile carries a Chinese character and resolves to the --font-idiom Song stack (AC #2, CYJ-76)', async () => {
    stubFetch(true)
    const container = await renderGame()

    const tiles = tilesOf(container)
    expect(tiles).toHaveLength(16)
    for (const tile of tiles) {
      const text = tile.textContent!.trim()
      expect(text, `tile ${text} must be a CJK codepoint`).toMatch(/^\p{Script=Han}$/u)
    }

    expect(decl(popCss, '\\.pp-tile', 'font-family')).toBe('var(--font-idiom)')
    // Song faces lead ('Songti SC'/STSong macOS, SimSun Windows); the sans CJK
    // tail keeps glyphs visible on Song-less hosts. 楷书 faces are gone.
    for (const face of ["'Songti SC'", 'STSong', 'SimSun', "'Noto Sans SC'", 'sans-serif']) {
      expect(idiomStack, `--font-idiom must contain ${face}`).toContain(face)
    }
    for (const kai of ['KaiTi', 'STKaiti', "'Ma Shan Zheng'"]) {
      expect(idiomStack, `--font-idiom must not contain ${kai}`).not.toContain(kai)
    }
  })

  it('the game title renders Chinese characters in the same Song stack', () => {
    expect(decl(popCss, '\\.pp-title span', 'font-family')).toBe('var(--font-idiom)')
  })

  it('the target pinyin prompt and mono chips keep the pre-existing non-CJK stacks (AC #3)', () => {
    expect(decl(popCss, '\\.pp-target-pinyin', 'font-family')).toBe('var(--font-numerals)')
    // Romanization never takes 楷书 OR Song faces (CYJ-72 AC #3, CYJ-76).
    for (const face of [
      'KaiTi',
      'STKaiti',
      'Songti SC',
      'STSong',
      'SimSun',
      'NSimSun',
      'Noto Serif CJK SC',
      'Noto Serif SC',
    ]) {
      expect(numeralsStack, `--font-numerals must not contain ${face}`).not.toContain(face)
    }
    expect(decl(popCss, '\\.pp \\.chip', 'font-family')).toBe(
      "'Space Mono', 'Noto Sans SC', monospace",
    )
  })
})
// topbar (the Modal supplies title + close) and renders a <div> instead of a
// <main> so the page keeps a single <main> landmark.
describe('PinyinPop embedded mode (CYJ-61)', () => {
  it('embedded omits the topbar and does not render a <main>', async () => {
    stubFetch(false)
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded />
        </MemoryRouter>,
      )
    })
    await flush()

    expect(container.querySelector('.pp')).not.toBeNull()
    expect(container.querySelector('.pp-topbar')).toBeNull()
    expect(container.querySelector('main')).toBeNull()
    // The game still boots and plays identically to the routed version.
    expect(tilesOf(container)).toHaveLength(16)
    expect(container.querySelector('.pp-target')).not.toBeNull()
  })

  // CYJ-62 AC #3/#4: the embedded game carries an End Game control wired to
  // onExit; invoking it mid-round persists nothing — the save effect only
  // fires on a natural finish (phase 'over'), which End Game never reaches.
  it('embedded End Game invokes onExit and never saves mid-round', async () => {
    const spy = stubFetch(true)
    const onExit = vi.fn()
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded onExit={onExit} />
        </MemoryRouter>,
      )
    })
    await flush()

    const end = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'End Game',
    )!
    expect(end).toBeDefined()

    // Get the round visibly in progress, then quit — CYJ-74: the tap opens
    // the confirmation dialog (onExit is NOT called yet)…
    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    await click(end)
    expect(onExit).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    // …and confirming ("End game") invokes onExit once, still saving nothing.
    const confirm = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'End game',
    )!
    await click(confirm)

    expect(onExit).toHaveBeenCalledTimes(1)
    expect(resultCallsOf(spy)).toHaveLength(0)
  })

  // CYJ-62 AC #6/#7 (CYJ-68 revision): the speaker button sits immediately
  // right of the target prompt on the same row and speaks the matching
  // CHARACTER — the same kind of input Pinyin Quest feeds the engine — not
  // the tone-marked pinyin string.
  it('embedded speaker button speaks the matching character with lang zh-CN', async () => {
    stubFetch(true)
    const utterances: { text: string; lang: string }[] = []
    const speak = vi.fn((u: { text: string; lang: string }) => {
      utterances.push(u)
    })
    const cancel = vi.fn()
    class MockUtterance {
      text: string
      lang = ''
      voice: unknown = null
      constructor(text: string) {
        this.text = text
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] })
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)

    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded />
        </MemoryRouter>,
      )
    })
    await flush()

    const prompt = container.querySelector('.pp-target-pinyin')!
    const target = prompt.textContent!.trim()
    // The character on the first tile whose readings include the target —
    // exactly what the screen's find(isMatch) resolves.
    const tileChar = matchingTile(container).textContent!.trim()
    const button = container.querySelector<HTMLButtonElement>(
      'button.pp-speak[aria-label="Hear it pronounced"]',
    )!
    const row = prompt.parentElement!
    expect(row.classList.contains('pp-target-row')).toBe(true)
    expect(button.parentElement).toBe(row)
    expect(prompt.nextElementSibling).toBe(button)

    await click(button)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances).toHaveLength(1)
    // CYJ-68: the engine hears the character, not the pinyin string.
    expect(utterances[0].text).toBe(tileChar)
    expect(utterances[0].text).not.toBe(target)
    expect(utterances[0].lang).toBe('zh-CN')

    // Re-click replays: cancel + a fresh utterance.
    await click(button)
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(utterances).toHaveLength(2)
  })

  // CYJ-68: after a win every tile is green (CYJ-69), so the speaker's
  // !matched && isMatch lookup yields nothing and it falls back to the pinyin
  // string — speech still fires exactly once and nothing throws (both
  // branches of `?? target` covered).
  it('after a win the speaker still speaks via the pinyin fallback', async () => {
    stubFetch(true)
    const utterances: { text: string; lang: string }[] = []
    const speak = vi.fn((u: { text: string; lang: string }) => {
      utterances.push(u)
    })
    const cancel = vi.fn()
    class MockUtterance {
      text: string
      lang = ''
      voice: unknown = null
      constructor(text: string) {
        this.text = text
      }
    }
    vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] })
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)

    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded />
        </MemoryRouter>,
      )
    })
    await flush()

    for (let pop = 0; pop < 16; pop++) {
      if (matchedTilesOf(container).length === 16) break
      await click(matchingTile(container))
    }
    // The full-green board stays behind the win overlay (CYJ-69 AC #1).
    expect(tilesOf(container)).toHaveLength(16)
    expect(matchedTilesOf(container)).toHaveLength(16)

    const button = container.querySelector<HTMLButtonElement>(
      'button.pp-speak[aria-label="Hear it pronounced"]',
    )!
    await click(button)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances).toHaveLength(1)
    // Empty grid → the displayed pinyin string is spoken, not silence.
    expect(utterances[0].text).toBe(targetOf(container))
    expect(utterances[0].lang).toBe('zh-CN')
  })
})

// CYJ-74: the CYJ-47 two-step end-game confirmation, mirrored into Pinyin
// Pop. Tapping End Game opens the same dialog (same copy, same 确认/取消
// buttons as Pinyin Quest); confirming quits via onExit, canceling (or any
// dismissal path) resumes with the pre-tap board, score, and hearts intact.
describe('PinyinPop end-game confirmation (CYJ-74)', () => {
  async function renderEmbedded(onExit?: () => void): Promise<HTMLElement> {
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded onExit={onExit} />
        </MemoryRouter>,
      )
    })
    await flush()
    return container
  }

  const endGameButtonOf = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'End Game')!
  const dialogOf = (c: HTMLElement) => c.querySelector('[role="dialog"]')

  // AC #1: the tap opens the dialog and does NOT end the run.
  it('tapping End Game opens the confirmation dialog and does NOT end the run (AC #1)', async () => {
    stubFetch(true)
    const onExit = vi.fn()
    const container = await renderEmbedded(onExit)

    const heartsBefore = heartsLabelOf(container)
    await click(endGameButtonOf(container))

    const dialog = dialogOf(container)
    expect(dialog).not.toBeNull()
    // Same copy and buttons as Pinyin Quest's end-game confirmation (CYJ-47).
    expect(dialog!.querySelector('.modal-title')!.textContent).toBe('End this quest?')
    expect(dialog!.textContent).toContain(
      "Ending now discards this round — your answers and score so far won't be saved.",
    )
    expect(onExit).not.toHaveBeenCalled()
    // Board, score, and hearts are untouched by merely opening the dialog.
    expect(scoreLabelOf(container)).toBe('Score 0')
    expect(heartsLabelOf(container)).toBe(heartsBefore)
    expect(tilesOf(container)).toHaveLength(16)

    // The freeze guard holds even for a keyboard/pointer activation of a
    // behind-scrim tile: no pop, no heart, no score while the dialog is up.
    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 0')
    expect(heartsLabelOf(container)).toBe(heartsBefore)
    expect(matchedTilesOf(container)).toHaveLength(0)
  })

  // AC #4: cancel dismisses the dialog and gameplay genuinely resumes — same
  // board, score, and hearts, and a further matching tap still pops.
  it('cancel closes the dialog and resumes with the pre-tap board, score, and hearts intact (AC #4)', async () => {
    const onExit = vi.fn()
    stubFetch(true)
    const container = await renderEmbedded(onExit)

    await click(matchingTile(container))
    const char = matchedTilesOf(container)[0].textContent!.trim()
    expect(scoreLabelOf(container)).toBe('Score 10')

    await click(endGameButtonOf(container))
    expect(dialogOf(container)).not.toBeNull()

    const keep = Array.from(dialogOf(container)!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Keep playing',
    )!
    await click(keep)

    expect(dialogOf(container)).toBeNull()
    expect(onExit).not.toHaveBeenCalled()
    expect(scoreLabelOf(container)).toBe('Score 10')
    expect(heartsLabelOf(container)).toBe('Hearts 3')
    // The popped tile is still green and inert on the same board.
    const popped = tilesOf(container).find((t) => t.textContent!.trim() === char)!
    expect(popped.classList.contains('pp-tile--matched')).toBe(true)
    expect(popped.disabled).toBe(true)

    // The freeze guard lifted: a further matching tap works (score 20).
    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 20')
  })

  // AC #4: the ✕ path (also Esc/backdrop on the default dismissable Modal)
  // dismisses and resumes with pre-tap state intact.
  it('closing the dialog via its ✕ dismisses and resumes (AC #4)', async () => {
    stubFetch(true)
    const container = await renderEmbedded(vi.fn())

    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    await click(endGameButtonOf(container))
    expect(dialogOf(container)).not.toBeNull()

    const close = dialogOf(container)!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
    await click(close)

    expect(dialogOf(container)).toBeNull()
    expect(scoreLabelOf(container)).toBe('Score 10')
    expect(heartsLabelOf(container)).toBe('Hearts 3')
    expect(matchedTilesOf(container)).toHaveLength(1)
  })

  // AC #3: confirm ends the run via onExit and persists nothing — the save
  // effect is gated on phase 'over', which the quit path never enters.
  it('confirm ends the run via onExit and persists nothing (AC #3)', async () => {
    const spy = stubFetch(true)
    const onExit = vi.fn()
    const container = await renderEmbedded(onExit)

    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    await click(endGameButtonOf(container))

    const confirm = Array.from(dialogOf(container)!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'End game',
    )!
    await click(confirm)

    expect(onExit).toHaveBeenCalledTimes(1)
    expect(dialogOf(container)).toBeNull()
    expect(resultCallsOf(spy)).toHaveLength(0)
    // No late save even after further flushes (CYJ-44 save-once discipline).
    await flush()
    expect(resultCallsOf(spy)).toHaveLength(0)
  })

  // AC #5: the End Game control and the dialog actions are real, enabled
  // <button type="button"> elements — keyboard/touch reachable by native
  // semantics (no anchors or disabled stubs).
  it('the End Game control and dialog buttons are reachable real buttons (AC #5)', async () => {
    stubFetch(true)
    const container = await renderEmbedded(vi.fn())

    const end = endGameButtonOf(container)
    expect(end.tagName).toBe('BUTTON')
    expect(end.getAttribute('type')).toBe('button')
    expect(end.disabled).toBe(false)

    await click(end)
    const dialog = dialogOf(container)!
    const actions = ['Keep playing', 'End game'].map(
      (label) =>
        Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.textContent?.trim() === label,
        )!,
    )
    for (const action of actions) {
      expect(action.tagName).toBe('BUTTON')
      expect(action.getAttribute('type')).toBe('button')
      expect(action.disabled).toBe(false)
    }
  })
})

describe('PinyinPop over screen (CYJ-78)', () => {
  async function renderEmbedded(onExit?: () => void): Promise<HTMLElement> {
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded onExit={onExit} />
        </MemoryRouter>,
      )
    })
    await flush()
    return container
  }

  const returnToPlazaButtonOf = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Return to Game Plaza',
    )

  // AC #1/#2/#3: the over screen's plaza control is a "Return to Game Plaza"
  // pill in the Pinyin Quest ghost style; one tap exits with no confirmation
  // dialog. (Label per CYJ-131: both quest completion actions are normalized.)
  it('ends the run into a "Return to Game Plaza" pill that exits in one tap with no dialog (AC #1/#2/#3)', async () => {
    stubFetch(true)
    const onExit = vi.fn()
    const container = await renderEmbedded(onExit)

    // Drive to phase 'over' with three wrong taps (CYJ-65 test pattern).
    const wrong = nonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)
    expect(container.querySelector('.pp-over')).not.toBeNull()

    // AC #1: exact label, Pinyin Quest ghost-pill classes; old copy gone.
    const plazaBtn = returnToPlazaButtonOf(container)!
    expect(plazaBtn).toBeDefined()
    expect(plazaBtn.classList.contains('push-btn')).toBe(true)
    expect(plazaBtn.classList.contains('push-btn--ghost')).toBe(true)
    expect(container.textContent).not.toContain('Back to the plaza')
    // The round is already over, so no confirmation dialog exists (AC #2).
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // AC #2: one tap calls onExit exactly once.
    await click(plazaBtn)
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  // CYJ-79: the over screen leads with private mastery feedback and a next step.
  it('renders private mastery feedback and a next step on the over screen', async () => {
    stubFetch(true)
    const container = await renderEmbedded(vi.fn())

    const wrong = nonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)

    const over = container.querySelector('.pp-over')!
    expect(over).not.toBeNull()
    expect(over.textContent).toContain('Mastery: 0 of 16 characters matched.')
    expect(over.textContent).toContain('Next step: practice 一 二 三 on your next run.')
    expect(over.textContent).not.toMatch(/\bages?\s*\d+/i)
    expect(returnToPlazaButtonOf(container)).toBeDefined()
  })
})

// CYJ-91: at 390 CSS px portrait width, the embedded Pinyin Pop modal must
// fit without horizontal overflow (Score/Hearts/Hint, target + speaker, all
// 4 tile columns, and modal chrome), and End Game moves below the play area.
describe('PinyinPop narrow-screen layout (CYJ-91)', () => {
  async function renderEmbedded(onExit?: () => void): Promise<HTMLElement> {
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <PinyinPop embedded onExit={onExit} />
        </MemoryRouter>,
      )
    })
    await flush()
    return container
  }

  const endGameButtonOf = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'End Game')!

  it('End Game sits below the play grid (not in .pp-chips) and still runs the CYJ-74 confirm-to-exit flow (AC #4, AC #5)', async () => {
    const spy = stubFetch(true)
    const onExit = vi.fn()
    const container = await renderEmbedded(onExit)

    const chips = container.querySelector('.pp-chips')!
    const grid = container.querySelector('.pp-grid')!
    const end = endGameButtonOf(container)
    const endWrap = container.querySelector('.pp-end')!

    expect(chips.contains(end)).toBe(false)
    expect(endWrap.contains(end)).toBe(true)
    expect(grid.compareDocumentPosition(endWrap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Pop one tile so the round is visibly in progress, then quit via the
    // moved control — two-step confirmation, onExit once, zero saves.
    await click(matchingTile(container))
    expect(scoreLabelOf(container)).toBe('Score 10')
    await click(end)
    expect(onExit).not.toHaveBeenCalled()
    const dialog = container.querySelector('[role="dialog"]')!
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'End game',
    )!
    await click(confirm)

    expect(onExit).toHaveBeenCalledTimes(1)
    expect(resultCallsOf(spy)).toHaveLength(0)
  })

  // CYJ-131: the completion view renders exactly two actions — Play Again
  // (a fresh set via a new next-set fetch, score and hearts reset) and
  // Return to Game Plaza — and no End Game control.
  it('over panel shows exactly two actions and no End Game (CYJ-131)', async () => {
    const spy = stubFetch(true)
    const container = await renderEmbedded(vi.fn())

    const wrong = nonMatchingTile(container)
    await click(wrong)
    await click(wrong)
    await click(wrong)

    const over = container.querySelector('.pp-over')!
    expect(over).not.toBeNull()
    // End Game is not rendered in the completion view.
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'End Game',
      ),
    ).toBe(false)
    // Exactly two actions with the AC labels.
    const actions = Array.from(
      over.querySelectorAll('.pp-over-actions button, .pp-over-actions a'),
    )
    expect(actions.map((a) => a.textContent?.trim())).toEqual([
      'Play again',
      'Return to Game Plaza',
    ])

    // Play Again starts a fresh run: a new next-set fetch (not a replay of
    // the just-finished set), with score and hearts reset.
    const nextSetCalls = () =>
      spy.mock.calls.filter(([u]) => String(u).includes('/char-quest/next-set')).length
    const before = nextSetCalls()
    await click(actions[0] as HTMLElement)
    await flush()
    expect(nextSetCalls()).toBe(before + 1)
    expect(scoreLabelOf(container)).toBe('Score 0')
    expect(heartsLabelOf(container)).toBe('Hearts 3')
  })

  it('End Game stays available in the error phase so the non-dismissable modal is never a trap (AC #4)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'down' }), { status: 500 }))
        }
        return Promise.reject(new Error('unexpected call'))
      }),
    )
    const container = await renderEmbedded(vi.fn())

    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    const end = endGameButtonOf(container)
    expect(end).toBeDefined()
    expect(end.disabled).toBe(false)
  })

  it('locks narrow-screen containment and grid geometry in PinyinPop.css (AC #1–#3)', () => {
    const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const popCss = stripComments(readFileSync(resolve(here, 'PinyinPop.css'), 'utf8'))
    const modalCss = stripComments(readFileSync(resolve(here, '../ui/Modal.css'), 'utf8'))
    const decl = (css: string, selector: string, prop: string) =>
      (css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '').match(
        new RegExp(`${prop}\\s*:\\s*([^;]+);`),
      )?.[1].trim()

    // Shared modal chrome still provides the vertical scroll + horizontal clip.
    expect(decl(modalCss, '\\.modal-panel', 'overflow-y')).toBe('auto')
    expect(decl(modalCss, '\\.modal-panel', 'overflow-x')).toBe('clip')

    expect(decl(popCss, '\\.pp', 'box-sizing')).toBe('border-box')
    expect(decl(popCss, '\\.pp', 'width')).toBe('100%')
    expect(decl(popCss, '\\.pp', 'min-width')).toBe('0')

    expect(decl(popCss, '\\.pp-chips', 'flex-wrap')).toBe('wrap')
    expect(decl(popCss, '\\.pp-grid', 'grid-template-columns')).toBe('repeat(4, minmax(0, 1fr))')
    expect(decl(popCss, '\\.pp-tile', 'min-width')).toBe('0')

    const scrim = '\\.modal-scrim:has\\(\\.pp\\)'
    expect(decl(popCss, scrim, 'justify-content')).toBe('center')
    expect(decl(popCss, scrim, 'padding')).toBe('var(--space-3)')
    expect(decl(popCss, scrim, 'z-index')).toBe('60')

    const panel = '\\.modal-panel:has\\(\\.pp\\)'
    expect(decl(popCss, panel, 'min-width')).toBe('0')
    expect(decl(popCss, panel, 'max-height')).toBe('calc(100dvh - 2 * var(--space-3))')
    expect(decl(popCss, `${panel} \\.modal-body`, 'min-width')).toBe('0')

    // Narrow-viewport padding budget (390px → 322px play width, ~74.5px tiles).
    const narrow = popCss.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(narrow).not.toBe('')
    expect(decl(narrow, panel, 'padding')).toBe('var(--space-3)')
    expect(decl(narrow, `${panel} \\.pp`, 'padding')).toBe('0')
    expect(decl(narrow, '\\.pp-chips \\.btn', 'padding')).toBe('0 var(--space-3)')
  })
})
