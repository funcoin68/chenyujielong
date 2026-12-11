/// <reference types="node" />
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(resolve(here, 'index.css'), 'utf8')
const mainTsx = readFileSync(resolve(here, 'main.tsx'), 'utf8')
const landingCss = readFileSync(resolve(here, 'screens/landing/Landing.css'), 'utf8')
const profileCss = readFileSync(resolve(here, 'screens/Profile.css'), 'utf8')
const modalCss = readFileSync(resolve(here, 'ui/Modal.css'), 'utf8')

/** Extracts a rule body by literal selector from any stylesheet source. */
function cssRule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const block = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1]
  expect(block, `expected CSS rule ${selector}`).toBeTruthy()
  return block!
}

function hexToRgb(hex: string): [number, number, number] {
  const m = hex.replace('#', '')
  return [
    parseInt(m.slice(0, 2), 16),
    parseInt(m.slice(2, 4), 16),
    parseInt(m.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/** Hex fallback value of a CSS custom property in the :root block. */
function tokenHex(name: string): string {
  const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
  const hex = rootBlock.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1]
  expect(hex, `expected ${name} to be defined in :root with a hex fallback`).toBeTruthy()
  return hex!
}

/** CSS Color 4 HSL -> #rrggbb so --lz-* HSL tokens can go through WCAG luminance. */
function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100
  const light = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = sat * Math.min(light, 1 - light)
  const channel = (n: number) =>
    light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  const toHex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0')
  return `#${[channel(0), channel(8), channel(4)].map(toHex).join('')}`
}

/** Resolves a space-separated `H S% L%` custom property from :root (or .miaoyu) to #rrggbb. */
function lzTokenHex(name: string): string {
  const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
  const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
  const raw =
    rootBlock.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim() ??
    miaoyuBlock.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
  expect(raw, `expected ${name} to be defined in :root or .miaoyu`).toBeTruthy()
  const m = raw!.match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/)
  expect(m, `expected ${name} to be space-separated HSL, got ${raw}`).toBeTruthy()
  return hslToHex(Number(m![1]), Number(m![2]), Number(m![3]))
}

function landingRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const block = landingCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1]
  expect(block, `expected Landing.css rule ${selector}`).toBeTruthy()
  return block!
}

