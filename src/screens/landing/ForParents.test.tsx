// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ForParents } from './ForParents'
import { fetchLearnerProgress, fetchWeeklyProgress, type WeeklyQuestDay } from '../../quest/questClient'
import { formatWeekRange, previousWeekDates } from '../../lib/progress/weeklyCard'
import { memoryStorage } from '../../auth/memoryStorage'

vi.mock('../../quest/questClient', () => ({
  PROGRESS_CHANGED_EVENT: 'cyj:progress-changed',
  fetchLearnerProgress: vi.fn(),
  fetchWeeklyProgress: vi.fn(),
}))

const mockedFetch = vi.mocked(fetchLearnerProgress)
const mockedWeeklyFetch = vi.mocked(fetchWeeklyProgress)

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

async function renderPanel(props: { signedIn?: boolean; userId?: string | null }) {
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
  // CYJ-122: existing suites predate the weekly card — default it to an
  // empty-but-valid week so their level-panel assertions stay isolated.
  mockedWeeklyFetch.mockReset()
  mockedWeeklyFetch.mockResolvedValue({
    kind: 'ok',
    days: [null, null, null, null, null, null, null],
    todayIndex: 3,
  })
})

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount()
  document.body.innerHTML = ''
  window.innerWidth = 1024
  vi.unstubAllGlobals()
})

describe('ForParents heritage positioning (CYJ-121)', () => {
  it('addresses the parent pain point: spoken Mandarin at home, struggling to read characters', async () => {
    const { container } = await renderPanel({ signedIn: false, userId: null })
    await flush()

    const section = container.querySelector('#progress')!
    expect(section.textContent).toContain('FOR PARENTS')
    expect(section.textContent).toContain('They speak it at home. Now they’ll read it.')
    expect(section.textContent).toMatch(/understands spoken Mandarin at home/i)
    expect(section.textContent).toMatch(/struggles? to read/i)
  })
})

describe('ForParents live learner level (CYJ-84 AC #1–#4)', () => {
  it.each([
    // CYJ-110: labels re-derive from the threshold curve (L2=100 … L10=3840).
    { xp: 60, level: 'Level 1.6', value: 60, remaining: '40 XP to Level 2' },
    { xp: 99, level: 'Level 1.9', value: 99, remaining: '1 XP to Level 2' },
    { xp: 100, level: 'Level 2.0', value: 0, remaining: '150 XP to Level 3' },
    { xp: 101, level: 'Level 2.0', value: 0, remaining: '149 XP to Level 3' },
    { xp: 599, level: 'Level 4.5', value: 59, remaining: '101 XP to Level 5' },
  ])('renders $xp XP as $level with a min=0 max=100 bar at value=$value', async ({ xp, level, value, remaining }) => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: xp })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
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

  it('AC #1: 0 XP renders Level 1.0, an empty bar, and copy explaining completing games or quests earns XP', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 0 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    // CYJ-110: the new table has no Level 0; 0 XP renders Level 1.0.
    expect(container.textContent).toContain('Level 1.0')
    expect(container.textContent).toMatch(/completing games or quests|Complete games or quests to earn XP/i)
    expect(getBar(container)!.value).toBe(0)
  })

  it('AC #4: 3840+ XP renders the capped Level 10.0, a 100% bar, and a max-level state — never 10.1 or 11.0', async () => {
    for (const xp of [3840, 4000]) {
      mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: xp })
      const { container, root } = await renderPanel({ signedIn: true, userId: 'u1' })
      await flush()
      // CYJ-110: the max level moved from 6.0 (600 XP) to 10.0 (3840 XP).
      expect(container.textContent).toContain('Level 10.0')
      expect(container.textContent).toContain('Max level reached!')
      expect(container.textContent).not.toMatch(/10\.1|11\.0/)
      expect(getBar(container)!.value).toBe(100)
      await act(async () => root.unmount())
    }
  })
})

