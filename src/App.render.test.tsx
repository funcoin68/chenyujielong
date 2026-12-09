import { describe, it, expect } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from './App'
import { lastChar } from './lib/chain'
import { GAME_CHAIN, ROOM, STANDINGS, PROFILE } from './mock/data'

function renderRoute(route: string): string {
  return renderToString(
    <MemoryRouter initialEntries={[route]}>
      <AppRoutes />
    </MemoryRouter>,
  )
}

const ROUTES = [
  '/',
  '/idioms',
  '/room/demo',
  '/room/demo/settings',
  '/room/demo/play',
  '/room/demo/results',
  '/profile',
  '/games/pinyin-pop',
]

// CYJ-54: /profile is session-gated and its loading state renders nothing
// (see the dedicated test below), so the <main> landmark expectation covers
// the remaining routes.
const MAIN_LANDMARK_ROUTES = ROUTES.filter((r) => r !== '/profile')

describe('mock-up routes render without errors (AC #3)', () => {
  it.each(MAIN_LANDMARK_ROUTES)('route %s renders a <main> landmark', (route) => {
    const html = renderRoute(route)
    expect(html).toContain('<main')
  })

  // CYJ-19: server render never runs effects, so Landing's SSR output is the
  // session-check loading state, not the signed-in/signed-out auth control.
  it('landing shows the session-check loading indicator and wordmark', () => {
    const html = renderRoute('/')
    expect(html).toContain('role="status"')
    expect(html).toContain('成语接龙')
  })

  it('landing shows a visible error indicator after a failed Google callback (CYJ-7 AC #4)', () => {
    const html = renderRoute('/?auth_error=access_denied')
    expect(html).toContain('role="alert"')
    expect(html).toContain('access_denied')
  })

  it('lobby shows the Quick Play primary action and fixture rooms', () => {
    const html = renderRoute('/idioms')
    expect(html).toContain('Quick Play')
    expect(html).toContain('小明的房间')
    // icon-only header controls must be labelled (AC #4)
    expect(html).toMatch(/aria-label="[^"]*[Nn]otifications[^"]*"/)
  })

  // CYJ-55 AC #3: /lobby is a client-side redirect to /idioms — the server
  // render of the redirect route carries no <main> (no blank screen, no 404).
  it('/lobby renders no <main> landmark (client-side redirect to /idioms)', () => {
    const html = renderRoute('/lobby')
    expect(html).not.toContain('<main')
  })

  // CYJ-24: the WaitingRoom is fetch-driven — SSR runs no effects, so the
  // server render is the loading state (same precedent as Landing, CYJ-19):
  // the topbar and "Loading room…", never fixture room data.
  it('waiting room SSR shows the loading state (fetch-driven, CYJ-24)', () => {
    const html = renderRoute(`/room/${ROOM.id}`)
    expect(html).toContain('Loading room')
    expect(html).toContain('← Lobby')
    expect(html).not.toContain(ROOM.name.replace(/'/g, '&#x27;'))
    expect(html).not.toContain(ROOM.code)
  })

  it('gameplay prompts for the character derived from the fixture chain head', () => {
    const html = renderRoute(`/room/${ROOM.id}/play`)
    const head = GAME_CHAIN[GAME_CHAIN.length - 1].idiom
    expect(html).toContain(`「${lastChar(head)}」`)
    // turn clarity: prompt strip announces whose turn it is
    expect(html).toMatch(/aria-live="polite"/)
  })

  it('results show the fixture standings', () => {
    const html = renderRoute(`/room/${ROOM.id}/results`)
    expect(html).toContain('GAME OVER')
    for (const row of STANDINGS) {
      expect(html).toContain(row.name)
      expect(html).toContain(String(row.score))
    }
  })

  // CYJ-54: Profile is session-gated — SSR runs no effects, so the server
  // render is the loading state (renders nothing), never the old mock
  // fixture identity that used to live here (AC #3).
  it('profile SSR renders nothing while the session check is pending (CYJ-54)', () => {
    const html = renderRoute('/profile')
    expect(html).not.toContain('<main')
    expect(html).not.toContain(PROFILE.name)
    expect(html).not.toContain('Games played')
  })
})