/** Resolves `#rgb`/`#rrggbb` or `hsl(var(--token))` from a Landing.css declaration block. */
function resolvedColor(decls: string, prop: 'color' | 'background'): string {
  const raw = decls.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  expect(raw, `expected explicit ${prop} declaration`).toBeTruthy()
  const shortHex = raw!.match(/^#([0-9a-fA-F]{3})$/)?.[1]
  if (shortHex) return `#${[...shortHex].map((c) => c + c).join('')}`
  const hex = raw!.match(/^#[0-9a-fA-F]{6}$/)?.[0]
  if (hex) return hex
  const token = raw!.match(/^hsl\(var\((--[a-z0-9-]+)\)\)$/)?.[1]
  expect(token, `expected ${prop} to be hex or hsl(var(--token)), got ${raw}`).toBeTruthy()
  return lzTokenHex(token!)
}

const SPEC_TOKENS = [
  '--bg-canvas',
  '--bg-surface',
  '--ink-primary',
  '--ink-secondary',
  '--brand-red',
  '--brand-red-pressed',
  '--sun-yellow',
  '--jade-green',
  '--sky-blue',
  '--error-coral',
  '--chain-link',
]

describe('design tokens (spec §2.2–2.4)', () => {
  it('main.tsx imports the stylesheet', () => {
    expect(mainTsx).toMatch(/import\s+['"]\.\/index\.css['"]/)
  })

  it('defines every spec §2.2 color token as a custom property with a hex fallback', () => {
    for (const token of SPEC_TOKENS) tokenHex(token)
  })

  it('pairs each color token with an OKLCH value per spec §2.2', () => {
    const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const token of SPEC_TOKENS) {
      expect(rootBlock).toMatch(new RegExp(`${token}\\s*:\\s*oklch\\(`))
    }
  })

  it('keeps primary body text at WCAG AA (>= 4.5:1) against the canvas', () => {
    const ratio = contrastRatio(tokenHex('--ink-primary'), tokenHex('--bg-canvas'))
    expect(ratio, `ink-primary vs bg-canvas is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps secondary text at WCAG AA (>= 4.5:1) against the canvas', () => {
    const ratio = contrastRatio(tokenHex('--ink-secondary'), tokenHex('--bg-canvas'))
    expect(ratio, `ink-secondary vs bg-canvas is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
  })

  // CYJ-69: Pinyin Pop's matched tile is --jade-green with ink-primary text.
  // Locked so the green state can never ship an unreadable pairing.
  it('keeps the Pinyin Pop matched tile (jade-green, ink-primary text) at WCAG AA (>= 4.5:1) (CYJ-69)', () => {
    const ratio = contrastRatio(tokenHex('--ink-primary'), tokenHex('--jade-green'))
    expect(ratio, `ink-primary vs jade-green is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
  })

  // CYJ-86: resolve the actual Landing.css learner-panel declarations against
  // the --lz-* tokens rather than asserting hard-coded color pairs.
  it('keeps Your Progress learner text pairings at WCAG AA (>= 4.5:1) (CYJ-86)', () => {
    const body = landingRule('.miaoyu .lz-level-body')
    const meta = landingRule('.miaoyu .lz-level-meta')
    const helper = landingRule('.miaoyu .lz-level-helper')
    const helperMax = landingRule('.miaoyu .lz-level-helper--max')
    const cardBg = resolvedColor(landingRule('.miaoyu .game-card'), 'background')
    const bodyBg = resolvedColor(body, 'background')
    const metaBg = meta.match(/(?:^|[;\s])background\s*:/) ? resolvedColor(meta, 'background') : bodyBg

    expect(bodyBg, 'learner body background matches the card surface').toBe(cardBg)
    expect(metaBg, 'learner meta background matches the card surface').toBe(cardBg)

    const pairs: Array<[string, string, string]> = [
      ['level badge', resolvedColor(landingRule('.miaoyu .lz-level-badge'), 'color'), resolvedColor(landingRule('.miaoyu .lz-level-badge'), 'background')],
      ['max level badge', resolvedColor(landingRule('.miaoyu .lz-level-badge--max'), 'color'), resolvedColor(landingRule('.miaoyu .lz-level-badge--max'), 'background')],
      ['level body', resolvedColor(body, 'color'), bodyBg],
      ['XP meta', resolvedColor(meta, 'color'), metaBg],
      ['XP helper', resolvedColor(helper, 'color'), bodyBg],
      ['max XP helper', resolvedColor(helperMax, 'color'), bodyBg],
    ]
    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg)
      expect(ratio, `${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps Your Progress bar fill >= 3:1 against the track (CYJ-86)', () => {
    const bar = landingRule('.miaoyu .lz-level-bar')
    const barBorder = bar.match(/(?:^|[;\s])border\s*:\s*2px\s+solid\s+([^;]+);/)?.[1].trim()
    expect(barBorder, 'bar keeps its 2px border').toBeTruthy()
    const borderHex = resolvedColor(`color: ${barBorder};`, 'color')
    const barBg = resolvedColor(bar, 'background')
    const webkitTrack = resolvedColor(landingRule('.miaoyu .lz-level-bar::-webkit-progress-bar'), 'background')
    const webkitFill = resolvedColor(landingRule('.miaoyu .lz-level-bar::-webkit-progress-value'), 'background')
    const mozFill = resolvedColor(landingRule('.miaoyu .lz-level-bar::-moz-progress-bar'), 'background')

    expect(barBg, 'bar base background matches the webkit track').toBe(webkitTrack)
    for (const [label, fill] of [['webkit', webkitFill], ['moz', mozFill]] as const) {
      const ratio = contrastRatio(fill, webkitTrack)
      expect(ratio, `${label} fill (${fill}) vs track (${webkitTrack}) is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
    }
    // At 0.0 XP the empty track sits on the white card: the ink border is what
    // keeps the track's bounds visible.
    const cardBg = resolvedColor(landingRule('.miaoyu .game-card'), 'background')
    const borderVsTrack = contrastRatio(borderHex, webkitTrack)
    const borderVsCard = contrastRatio(borderHex, cardBg)
    expect(borderVsTrack, `track border vs track is ${borderVsTrack.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
    expect(borderVsCard, `track border vs card is ${borderVsCard.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
  })

  // The spec (§2.2) requires all six player identity colors at >= 3:1 vs bg-canvas.
  // Its sample hexes for P2/P3/P4/P6 fail that requirement, so the shipped tokens
  // are darkened variants of the same hues (documented deviation in the CYJ-6 PR).
  it('keeps all six player identity colors at >= 3:1 against the canvas (spec §2.2 claim)', () => {
    for (let i = 1; i <= 6; i++) {
      const hex = tokenHex(`--player-${i}`)
      const ratio = contrastRatio(hex, tokenHex('--bg-canvas'))
      expect(ratio, `player-${i} ${hex} vs canvas is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3)
    }
  })

  it('ships the spec §2.3 CJK fallback stack', () => {
    expect(css).toContain("'ZCOOL KuaiLe'")
    for (const face of ['PingFang SC', 'Microsoft YaHei', 'Noto Sans SC']) {
      expect(css).toContain(`'${face}'`)
    }
  })

  // CYJ-76: every in-game Chinese character renders in 宋体 (Song) where the
  // host has a system Song face — 'Songti SC'/STSong (macOS), SimSun/NSimSun
  // (Windows), 'Noto Serif CJK SC'/'Noto Serif SC' (Linux/ChromeOS system
  // serif CJK). The pre-existing sans CJK tail keeps glyphs visible on hosts
  // with no Song face. Supersedes CYJ-72/75 (KaiTi/STKaiti + Ma Shan Zheng
  // 楷书 stack).
  it('leads --font-idiom with the system Song stack and keeps a CJK fallback (CYJ-76)', () => {
    const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    const raw = rootBlock.match(/--font-idiom\s*:\s*([^;]+);/)?.[1]
    expect(raw, '--font-idiom must be defined in :root').toBeTruthy()
    const stack = raw!.trim()
    for (const face of ["'Songti SC'", 'STSong', 'SimSun']) {
      expect(stack, `--font-idiom must contain ${face}`).toContain(face)
    }
    // Every Song/serif face must precede the sans CJK tail — otherwise a host
    // with a Song face still renders sans. First installed match wins per glyph.
    const pingFang = stack.indexOf("'PingFang SC'")
    for (const face of [
      "'Songti SC'",
      'STSong',
      'SimSun',
      'NSimSun',
      "'Noto Serif CJK SC'",
      "'Noto Serif SC'",
    ]) {
      expect(stack, `--font-idiom must contain ${face}`).toContain(face)
      expect(stack.indexOf(face), `${face} must precede 'PingFang SC'`).toBeLessThan(pingFang)
    }
    expect(stack).toContain("'Noto Sans SC'")
    expect(stack).toContain('sans-serif')
    // 楷书 faces are gone entirely — KaiTi, STKaiti, and the Ma Shan Zheng
    // webfont must not re-enter the stack.
    for (const kai of ['KaiTi', 'STKaiti', "'Ma Shan Zheng'"]) {
      expect(stack, `--font-idiom must not contain ${kai}`).not.toContain(kai)
    }
  })

  it('keeps KaiTi/STKaiti and the Song faces out of the romanized-text stacks (CYJ-72 AC #3, extended CYJ-76)', () => {
    const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const token of ['--font-numerals', '--font-body', '--font-heading', '--font-display']) {
      const raw = rootBlock.match(new RegExp(`${token}\\s*:\\s*([^;]+);`))?.[1]
      expect(raw, `${token} must be defined in :root`).toBeTruthy()
      const stack = raw!.trim()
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
        expect(stack, `${token} must not contain ${face}`).not.toContain(face)
      }
    }
  })

  it('honors prefers-reduced-motion (spec §2.5)', () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  })

  it('keeps the stylesheet free of network assets', () => {
    expect(css).not.toMatch(/url\(/)
  })
})

// CYJ-54: the Profile screen reuses the Landing page's design tokens — same
// background, primary button color, and display font — and bans the old
// CYJ-6 color overrides that used to diverge from Landing. CSS-source
// comparison (jsdom applies no stylesheets), in the Lobby.theme.test.ts idiom.
describe('Profile theme matches Landing (CYJ-54)', () => {
  it('background, ink, and font parity: .profile paints like .miaoyu', () => {
    const profileBlock = profileCss.match(/\.profile\s*\{([^}]*)\}/)?.[1] ?? ''
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(profileBlock).toContain('background: hsl(var(--lz-bg))')
    expect(miaoyuBlock).toContain('background: hsl(var(--lz-bg))')
    expect(profileBlock).toContain('color: hsl(var(--lz-ink))')
    expect(profileBlock).toContain('font-family: var(--font-display)')
  })

  it('primary button parity: .profile .push-btn matches Landing .push-btn pink', () => {
    const profileBtn = profileCss.match(/\.profile \.push-btn\s*\{([^}]*)\}/)?.[1] ?? ''
    const pushBtn = landingCss.match(/\.miaoyu \.push-btn\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(profileBtn).toContain('background: hsl(var(--lz-pink))')
    expect(pushBtn).toContain('background: hsl(var(--lz-pink))')
  })

  it('bans the divergent CYJ-6 color overrides from Profile.css', () => {
    for (const banned of ['--ink-secondary', '--error-coral', '--brand-red']) {
      expect(profileCss).not.toContain(banned)
    }
  })
})

// CYJ-73: full visual-language parity — Profile's root background is asserted
// EQUAL to .miaoyu's (not just both-present), and Profile's headings, section
// titles, body copy, and cards consume the same Landing recipes (values
// copied verbatim into Profile.css per the CYJ-54 convention). CSS-source
// comparison, same idiom as the CYJ-54 block above.
describe('Profile theme matches Landing (CYJ-73)', () => {
  const BALOO_STACK =
    "'Baloo 2', 'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

  /** Trimmed value of `prop: <value>;` inside a CSS block, or undefined. */
  function decl(block: string, prop: string): string | undefined {
    return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  }

  it('root background parity: .profile paints exactly what .miaoyu paints', () => {
    const profileBlock = profileCss.match(/\.profile\s*\{([^}]*)\}/)?.[1] ?? ''
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    const profileBg = decl(profileBlock, 'background')
    const miaoyuBg = decl(miaoyuBlock, 'background')
    expect(profileBg, '.profile background').toBeTruthy()
    expect(profileBg, '.profile background must equal .miaoyu background').toBe(miaoyuBg)
  })

  it('body-copy parity: .profile matches .miaoyu font-size and line-height', () => {
    const profileBlock = profileCss.match(/\.profile\s*\{([^}]*)\}/)?.[1] ?? ''
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(decl(profileBlock, 'font-size'), '.profile font-size').toBe(
      decl(miaoyuBlock, 'font-size'),
    )
    expect(decl(profileBlock, 'line-height'), '.profile line-height').toBe(
      decl(miaoyuBlock, 'line-height'),
    )
  })

  it('heading font-stack parity: Profile headings use --font-display (the Baloo stack), not --font-heading', () => {
    const rootBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(decl(rootBlock, '--font-display')).toBe(BALOO_STACK)
    const profileHeadings =
      profileCss.match(/\.profile h1,\s*\.profile h2,\s*\.profile h3\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(decl(profileHeadings, 'font-family'), '.profile heading font-family').toBe(
      'var(--font-display)',
    )
  })

  it('page-heading parity: .profile-heading matches .miaoyu .lz-h2 scale and weight', () => {
    const profileHeading = profileCss.match(/\.profile-heading\s*\{([^}]*)\}/)?.[1] ?? ''
    const lzH2 = landingCss.match(/\.miaoyu \.lz-h2\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const prop of ['font-size', 'font-weight', 'letter-spacing', 'line-height']) {
      expect(decl(profileHeading, prop), `.profile-heading ${prop}`).toBe(decl(lzH2, prop))
    }
  })

  it('section-title parity: .profile-section-title matches .miaoyu .lz-eyebrow', () => {
    const profileTitle = profileCss.match(/\.profile-section-title\s*\{([^}]*)\}/)?.[1] ?? ''
    const lzEyebrow = landingCss.match(/\.miaoyu \.lz-eyebrow\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const prop of ['font-size', 'letter-spacing', 'color']) {
      expect(decl(profileTitle, prop), `.profile-section-title ${prop}`).toBe(
        decl(lzEyebrow, prop),
      )
    }
  })

  it('card recipe parity: Profile cards match .miaoyu .game-card radius, shadow, and transition', () => {
    const profileCards =
      profileCss.match(/\.profile-identity,\s*\.profile-settings\s*\{([^}]*)\}/)?.[1] ?? ''
    const gameCard = landingCss.match(/\.miaoyu \.game-card\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const prop of ['border-radius', 'box-shadow', 'transition']) {
      expect(decl(profileCards, prop), `Profile cards ${prop}`).toBe(decl(gameCard, prop))
    }
  })
})

// CYJ-87: the Profile pop-out is a centered, token-themed dialog rather than a
// standalone 100vh page nested inside the shared Modal. jsdom applies no
// stylesheets, so these guards lock the geometry and token consumption at the
// CSS-source level (same idiom as CYJ-54/73 above).
describe('Profile pop-out layout and theme tokens (CYJ-87)', () => {
  it('Modal panel uses border-box sizing and clips horizontal overflow', () => {
    const panel = cssRule(modalCss, '.modal-panel')
    expect(panel).toMatch(/box-sizing\s*:\s*border-box/)
    expect(panel).toMatch(/overflow-x\s*:\s*clip/)
  })

  it('.profile drops standalone-page 100vh height and nested padding', () => {
    const profileBlock = cssRule(profileCss, '.profile')
    expect(profileBlock).not.toMatch(/min-height\s*:\s*100vh/)
    expect(profileBlock).not.toMatch(/(?:^|[;\s])padding\s*:/)
    expect(profileBlock).toMatch(/box-sizing\s*:\s*border-box/)
    expect(profileBlock).toContain('background: hsl(var(--lz-bg))')
    expect(profileBlock).toContain('color: hsl(var(--lz-ink))')
    expect(profileBlock).toContain('font-family: var(--font-display)')
  })

  it('Profile modal scrim centers at every width and panel consumes --lz tokens', () => {
    const scrim = cssRule(profileCss, '.modal-scrim:has(.profile)')
    expect(scrim).toMatch(/align-items\s*:\s*center/)
    expect(scrim).toMatch(/justify-content\s*:\s*center/)
    expect(scrim).toMatch(/padding\s*:\s*var\(--space-3\)/)
    expect(scrim).toMatch(/z-index\s*:\s*60/)

    const panel = cssRule(profileCss, '.modal-panel:has(.profile)')
    expect(panel).toMatch(/box-sizing\s*:\s*border-box/)
    expect(panel).toContain('background: hsl(var(--lz-bg))')
    expect(panel).toContain('border: 2px solid hsl(var(--lz-ink))')
    expect(panel).toMatch(/border-radius\s*:\s*var\(--radius-modal\)/)
    expect(panel).toMatch(/overflow-y\s*:\s*hidden/)
    expect(panel).toMatch(/overflow-x\s*:\s*clip/)

    const title = cssRule(profileCss, '.modal-panel:has(.profile) .modal-title')
    expect(title).toContain('color: hsl(var(--lz-ink))')
    expect(title).toContain('font-family: var(--font-display)')

    const close = cssRule(profileCss, '.modal-panel:has(.profile) .modal-close')
    expect(close).toMatch(/flex\s*:\s*none/)
    expect(close).toContain('color: hsl(var(--lz-ink))')
  })

  // CYJ-90: Landing's .lz-header is fixed at z-index: 50 and 66px tall (4rem
  // inner + 2px bottom border). The Profile pop-out must paint above it,
  // anchor below it on Landing, and keep the close control pinned while
  // .modal-body scrolls. jsdom applies no stylesheets, so this locks the
  // geometry at the CSS-source level (same idiom as CYJ-87 above).
  it('Profile modal clears Landing’s fixed header and pins the close control (CYJ-90)', () => {
    const header = landingRule('.miaoyu .lz-header')
    expect(header).toMatch(/position\s*:\s*fixed/)
    expect(header).toMatch(/z-index\s*:\s*50/)
    expect(header).toMatch(/border-bottom\s*:\s*2px\s+solid/)
    const headerInner = landingRule('.miaoyu .lz-header-inner')
    expect(headerInner).toMatch(/height\s*:\s*4rem/)

    // Landing: top edge starts below the 66px header plus the space-3 gap.
    const landingScrim = cssRule(profileCss, '.miaoyu .modal-scrim:has(.profile)')
    expect(landingScrim).toMatch(/align-items\s*:\s*flex-start/)
    expect(landingScrim).toMatch(
      /padding-top\s*:\s*calc\(4rem\s*\+\s*2px\s*\+\s*var\(--space-3\)\)/,
    )

    const panel = cssRule(profileCss, '.modal-panel:has(.profile)')
    expect(panel).toMatch(/max-height\s*:\s*calc\(100dvh\s*-\s*2\s*\*\s*var\(--space-3\)\)/)
    expect(panel).toMatch(/overflow-y\s*:\s*hidden/)
    expect(panel).toMatch(/overflow-x\s*:\s*clip/)

    const landingPanel = cssRule(profileCss, '.miaoyu .modal-panel:has(.profile)')
    expect(landingPanel).toMatch(
      /max-height\s*:\s*calc\(100dvh\s*-\s*4rem\s*-\s*2px\s*-\s*2\s*\*\s*var\(--space-3\)\)/,
    )

    // Pinned header + scrollable body split.
    const modalHeader = cssRule(profileCss, '.modal-panel:has(.profile) .modal-header')
    expect(modalHeader).toMatch(/flex\s*:\s*none/)

    const modalBody = cssRule(profileCss, '.modal-panel:has(.profile) .modal-body')
    expect(modalBody).toMatch(/flex\s*:\s*1\s+1\s+auto/)
    expect(modalBody).toMatch(/min-height\s*:\s*0/)
    expect(modalBody).toMatch(/overflow-y\s*:\s*auto/)
    expect(modalBody).toMatch(/overflow-x\s*:\s*clip/)
  })

  it('Profile.css introduces no raw hex, rgb, or literal HSL color palette', () => {
    expect(profileCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(profileCss).not.toMatch(/\brgba?\(/)
    // Every hsl(...) call in Profile.css must wrap a theme token.
    for (const call of profileCss.match(/hsl\([^;]+\)/g) ?? []) {
      expect(call, `non-token hsl() literal: ${call}`).toMatch(/^hsl\(var\(--[a-z0-9-]+\)\)$/)
    }
  })

  it('identity copy and chip rows wrap instead of overflowing narrow viewports', () => {
    const identityBody = cssRule(profileCss, '.profile-identity > div')
    expect(identityBody).toMatch(/min-width\s*:\s*0/)
    expect(identityBody).toMatch(/overflow-wrap\s*:\s*anywhere/)

    const identity = cssRule(profileCss, '.profile-identity')
    expect(identity).toMatch(/box-sizing\s*:\s*border-box/)

    const chip = cssRule(profileCss, '.profile-chip')
    expect(chip).toMatch(/min-height\s*:\s*44px/)
    expect(chip).toContain('color: hsl(var(--lz-ink))')
    const selected = cssRule(profileCss, '.profile-chip--selected')
    expect(selected).toContain('background: hsl(var(--lz-ink))')
    expect(selected).toContain('color: hsl(var(--lz-bg))')
  })
})