describe('ForParents error, retry, and live refresh (CYJ-84 AC #6/#7)', () => {
  it('AC #7: a failed load shows a visible error + Retry instead of silently rendering Level 0.0', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'error', message: 'HTTP 500' })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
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
    expect(container.textContent).toContain('Level 1.6')
    expect(getBar(container)!.value).toBe(60)
  })

  it('AC #7: a failed refresh after a saved round also surfaces the error + Retry', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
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
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()
    expect(container.textContent).toContain('Level 1.6')

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 100 })
    await act(async () => {
      window.dispatchEvent(new Event('cyj:progress-changed'))
    })
    await flush()
    // CYJ-110: 100 XP crosses the L2=100 threshold → Level 2.0.
    expect(container.textContent).toContain('Level 2.0')
    expect(getBar(container)!.value).toBe(0)

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 101 })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await flush()
    // 101 XP is 0% of the 100→250 band (truncated), so the bar stays at 0.
    expect(getBar(container)!.value).toBe(0)

    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 3840 })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush()
    expect(container.textContent).toContain('Level 10.0')
    expect(container.textContent).toContain('Max level reached!')
  })

  it('resets to a loading state (never leaking the previous learner XP) when userId changes', async () => {
    mockedFetch.mockResolvedValueOnce({ kind: 'ok', totalXp: 60 })
    const { container, root } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()
    expect(container.textContent).toContain('Level 1.6')

    let resolveSecond!: (v: { kind: 'ok'; totalXp: number }) => void
    mockedFetch.mockImplementationOnce(() => new Promise((res) => { resolveSecond = res }))
    await act(async () => {
      root.render(<ForParents signedIn userId="u2" />)
    })
    expect(container.textContent).not.toContain('Level 1.6')
    expect(container.querySelector('[role="status"]')).not.toBeNull()

    await act(async () => {
      resolveSecond({ kind: 'ok', totalXp: 600 })
    })
    await flush()
    // CYJ-110: stored 600 XP re-derives as Level 4.6 (was the capped 6.0).
    expect(container.textContent).toContain('Level 4.6')
  })
})

