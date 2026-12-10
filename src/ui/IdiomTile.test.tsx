// CYJ-72: the idiom tile's Chinese characters resolve to the 楷书 stack.
// CYJ-76 supersedes it: the stack is now system Song (宋体) — this file's
// face list locks the Song stack instead.
// jsdom applies no stylesheets, so font resolution is asserted the
// CSS-source way (src/tokens.test.ts --font-idiom test, also used by
// Lobby.theme.test.ts): the rendered element carries the class chain, and
// each class's font-family is verified against the component CSS and the
// :root token it consumes.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToString } from 'react-dom/server'
import { IdiomTile } from './IdiomTile'

const here = dirname(fileURLToPath(import.meta.url))
const rootCss = readFileSync(resolve(here, '../index.css'), 'utf8')
const tileCss = readFileSync(resolve(here, 'IdiomTile.css'), 'utf8')

/** Value of a custom property definition `--name: <value>;`. */
function tokenDef(css: string, name: string): string | undefined {
  return css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim()
}

/** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
function decl(css: string, selector: string, prop: string): string | undefined {
  const block = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
  return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
}

const rootBlock = rootCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
const IDIOM_STACK = tokenDef(rootBlock, '--font-idiom')!
const NUMERALS_STACK = tokenDef(rootBlock, '--font-numerals')!

describe('IdiomTile font resolution (CYJ-72, stack updated CYJ-76)', () => {
  it('the Chinese-character tile resolves to the --font-idiom Song stack (CYJ-76)', () => {
    const html = renderToString(<IdiomTile text="画蛇添足" />)
    expect(html).toContain('idiom-tile')
    expect(html).toContain('idiom-tile-text')

    // The element carrying the Chinese characters consumes the idiom token…
    expect(decl(tileCss, '\\.idiom-tile', 'font-family')).toBe('var(--font-idiom)')
    // …and that token leads with the system Song faces ('Songti SC'/STSong
    // macOS, SimSun Windows), keeping the sans CJK tail so hosts without
    // any Song face still render the glyphs. 楷书 faces are gone (CYJ-72/75
    // superseded).
    for (const face of ["'Songti SC'", 'STSong', 'SimSun', "'Noto Sans SC'", 'sans-serif']) {
      expect(IDIOM_STACK, `--font-idiom must contain ${face}`).toContain(face)
    }
    for (const kai of ['KaiTi', 'STKaiti', "'Ma Shan Zheng'"]) {
      expect(IDIOM_STACK, `--font-idiom must not contain ${kai}`).not.toContain(kai)
    }
  })

  it('romanized/label elements keep the non-CJK stacks (AC #3)', () => {
    const html = renderToString(<IdiomTile text="画蛇添足" points={10} colorVar="red" playerName="Kid" />)
    expect(html).toContain('idiom-tile-points')
    expect(html).toContain('idiom-tile-owner')

    // Points are numerals → --font-numerals (never KaiTi)…
    expect(decl(tileCss, '\\.idiom-tile-points', 'font-family')).toBe('var(--font-numerals)')
    expect(NUMERALS_STACK).not.toContain('KaiTi')
    expect(NUMERALS_STACK).not.toContain('STKaiti')
    // …and the owner badge is body text → --font-body.
    expect(decl(tileCss, '\\.idiom-tile-owner', 'font-family')).toBe('var(--font-body)')
  })
})
