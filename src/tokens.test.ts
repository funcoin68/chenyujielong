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