describe('ForParents visibility (CYJ-84 AC #8, CYJ-85)', () => {
  it('signed-out visitors keep the sample report and render no level UI', async () => {
    const { container } = await renderPanel({ signedIn: false, userId: null })
    await flush()
    expect(mockedFetch).not.toHaveBeenCalled()
    expect(getBar(container)).toBeNull()
    expect(container.textContent).not.toContain('Level 0.0')
    expect(container.textContent).toContain('This week · sample')
    expect(container.textContent).toContain('See a sample report')
  })

  it('signed-in visitors render the live level panel with no toggle prop', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()
    expect(mockedFetch).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Your level')
    expect(container.textContent).toContain('Level 1.6')
    expect(container.textContent).not.toContain('This week · sample')
    expect(getBar(container)!.value).toBe(60)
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
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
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

describe('ForParents learner panel contrast & visibility (CYJ-86)', () => {
  const injectedStyles: HTMLStyleElement[] = []

  function loadThemeStyles() {
    for (const rel of ['../../index.css', 'Landing.css']) {
      const style = document.createElement('style')
      style.textContent = readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), rel),
        'utf8',
      )
      document.head.appendChild(style)
      injectedStyles.push(style)
    }
  }

  afterEach(() => {
    for (const style of injectedStyles.splice(0)) style.remove()
  })

  function luminance(rgb: string): number {
    const m = rgb.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
    expect(m, `expected rgb() color, got ${rgb}`).toBeTruthy()
    const [r, g, b] = [m![1], m![2], m![3]].map((n) => {
      const s = Number(n) / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  function contrast(fg: string, bg: string): number {
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
    return (hi + 0.05) / (lo + 0.05)
  }

  function effectiveBackground(el: HTMLElement): string {
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg
    }
    return 'rgb(255, 255, 255)'
  }

  function cssomFillColor(selector: string): string {
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSStyleRule && rule.selectorText === selector) {
          const raw = rule.style.background || rule.style.backgroundColor
          const token = raw.match(/^hsl\(var\((--[a-z0-9-]+)\)\)$/)?.[1]
          if (!token) return raw
          let hsl = ''
          for (const s of Array.from(document.styleSheets)) {
            const rootRule = Array.from(s.cssRules).find(
              (r): r is CSSStyleRule => r instanceof CSSStyleRule && r.selectorText === ':root',
            )
            if (rootRule?.style.getPropertyValue(token)) {
              hsl = rootRule.style.getPropertyValue(token).trim()
              break
            }
          }
          const [h, s, l] = hsl.split(/\s+/)
          const sat = Number.parseFloat(s) / 100
          const light = Number.parseFloat(l) / 100
          const k = (n: number) => (n + Number.parseFloat(h) / 30) % 12
          const a = sat * Math.min(light, 1 - light)
          const ch = (n: number) =>
            Math.round(255 * (light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))))
          return `rgb(${ch(0)}, ${ch(8)}, ${ch(4)})`
        }
      }
    }
    throw new Error(`expected CSSOM rule ${selector}`)
  }

  it('reveals the late-mounted signed-in panel (is-in, opacity 1) so valid XP is never a blank card', async () => {
    loadThemeStyles()
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()
    container.className = 'miaoyu'

    const panel = container.querySelector<HTMLElement>('.lz-panel')!
    expect(panel.textContent).toContain('Level 1.6')
    expect(panel.classList.contains('is-in')).toBe(true)
    expect(getComputedStyle(panel).opacity).toBe('1')
  })

  it.each([
    // CYJ-110: labels/bar re-derive from the threshold curve (L2=100 … L10=3840).
    { xp: 0, level: 'Level 1.0', barValue: 0 },
    { xp: 60, level: 'Level 1.6', barValue: 60 },
    { xp: 3840, level: 'Level 10.0', barValue: 100 },
  ])('resolves WCAG AA text pairs and a distinct >= 3:1 bar fill vs track at $xp XP', async ({ xp, level, barValue }) => {
    loadThemeStyles()
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: xp })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()
    container.className = 'miaoyu'

    const panel = container.querySelector<HTMLElement>('.lz-panel')!
    const badge = panel.querySelector<HTMLElement>('.lz-level-badge')!
    const body = panel.querySelector<HTMLElement>('.lz-level-body')!
    const meta = panel.querySelector<HTMLElement>('.lz-level-meta')!
    const helper = panel.querySelector<HTMLElement>('.lz-level-helper')!
    const bar = panel.querySelector<HTMLProgressElement>('.lz-level-bar')!
    expect(badge.textContent).toBe(level)
    expect(bar.value).toBe(barValue)

    for (const el of [badge, body, meta, helper]) {
      const style = getComputedStyle(el)
      const ratio = contrast(style.color, effectiveBackground(el))
      expect(ratio, `${el.className} (${style.color} on ${effectiveBackground(el)}) is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }

    const track = getComputedStyle(bar).backgroundColor
    const trackRule = cssomFillColor('.miaoyu .lz-level-bar::-webkit-progress-bar')
    const fill = cssomFillColor('.miaoyu .lz-level-bar::-webkit-progress-value')
    // jsdom's CSS parser drops ::-moz-progress-bar; tokens.test.ts locks it in CSS source.
    expect(trackRule).toBe(track)
    expect(fill).not.toBe(track)
    expect(contrast(fill, track)).toBeGreaterThanOrEqual(3)
  })
})

// ---- CYJ-122: the "This week" card — real per-quest data, Idiom row dropped ----

describe('ForParents weekly card — guest mock (CYJ-122 AC #5)', () => {
  it('renders the sample card only, never fetches weekly data, and shows no Idiom row', async () => {
    const { container } = await renderPanel({ signedIn: false, userId: null })
    await flush()

    expect(mockedWeeklyFetch).not.toHaveBeenCalled()
    const card = Array.from(container.querySelectorAll('.lz-panel')).find((p) =>
      p.textContent?.includes('This week · sample'),
    )!
    expect(card, 'guest card renders').toBeTruthy()
    expect(card.textContent).toContain('3-day streak')
    // Exactly the three quest rows with the AC #5 sample rates.
    const rows = card.querySelectorAll('.lz-skills > div')
    expect(rows).toHaveLength(3)
    expect(card.textContent).toContain('CharQuest')
    expect(card.textContent).toContain('30%')
    expect(card.textContent).toContain('PinyinPop')
    expect(card.textContent).toContain('70%')
    expect(card.textContent).toContain('DictationPro')
    expect(card.textContent).toContain('85%')
    expect(card.textContent).not.toMatch(/Idiom/i)
    expect(card.textContent).not.toMatch(/Sunday/i)
    // CYJ-126 AC #5: the sample card carries no last-week navigation control.
    expect(
      Array.from(card.querySelectorAll('button')).some((b) => b.textContent?.includes('Last week')),
    ).toBe(false)
  })
})

describe('ForParents weekly card — signed-in real data (CYJ-122 AC #1–#4, CYJ-123)', () => {
  // Wednesday (todayIndex 3): CharQuest Tue 3/4 + Wed 1/1 → 4/5 = 80%;
  // Pinyin Quest Tue 1/2 + Wed 1/1 → 2/3 ≈ 65%; Word Factory Wed 1/4 → 25%;
  // DictationPro Wed 3/4 → 75%; PinyinPop none → 0% (CYJ-124). Tue+Wed active → 2-day streak.
  const ACTIVE_WEEK: WeeklyQuestDay[] = [
    null,
    {
      char_quest: { rounds: 1, correct: 3, answers: 4 },
      pinyin_quest: { rounds: 1, correct: 1, answers: 2 },
    },
    {
      char_quest: { rounds: 1, correct: 1, answers: 1 },
      pinyin_quest: { rounds: 1, correct: 1, answers: 1 },
      word_factory: { rounds: 1, correct: 1, answers: 4 },
      dictation_pro: { rounds: 1, correct: 3, answers: 4 },
    },
    null,
    null,
    null,
    null,
  ]

  function findWeeklyCard(container: HTMLElement): HTMLElement {
    return Array.from(container.querySelectorAll('.lz-panel')).find(
      (p) => p.textContent?.includes('This week') && !p.textContent?.includes('Your level'),
    ) as HTMLElement
  }

  /** label → rate%, one entry per rendered row — the shape that pins per-game math. */
  function rowRates(card: HTMLElement): Record<string, string> {
    const rates: Record<string, string> = {}
    for (const row of card.querySelectorAll('.lz-skill-row')) {
      const spans = row.querySelectorAll('span')
      rates[spans[0].textContent ?? ''] = spans[1].textContent ?? ''
    }
    return rates
  }

  it('AC #1/#2: renders one row per quest type played this week (no Idiom row), each rate rounded to 5% from that game alone', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card, 'weekly card renders').toBeTruthy()
    expect(card.textContent).not.toMatch(/Idiom/i)
    const rows = card.querySelectorAll('.lz-skills > div')
    // CYJ-124: every supported game always has a row; PinyinPop has no
    // answers this week → 0%, same styling as a played row (6 rows).
    expect(rows).toHaveLength(6)
    // Each rate comes from summing that game's tallies across the week — a
    // blended pool would collapse these into one number (CYJ-123 AC #4/#5).
    expect(rowRates(card)).toEqual({
      CharQuest: '80%',
      'Pinyin Quest': '65%',
      PinyinPop: '0%',
      'Word Factory': '25%',
      DictationPro: '75%',
      'Reading Nook': '0%',
    })
    expect(container.querySelector('#progress')!.textContent).not.toMatch(/Idiom/i)
  })

  it('CYJ-123 AC #1/#2 + CYJ-124: a week with only Pinyin Quest and Word Factory activity still shows all five rows, played games at their own rates', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({
      kind: 'ok',
      days: [
        null,
        { pinyin_quest: { rounds: 1, correct: 1, answers: 2 } },
        { word_factory: { rounds: 1, correct: 1, answers: 4 } },
        null,
        null,
        null,
        null,
      ],
      todayIndex: 3,
    })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card.querySelectorAll('.lz-skills > div')).toHaveLength(6)
    expect(rowRates(card)).toEqual({
      CharQuest: '0%',
      'Pinyin Quest': '50%',
      PinyinPop: '0%',
      'Word Factory': '25%',
      DictationPro: '0%',
      'Reading Nook': '0%',
    })
  })

  it('AC #3: checked squares on exactly the active days, each with a rate tooltip; inactive days stay un-filled', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    const checks = Array.from(card.querySelectorAll('.lz-week-check'))
    expect(checks).toHaveLength(7)
    const on = checks.filter((c) => c.classList.contains('lz-week-check--on'))
    expect(on).toHaveLength(2)
    expect(on.map((c) => c.textContent)).toEqual(['✓', '✓'])
    // Tuesday (3+1)/(4+2) = 4/6 → 67%; Wednesday (1+1+1+3)/(1+1+4+4) = 6/10 → 60%.
    expect(checks[1].getAttribute('title')).toContain('67%')
    expect(checks[2].getAttribute('title')).toContain('60%')
    expect(checks[0].getAttribute('title')).toBeNull()
    expect(checks[0].textContent).toBe('')
  })

  it('AC #4: streak counts consecutive days ending today — Tue+Wed active gives a 2-day streak', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    expect(findWeeklyCard(container).textContent).toContain('2-day streak')
  })

  it('AC #4: a user with no activity this week shows a 0-day streak and all unchecked days', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({
      kind: 'ok',
      days: [null, null, null, null, null, null, null],
      todayIndex: 3,
    })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card.textContent).toContain('0-day streak')
    expect(card.querySelectorAll('.lz-week-check--on')).toHaveLength(0)
    // CYJ-124: even an all-empty week renders all six rows at 0%.
    expect(card.querySelectorAll('.lz-skills > div')).toHaveLength(6)
    expect(rowRates(card)).toEqual({
      CharQuest: '0%',
      'Pinyin Quest': '0%',
      PinyinPop: '0%',
      'Word Factory': '0%',
      DictationPro: '0%',
      'Reading Nook': '0%',
    })
  })

  it('AC #4 (strict): earlier active days do not count when today has no activity', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({
      kind: 'ok',
      days: [
        { char_quest: { rounds: 1, correct: 1, answers: 1 } },
        { char_quest: { rounds: 1, correct: 1, answers: 1 } },
        null,
        null,
        null,
        null,
        null,
      ],
      todayIndex: 3,
    })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    expect(findWeeklyCard(container).textContent).toContain('0-day streak')
  })

  it('week boundary (UTC): the RPC window excludes a prior-week completion, so this week\'s rate is unaffected', async () => {
    // The learner ALSO went 10/10 on CharQuest last Sunday. The Mon–Sun UTC
    // RPC response below carries only Tuesday 3/4 — the card must read 75%,
    // never blend toward 100%.
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({
      kind: 'ok',
      days: [
        null,
        { char_quest: { rounds: 1, correct: 3, answers: 4 } },
        null,
        null,
        null,
        null,
        null,
      ],
      todayIndex: 3,
    })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card.textContent).toContain('75%')
    expect(card.textContent).not.toContain('100%')
  })

  it('shows a loading state while the week loads, then renders the real card once resolved', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    let resolveWeek!: (v: { kind: 'ok'; days: typeof ACTIVE_WEEK; todayIndex: number }) => void
    mockedWeeklyFetch.mockImplementationOnce(
      () => new Promise((res) => { resolveWeek = res }),
    )
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })

    const card = findWeeklyCard(container)
    expect(card.querySelector('[role="status"]')).not.toBeNull()
    expect(card.textContent).not.toContain('0-day streak')

    await act(async () => {
      resolveWeek({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    })
    await flush()

    expect(card.querySelector('[role="status"]')).toBeNull()
    expect(card.textContent).toContain('2-day streak')
    expect(card.textContent).toContain('80%')
  })

  it('a failed weekly load shows role="alert" + Retry, and Retry recovers to the real card', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValueOnce({ kind: 'error', message: 'HTTP 500' })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card.querySelector('[role="alert"]')).not.toBeNull()
    expect(card.textContent).not.toContain('0-day streak')

    mockedWeeklyFetch.mockResolvedValueOnce({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    const retry = Array.from(card.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Retry',
    )!
    expect(retry).toBeDefined()
    await act(async () => {
      retry.click()
    })
    await flush()

    expect(card.querySelector('[role="alert"]')).toBeNull()
    expect(card.textContent).toContain('2-day streak')
    expect(card.textContent).toContain('80%')
  })

  it('AC #7 + caption: no Sunday-batch copy anywhere; the card notes it updates after each play', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch.mockResolvedValue({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const section = container.querySelector('#progress')!
    expect(section.textContent).not.toMatch(/Sunday/i)
    expect(section.textContent).not.toMatch(/Generated every/i)
    expect(section.textContent).toContain('Updates after each play')
    expect(section.textContent).toContain('Updates after every round you play')
  })
})

// ---- CYJ-126: the "Last week" report reachable from the signed-in card ----

describe('ForParents last-week report (CYJ-126)', () => {
  // Current week (Wed todayIndex 3): CharQuest 4/5 = 80%, streak Tue+Wed = 2.
  const ACTIVE_WEEK: WeeklyQuestDay[] = [
    null,
    { char_quest: { rounds: 1, correct: 3, answers: 4 } },
    { char_quest: { rounds: 1, correct: 1, answers: 1 } },
    null,
    null,
    null,
    null,
  ]
  // Last week: CharQuest Tue 3/4 = 75%, PinyinPop Sun 1/2 = 50%; the other
  // four games have no completed rounds → 0%, never omitted (AC #3).
  const LAST_WEEK: WeeklyQuestDay[] = [
    null,
    { char_quest: { rounds: 1, correct: 3, answers: 4 } },
    null,
    null,
    null,
    null,
    { pinyin_pop: { rounds: 1, correct: 1, answers: 2 } },
  ]

  function findWeeklyCard(container: HTMLElement): HTMLElement {
    return container.querySelector('.lz-weekly') as HTMLElement
  }

  function rowRates(card: HTMLElement): Record<string, string> {
    const rates: Record<string, string> = {}
    for (const row of card.querySelectorAll('.lz-skill-row')) {
      const spans = row.querySelectorAll('span')
      rates[spans[0].textContent ?? ''] = spans[1].textContent ?? ''
    }
    return rates
  }

  function findButton(card: HTMLElement, label: string): HTMLButtonElement {
    return Array.from(card.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    ) as HTMLButtonElement
  }

  it('AC #1/#2: the ready card shows a "Last week" control; clicking it fetches weeksBack=1 and swaps to the previous Mon–Sun report', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch
      .mockResolvedValueOnce({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
      .mockResolvedValueOnce({ kind: 'ok', days: LAST_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    const control = findButton(card, 'Last week')
    expect(control, '"Last week" control renders on the live card').toBeTruthy()
    // The control is a ghost push-btn in the panel head, beside the streak chip.
    expect(control.classList.contains('push-btn--ghost')).toBe(true)

    await act(async () => {
      control.click()
    })
    await flush()

    expect(mockedWeeklyFetch).toHaveBeenCalledWith(1)
    // AC #2: the report covers the immediately previous Mon–Sun window — the
    // label must match that window, never the current week.
    const expectedRange = (() => {
      const { start, end } = previousWeekDates(new Date())
      return formatWeekRange(start, end)
    })()
    expect(card.textContent).toContain('Last week')
    expect(card.textContent).toContain(expectedRange)
    // AC #3: all six games listed; unplayed → 0%, never omitted.
    expect(card.querySelectorAll('.lz-skills > div')).toHaveLength(6)
    expect(rowRates(card)).toEqual({
      CharQuest: '75%',
      'Pinyin Quest': '0%',
      PinyinPop: '50%',
      'Word Factory': '0%',
      DictationPro: '0%',
      'Reading Nook': '0%',
    })
    // The last-week report has no streak chip or day squares of the current view.
    expect(card.textContent).not.toContain('streak')
  })

  it('AC #1: the persistent-error card still shows the "Last week" control, and its independent fetch can succeed', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch
      .mockResolvedValueOnce({ kind: 'error', message: 'HTTP 500' })
      .mockResolvedValueOnce({ kind: 'ok', days: LAST_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    expect(card.querySelector('[role="alert"]')).not.toBeNull()
    const control = findButton(card, 'Last week')
    expect(control, '"Last week" control renders even when this week failed').toBeTruthy()

    await act(async () => {
      control.click()
    })
    await flush()

    expect(mockedWeeklyFetch).toHaveBeenCalledWith(1)
    expect(card.querySelector('[role="alert"]')).toBeNull()
    expect(card.textContent).toContain('75%')
  })

  it('AC #4: the "← This week" control returns to the current-week card view', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch
      .mockResolvedValueOnce({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
      .mockResolvedValueOnce({ kind: 'ok', days: LAST_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    await act(async () => {
      findButton(card, 'Last week').click()
    })
    await flush()
    expect(card.textContent).toContain('75%')

    await act(async () => {
      findButton(card, '← This week').click()
    })
    await flush()

    // The original current-week DOM is restored: streak chip + current rates.
    expect(card.textContent).toContain('2-day streak')
    expect(rowRates(card)).toEqual({
      CharQuest: '80%',
      'Pinyin Quest': '0%',
      PinyinPop: '0%',
      'Word Factory': '0%',
      DictationPro: '0%',
      'Reading Nook': '0%',
    })
    expect(Array.from(card.querySelectorAll('.lz-week-check'))).toHaveLength(7)
  })

  it('a failed last-week load shows role="alert" + Retry, and Retry recovers the report', async () => {
    mockedFetch.mockResolvedValue({ kind: 'ok', totalXp: 60 })
    mockedWeeklyFetch
      .mockResolvedValueOnce({ kind: 'ok', days: ACTIVE_WEEK, todayIndex: 3 })
      .mockResolvedValueOnce({ kind: 'error', message: 'HTTP 500' })
      .mockResolvedValueOnce({ kind: 'ok', days: LAST_WEEK, todayIndex: 3 })
    const { container } = await renderPanel({ signedIn: true, userId: 'u1' })
    await flush()

    const card = findWeeklyCard(container)
    await act(async () => {
      findButton(card, 'Last week').click()
    })
    await flush()

    expect(card.querySelector('[role="alert"]')).not.toBeNull()
    expect(card.textContent).not.toContain('75%')

    await act(async () => {
      findButton(card, 'Retry').click()
    })
    await flush()

    expect(card.querySelector('[role="alert"]')).toBeNull()
    expect(card.textContent).toContain('75%')
  })

  it('AC #5: signed-out visitors get no weekly card and no "Last week" control anywhere', async () => {
    const { container } = await renderPanel({ signedIn: false, userId: null })
    await flush()

    expect(mockedWeeklyFetch).not.toHaveBeenCalled()
    expect(container.querySelector('.lz-weekly')).toBeNull()
    expect(
      Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Last week')),
    ).toBe(false)
  })
})
