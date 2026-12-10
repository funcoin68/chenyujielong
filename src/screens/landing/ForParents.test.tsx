// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ForParents } from './ForParents'
import { fetchLearnerProgress } from '../../quest/questClient'
import { memoryStorage } from '../../auth/memoryStorage'

vi.mock('../../quest/questClient', () => ({
  PROGRESS_CHANGED_EVENT: 'cyj:progress-changed',
  fetchLearnerProgress: vi.fn(),
}))

const mockedFetch = vi.mocked(fetchLearnerProgress)

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

async function renderPanel(props: { signedIn?: boolean; userId?: string | null; levelEnabled?: boolean }) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(<ForParents {...props} />)
  })
  return { container, root }
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function getBar(container: HTMLElement): HTMLProgressElement | null {
  return container.querySelector('#progress progress')
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  mockedFetch.mockReset()
})

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount()
  document.body.innerHTML = ''
  window.innerWidth = 1024
  vi.unstubAllGlobals()
})

describe('ForParents live learner level (CYJ-84 AC #1–#4)', () => {
  it.each([
    { xp: 60, level: 'Level 0.6', value: 60, remaining: '40 XP to Level 1' },
    { xp: 99, level: 'Level 0.9', value: 99, remaining: '1 XP to Level 1' },
    { xp: 100, level: 'Level 1.0', value: 0, remaining: '100 XP to Level 2' },
    { xp: 101, level: 'Level 1.0', value: 1, remaining: '99 XP to Level 2' },
    { xp: 599, level: 'Level 5.9', value: 99, remaining: '1 XP to Level 6' },
  ])('renders $xp XP as $level with a min=0 max=100 bar at value=$value', async ({ xp, level, value, remaining }) => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: xp })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()

    const progress = container.querySelector('#progress')!
    expect(progress.textContent).toContain(level)
    expect(progress.textContent).toContain(remaining)
    const bar = getBar(container)!
    expect(bar).not.toBeNull()
    expect(bar.getAttribute('min')).toBe('0')
    expect(bar.getAttribute('max')).toBe('100')
    expect(bar.value).toBe(value)
    expect(bar.getAttribute('value')).toBe(String(value))
  })

  it('AC #1: 0 XP renders Level 0.0, an empty bar, and copy explaining completing games or quests earns XP', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 0 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()

    expect(container.textContent).toContain('Level 0.0')
    expect(container.textContent).toMatch(/completing games or quests|Complete games or quests to earn XP/i)
    expect(getBar(container)!.value).toBe(0)
  })

  it('AC #4: 600+ XP renders the capped Level 6.0, a 100% bar, and a max-level state — never 6.1 or 7.0', async () => {
    for (const xp of [600, 640]) {
      mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: xp })
      const { container, root } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
      await flush()
      expect(container.textContent).toContain('Level 6.0')
      expect(container.textContent).toContain('Max level reached!')
      expect(container.textContent).not.toMatch(/6\.1|7\.0/)
      expect(getBar(container)!.value).toBe(100)
      await act(async () => root.unmount())
    }
  })
})

