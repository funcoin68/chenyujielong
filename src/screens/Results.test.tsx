// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import Results from './Results'
import { RESULT_CHAINS, STANDINGS } from '../mock/data'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

async function renderResults(): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/room/demo/results']}>
        <Results />
      </MemoryRouter>,
    )
  })
  return container
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
})

describe('CYJ-79 mastery-first Results screen', () => {
  it('leads with private mastery feedback and a concrete next step before the winner podium', async () => {
    const container = await renderResults()
    const you = STANDINGS.find((s) => s.isYou)!

    const yourRound = container.querySelector('.results-your-round')!
    const podium = container.querySelector('.results-podium')!
    expect(yourRound).not.toBeNull()
    expect(podium).not.toBeNull()

    // The private mastery card precedes the public podium in reading order.
    expect(
      yourRound.compareDocumentPosition(podium) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    expect(yourRound.textContent).toContain(`${you.idioms} idioms`)
    expect(yourRound.textContent).toContain(`${you.score} points`)
    expect(yourRound.textContent).toContain('Next step:')
    const chain = RESULT_CHAINS[you.name]
    expect(yourRound.textContent).toContain(chain[chain.length - 1])
    expect(container.textContent).not.toMatch(/\bages?\s*\d+/i)
  })

  it('falls back to a neutral next step when the player chain is empty', async () => {
    const savedChain = RESULT_CHAINS.You
    RESULT_CHAINS.You = []
    try {
      const container = await renderResults()
      const yourRound = container.querySelector('.results-your-round')!
      expect(yourRound.querySelector('.results-next-step')?.textContent).toContain(
        'Next step: start a fresh chain in your next round.',
      )
    } finally {
      RESULT_CHAINS.You = savedChain
    }
  })

  it('keeps full standings and per-player chains available as secondary detail', async () => {
    const container = await renderResults()
    const standings = container.querySelector('.results-standings')!
    for (const row of STANDINGS) {
      expect(standings.textContent).toContain(row.name)
      expect(standings.textContent).toContain(String(row.score))
    }

    const yourRow = Array.from(standings.querySelectorAll('details')).find((d) =>
      d.querySelector('summary')?.textContent?.includes('You'),
    )!
    const chainTiles = yourRow.querySelectorAll('.results-row-chain .idiom-tile')
    expect(chainTiles.length).toBe(RESULT_CHAINS.You.length)
    // Play Again and Leave to Lobby navigation stay intact (AC #7).
    const actions = Array.from(container.querySelectorAll('button, a')).map((el) => el.textContent)
    expect(actions.some((t) => t?.includes('Play Again'))).toBe(true)
    expect(actions.some((t) => t?.includes('Leave to Lobby'))).toBe(true)
  })
})
