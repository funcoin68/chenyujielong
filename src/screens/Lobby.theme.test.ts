// CYJ-38: the Lobby theme matches the Landing page's three design values —
// background color, primary accent color, heading font-family — asserted
// against the same token/CSS values (jsdom applies no external stylesheets,
// so this is a CSS-source comparison in the src/tokens.test.ts idiom).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const rootCss = readFileSync(resolve(here, '../index.css'), 'utf8')
const landingCss = readFileSync(resolve(here, 'landing/Landing.css'), 'utf8')
const lobbyCss = readFileSync(resolve(here, 'Lobby.css'), 'utf8')

const BALOO_STACK =
  "'Baloo 2', 'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

/** Value of a custom property definition `--name: <value>;`. */
function tokenDef(css: string, name: string): string | undefined {
  return css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
}

describe('Lobby theme matches Landing (CYJ-38)', () => {
  it('hoists the shared Landing values into :root verbatim', () => {
    const rootBlock = rootCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(tokenDef(rootBlock, '--lz-bg')).toBe('0 0% 100%')
    expect(tokenDef(rootBlock, '--lz-pink')).toBe('317 100% 80%')
    expect(tokenDef(rootBlock, '--font-display')).toBe(BALOO_STACK)
  })

  it('keeps a single source of truth: .miaoyu no longer redefines the hoisted tokens', () => {
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    for (const name of [
      '--lz-bg',
      '--lz-ink',
      '--lz-pink',
      '--lz-pink-deep',
      '--lz-ink-soft',
      '--lz-pink-ghost',
      '--lz-muted',
      '--lz-destructive',
    ]) {
      expect(tokenDef(miaoyuBlock, name), `${name} must come from :root, not .miaoyu`).toBeUndefined()
    }
  })

  it('background parity: .lobby and .miaoyu both paint hsl(var(--lz-bg))', () => {
    const lobbyBlock = lobbyCss.match(/\.lobby\s*\{([^}]*)\}/)?.[1] ?? ''
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(lobbyBlock).toContain('background: hsl(var(--lz-bg))')
    expect(miaoyuBlock).toContain('background: hsl(var(--lz-bg))')
  })

  it('accent parity: Landing .push-btn and Lobby .btn-primary share hsl(var(--lz-pink))', () => {
    const pushBtn = landingCss.match(/\.miaoyu \.push-btn\s*\{([^}]*)\}/)?.[1] ?? ''
    const lobbyPrimary = lobbyCss.match(/\.lobby \.btn-primary\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(pushBtn).toContain('background: hsl(var(--lz-pink))')
    expect(lobbyPrimary).toContain('background: hsl(var(--lz-pink))')
  })

  it('heading font parity: .miaoyu and .lobby headings both use var(--font-display)', () => {
    const miaoyuBlock = landingCss.match(/\.miaoyu\s*\{([^}]*)\}/)?.[1] ?? ''
    const lobbyHeadings =
      lobbyCss.match(/\.lobby h1,\s*\.lobby h2,\s*\.lobby h3\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(miaoyuBlock).toContain('font-family: var(--font-display)')
    expect(lobbyHeadings).toContain('font-family: var(--font-display)')
    expect(tokenDef(rootCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? '', '--font-display')).toBe(
      BALOO_STACK,
    )
  })
})