describe('ForParents error, retry, and live refresh (CYJ-84 AC #6/#7)', () => {
  it('AC #7: a failed load shows a visible error + Retry instead of silently rendering Level 0.0', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'error', message: 'HTTP 500' })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()

    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Level 0.0')
    expect(getBar(container)).toBeNull()

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 60 })
    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Retry')!
    expect(retry).toBeDefined()
    await act(async () => {
      retry.click()
    })
    await flush()

    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('Level 0.6')
    expect(getBar(container)!.value).toBe(60)
  })

  it('AC #7: a failed refresh after a saved round also surfaces the error + Retry', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()

    mockedFetch.mockResolvedValueOnce({ kind: 'error', message: 'offline' })
    await act(async () => {
      window.dispatchEvent(new Event('cyj:progress-changed'))
    })
    await flush()
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Level 0.0')
  })

  it('AC #6: updates XP, level, and bar after a saved result (cyj:progress-changed), window focus, and visibilitychange', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()
    expect(container.textContent).toContain('Level 0.6')

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 100 })
    await act(async () => {
      window.dispatchEvent(new Event('cyj:progress-changed'))
    })
    await flush()
    expect(container.textContent).toContain('Level 1.0')
    expect(getBar(container)!.value).toBe(0)

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 101 })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await flush()
    expect(getBar(container)!.value).toBe(1)

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 600 })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush()
    expect(container.textContent).toContain('Level 6.0')
    expect(container.textContent).toContain('Max level reached!')
  })

  it('resets to a loading state (never leaking the previous learner XP) when userId changes', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 60 })
    const { container, root } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()
    expect(container.textContent).toContain('Level 0.6')

    let resolveSecond!: (v: { kind: 'ok'; totalXp: number }) => void
    mockedFetch.mockImplementationOnce(() => new Promise((res) => { resolveSecond = res }))
    await act(async () => {
      root.render(<ForParents signedIn userId="u2" levelEnabled />)
    })
    expect(container.textContent).not.toContain('Level 0.6')
    expect(container.querySelector('[role="status"]')).not.toBeNull()

    await act(async () => {
      resolveSecond({ kind: 'ok', totalXp: 600 })
    })
    await flush()
    expect(container.textContent).toContain('Level 6.0')
  })
})

describe('ForParents gating (CYJ-84 AC #8)', () => {
  it('signed-out visitors keep the sample report even with levelEnabled=true', async () => {
    const { container } = await renderPanel({ signedIn: false, userId: null, levelEnabled: true })
    await flush()
    expect(mockedFetch).not.toHaveBeenCalled()
    expect(getBar(container)).toBeNull()
    expect(container.textContent).not.toContain('Level 0.0')
    expect(container.textContent).toContain('This week · sample')
    expect(container.textContent).toContain('See a sample report')
  })

  it('unflagged signed-in visitors keep the sample report with no level UI', async () => {
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: false })
    await flush()
    expect(mockedFetch).not.toHaveBeenCalled()
    expect(getBar(container)).toBeNull()
    expect(container.textContent).toContain('This week · sample')
  })
})

describe('ForParents 320px layout guard (CYJ-84)', () => {
  it('resolves rendered level card and progress bar widths within a 320px viewport', async () => {
    const style = document.createElement('style')
    style.textContent = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
      'utf8',
    )
    document.head.appendChild(style)
    window.innerWidth = 320

    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1', levelEnabled: true })
    await flush()
    container.className = 'miaoyu'

    // jsdom has no layout engine, so resolve the rendered DOM through the
    // applied stylesheet's CSSOM cascade instead of regex-matching raw CSS.
    const panel = container.querySelector<HTMLElement>('.lz-panel')!
    const head = panel.querySelector<HTMLElement>('.lz-panel-head')!
    const body = panel.querySelector<HTMLElement>('.lz-level-body')!
    const bar = panel.querySelector<HTMLProgressElement>('.lz-level-bar')!
    const panelContentWidth = 320 - 2 * (16 + 2 + 24) // section pad + card border + panel pad

    expect(getComputedStyle(panel).minWidth).toBe('0px')
    expect(getComputedStyle(head).flexWrap).toBe('wrap')
    expect(getComputedStyle(body).minWidth).toBe('0px')

    const barStyle = getComputedStyle(bar)
    expect(barStyle.width).toBe('100%')
    expect(barStyle.maxWidth).toBe('100%')
    expect(barStyle.minWidth).toBe('0px')
    const barWidth = (Number.parseFloat(barStyle.width) / 100) * panelContentWidth
    expect(barWidth).toBeGreaterThan(0)
    expect(barWidth).toBeLessThanOrEqual(320)

    for (const el of [panel, head, body, bar, ...panel.querySelectorAll<HTMLElement>('.lz-level-badge, .lz-level-meta')]) {
      const { width, minWidth } = getComputedStyle(el)
      for (const resolved of [width, minWidth]) {
        if (resolved.endsWith('px')) {
          expect(Number.parseFloat(resolved)).toBeLessThanOrEqual(panelContentWidth)
        }
      }
    }
  })
})
