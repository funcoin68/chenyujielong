/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import Landing from './Landing'
import { invalidateSessionCache } from '../../auth/sessionClient'
import { SESSION_TOKEN_KEY } from '../../auth/sessionToken'
import { memoryStorage } from '../../auth/memoryStorage'
import { CHAR_CARDS, buildQuestion, buildRound, buildRoundFromCharacters, POINTS_CORRECT, QUESTIONS_PER_ROUND } from '../../lib/charQuest'
import { WORD_FACTORY_DECK } from '../../lib/wordFactory'
import { parseResultBody } from '../../lib/charquest/parseResultBody'

// The functions URL + anon key are baked at build time; tests provide both so
// the sign-in path is enabled (mirrors Lobby.test.tsx). CYJ-16 retired the
// flag-cyj-7 gate — sign-in is live for all users whenever auth is configured.
const configState = vi.hoisted(() => ({
  functionsUrl: 'https://fn.example',
  anonKey: 'anon-key-123',
  // CYJ-128: Idiom Chain entry points are flag-gated and default OFF.
  idiomChainEnabled: false,
}))
vi.mock('../../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
  get SUPABASE_ANON_KEY() {
    return configState.anonKey
  },
  get IDIOM_CHAIN_ENABLED() {
    return configState.idiomChainEnabled
  },
}))

// jsdom's window.location.assign is non-configurable, so the component
// navigates through navigateTo() — intercepted here. AC #4's behavior
// assertion is WHERE the browser would navigate, not the DOM API used.
const navCalls = vi.hoisted(() => ({ urls: [] as string[], storedStates: [] as (string | null)[] }))
vi.mock('../../auth/authStart', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../auth/authStart')>()),
  navigateTo: (url: string) => {
    // Capture the durable-storage nonce at navigation time so tests can
    // assert it was persisted BEFORE the browser left for Google (CYJ-14).
    navCalls.urls.push(url)
    navCalls.storedStates.push(localStorage.getItem('cyj_oauth_state'))
  },
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// The vitest jsdom env here exposes no localStorage (opaque-origin window),
// so tests stub a deterministic in-memory Storage (shared helper).
const roots: Root[] = []

// CYJ-19: Landing mounts a session check (fetchCurrentUser → GET /auth/me),
// so every mount fires a fetch. Tests that care about fetch responses stub
// it themselves BEFORE renderLanding — the .mock check below leaves those
// untouched. Everything else gets a URL-routed default: /auth/me → 401
// "no session" (the signed-out state), any other URL → 401 unauthorized
// (preserves the pre-CYJ-19 behavior of the signed-out-path tests).
function defaultFetchStub() {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'no session' }), { status: 401 }),
      )
    }
    return Promise.resolve(
      new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
    )
  })
}

async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

// CYJ-38 AC #2: the signed-in CTA ("Continue playing") is inert — clicking it
// must not change the route. This probe renders the current location so tests
// can assert the URL is unchanged after the click (Lobby.test.tsx pattern).
// CYJ-55: shows path+query+hash so the fragment-consumption tests can assert
// Landing stripped the one-shot cyj_session fragment; empty search/hash render
// as nothing, keeping the plain-path assertions intact.
function UrlProbe() {
  const location = useLocation()
  return (
    <output data-testid="url-probe">
      {location.pathname + location.search + location.hash}
    </output>
  )
}

async function renderLanding(route: string): Promise<HTMLElement> {
  vi.stubGlobal('localStorage', memoryStorage())
  // CYJ-26: fetchCurrentUser caches per token — reset so a previous test's
  // cache can't suppress this test's mount-time fetch.
  invalidateSessionCache()
  if (!(globalThis.fetch as unknown as { mock?: unknown }).mock) {
    vi.stubGlobal('fetch', defaultFetchStub())
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/" element={<><Landing /><UrlProbe /></>} />
          <Route path="/idioms" element={<p>idioms-destination</p>} />
          {/* CYJ-77: /profile is no longer a route — App.tsx's catch-all
              renders Landing, so the table mirrors that for deep-link tests. */}
          <Route path="*" element={<><Landing /><UrlProbe /></>} />
        </Routes>
      </MemoryRouter>,
    )
  })
  return container
}

async function clickSignIn(container: HTMLElement) {
  // The header renders the sign-in control in the desktop nav; the closed
  // mobile menu does not duplicate it. Click the first (desktop) instance.
  const button = container.querySelector<HTMLButtonElement>('.landing-google')
  expect(button).not.toBeNull()
  await act(async () => {
    button!.click()
    // The async handler awaits fetch + res.json(); flush the microtask queue
    // so its state updates land inside this act().
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  navCalls.urls.length = 0
  navCalls.storedStates.length = 0
  // CYJ-128: every test starts from the real-world default (flag OFF).
  configState.idiomChainEnabled = false
  vi.unstubAllGlobals()
})

describe('Landing auth_error banner (CYJ-14 AC #3)', () => {
  it('?auth_error=state_mismatch renders the exact AC message', async () => {
    const container = await renderLanding('/?auth_error=state_mismatch')

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed (state_mismatch). Please try again.',
    )
    // no sign-in attempt was made — the banner comes from the bounce alone
    expect(navCalls.urls).toEqual([])
  })
})

describe('Landing Google sign-in (CYJ-14 AC #1)', () => {
  // CYJ-16 AC #1: with no query params at all, the Google sign-in control
  // renders and is the real OAuth control (not the mock /idioms navigate).
  it('renders the Google sign-in button on / with no query params', async () => {
    const container = await renderLanding('/')

    expect(container.querySelector('.landing-google')?.textContent).toContain('Sign in with Google')
  })

  it('persists the OAuth state nonce to durable storage BEFORE navigating to Google', async () => {
    const googleUrl =
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fapp.example%2Fauth%2Fcallback&state=abc'
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ redirect: googleUrl }), { status: 200 })),
      ),
    )
    const container = await renderLanding('/')

    await clickSignIn(container)

    // AC #1: the nonce is in localStorage at the moment navigateTo fires,
    // and it survives after — durable across the Google round-trip.
    expect(navCalls.storedStates).toEqual(['abc'])
    expect(localStorage.getItem('cyj_oauth_state')).toBe('abc')
    expect(navCalls.urls).toEqual([googleUrl])
  })

  // Review round 1: localStorage.setItem can throw (storage-disabled contexts,
  // Safari private mode) — sign-in must degrade to the cookie-only flow and
  // still navigate to Google, not show the failure banner.
  it('storage failure still navigates to Google with no error banner', async () => {
    const googleUrl =
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fapp.example%2Fauth%2Fcallback&state=abc'
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ redirect: googleUrl }), { status: 200 })),
      ),
    )
    const container = await renderLanding('/')
    // Replace the working stub with one whose setItem throws (QuotaExceeded).
    const failing = memoryStorage()
    failing.setItem = () => {
      throw new DOMException('quota exceeded', 'QuotaExceededError')
    }
    vi.stubGlobal('localStorage', failing)

    await clickSignIn(container)

    expect(navCalls.urls).toEqual([googleUrl])
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})

// CYJ-16 AC #3 / CYJ-85: stale preview/bookmarked URLs carrying ?flags=...
// must still render cleanly, and sign-in must never forward the retired
// query param to /auth/google/start.
describe('Landing with legacy ?flags= URLs (CYJ-16 AC #3, CYJ-85)', () => {
  it('?flags=anything renders without errors and sign-in calls /auth/google/start without flags', async () => {
    const googleUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc'
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/auth/google/start')) {
        return Promise.resolve(new Response(JSON.stringify({ redirect: googleUrl }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'no session' }), { status: 401 }))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/?flags=anything')

    await clickSignIn(container)

    expect(navCalls.urls).toEqual([googleUrl])
    const startCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes('/auth/google/start'),
    )
    expect(startCalls).toHaveLength(1)
    expect(startCalls[0]?.[0]).toBe('https://fn.example/auth/google/start')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('Landing session check (CYJ-19)', () => {
  const sessionUser = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }

  function sessionFetchStub(user: Record<string, unknown> | null, status = 200) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), { status }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
  }

  // AC #1/#2 (CYJ-39): valid session → welcome text from the session response,
  // an inert "Start Playing" button (renamed from "Continue playing"), a
  // "Settings" button, and the Google sign-in control gone. Exactly one
  // "Start Playing" button exists in the DOM.
  it('/auth/me 200 with user renders "Welcome back <display_name>", Start Playing, Settings, and no sign-in button', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(sessionUser))
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.textContent).toContain('Welcome back Jane Doe')
    const buttons = Array.from(container.querySelectorAll('button'))
    expect(buttons.some((b) => b.textContent?.trim() === 'Start Playing')).toBe(true)
    expect(buttons.some((b) => b.textContent?.trim() === 'Settings')).toBe(true)
    expect(buttons.some((b) => b.textContent?.trim() === 'Continue playing')).toBe(false)
    expect(buttons.filter((b) => b.textContent?.trim() === 'Start Playing')).toHaveLength(1)
    expect(container.querySelector('.landing-google')).toBeNull()
  })

  // CYJ-36 AC #1/#3: lowercase display_name renders title-cased via the shared
  // capitalizeName helper — "betfun coin" → "Welcome back Betfun Coin".
  it('renders "Welcome back Betfun Coin" when display_name is "betfun coin"', async () => {
    vi.stubGlobal(
      'fetch',
      sessionFetchStub({ ...sessionUser, display_name: 'betfun coin' }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.textContent).toContain('Welcome back Betfun Coin')
  })

  // AC #3 (CYJ-39, carrying CYJ-38's inert contract): clicking "Start Playing"
  // performs NO navigation — the route stays on / (probe unchanged), /idioms
  // never renders, and navigateTo (full-page navigation) never fires.
  it('clicking "Start Playing" changes neither the route nor the URL', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(sessionUser))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const startPlaying = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Start Playing',
    )
    expect(startPlaying).toBeDefined()
    await act(async () => {
      startPlaying!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.textContent).not.toContain('idioms-destination')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expect(navCalls.urls).toEqual([])
  })

  // CYJ-77: clicking "Settings" opens the profile modal in place — the URL
  // stays on / (no /profile route exists anymore).
  it('clicking "Settings" opens the profile modal without changing the URL', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(sessionUser))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const settings = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Settings',
    )
    expect(settings).toBeDefined()
    await act(async () => {
      settings!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Jane Doe')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })

  // CYJ-77 AC #4: /profile is not a route anymore — the App.tsx catch-all
  // renders Landing, which opens the profile modal and replaces the URL with /.
  it('a direct /profile visit lands on / with the profile modal open', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(sessionUser))
    const container = await renderLanding('/profile')
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Jane Doe')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })

  // AC #3: no session → exactly the CYJ-16 signed-out rendering.
  it('/auth/me 401 renders the Google sign-in button with no welcome text or lobby button', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(null, 401))
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.querySelector('.landing-google')?.textContent).toContain('Sign in with Google')
    expect(container.textContent).not.toContain('Welcome back')
    const signedOutButtons = Array.from(container.querySelectorAll('button'))
    expect(
      signedOutButtons.some((b) => b.textContent?.trim() === 'Continue playing'),
    ).toBe(false)
    // AC #6 (CYJ-39): the signed-out state gains no "Settings" or new
    // "Start Playing" labels — those only exist in the signed-in state.
    expect(signedOutButtons.some((b) => b.textContent?.trim() === 'Settings')).toBe(false)
    expect(signedOutButtons.some((b) => b.textContent?.trim() === 'Start Playing')).toBe(false)
  })

  // AC #4: in-flight session check → loading indicator only, neither the
  // sign-in control nor the welcome/lobby UI.
  it('/auth/me in-flight renders a role="status" indicator and neither auth control', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        )
      }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.querySelector('[role="status"]')).not.toBeNull()
    expect(container.querySelector('.landing-google')).toBeNull()
    expect(container.textContent).not.toContain('Welcome back')
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'Continue playing',
      ),
    ).toBe(false)
  })
})

// CYJ-55: the OAuth success redirect lands on / (flow.ts), carrying the raw
// session token in a #cyj_session URL fragment — so Landing (the route that
// renders /) consumes it: store durably (so sessionClient can attach it as
// x-cyj-session), strip it from the URL before it hits browser history, and
// still run the session fetch. These tests moved here verbatim from
// Lobby.test.tsx, where the fragment effect lived before the /lobby → /idioms
// rename moved the success landing from /lobby to /.
describe('Landing cyj_session fragment consumption (CYJ-15 AC #1, moved CYJ-55)', () => {
  const USER = {
    id: 'u-1',
    email: 'player@example.com',
    display_name: 'Test Player',
    avatar_url: 'https://example.com/p.png',
  }

  it('consumes cyj_session from the URL fragment, stores it, strips it, and fetches /me with the header', async () => {
    const spy = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 })))
    vi.stubGlobal('fetch', spy)
    const container = await renderLanding('/?flags=anything#cyj_session=tok-from-callback')
    await flushMicrotasks()
    // stored durably — exactly what fetchCurrentUser later attaches
    expect(localStorage.getItem(SESSION_TOKEN_KEY)).toBe('tok-from-callback')
    // stripped from the router's current location via a replace navigation
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).not.toContain('cyj_session')
    // the session fetch ran, carrying the token header
    expect(spy).toHaveBeenCalled()
    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-from-callback')
    expect(container.textContent).toContain('Welcome back Test Player')
  })

  // CYJ-16 / CYJ-85: the flag gate is retired — this flagless URL is what
  // the OAuth callback produces. The fragment must still be consumed
  // end-to-end: stored, stripped, and the session fetch must run with the
  // token header.
  it('with no flags, still consumes a cyj_session fragment (stores, strips, fetches)', async () => {
    const spy = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 })))
    vi.stubGlobal('fetch', spy)
    const container = await renderLanding('/#cyj_session=tok-from-callback')
    await flushMicrotasks()
    expect(localStorage.getItem(SESSION_TOKEN_KEY)).toBe('tok-from-callback')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).not.toContain('cyj_session')
    const [, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('x-cyj-session')).toBe('tok-from-callback')
    expect(container.textContent).toContain('Welcome back Test Player')
  })
})

describe('Landing Google sign-in (CYJ-10 AC #4)', () => {
  it('clicking sign-in calls the start endpoint programmatically and navigates to the redirect it returns', async () => {
    const googleUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc'
    const fetchSpy = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ redirect: googleUrl }), { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')

    await clickSignIn(container)

    // CYJ-19: the mount also fires the /auth/me session check, so assert on
    // the start-endpoint call specifically, not the raw global count.
    const startCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes('/auth/google/start'),
    )
    expect(startCalls).toHaveLength(1)
    const [url, init] = startCalls[0] as unknown as [string, RequestInit]
    // CYJ-16 / CYJ-85: the start request never carries a flags query param
    expect(url).toBe('https://fn.example/auth/google/start')
    expect((init.headers as Record<string, string>).apikey).toBe('anon-key-123')
    // ...and the browser follows the returned Google URL, never the endpoint itself
    expect(navCalls.urls).toEqual([googleUrl])
    expect(navCalls.urls[0]).not.toContain('/auth/google/start')
  })

  it('endpoint failure: shows an error alert, navigates nowhere, no silent mock fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))),
    )
    const container = await renderLanding('/')

    await clickSignIn(container)

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Sign-in failed')
    expect(navCalls.urls).toEqual([])
    // still on the landing screen — the mock /idioms navigate must NOT fire
    expect(container.querySelector('.landing-google')).not.toBeNull()
    expect(container.textContent).not.toContain('idioms-destination')
  })

  // CYJ-16: the functions URL is the only remaining gate — unconfigured local
  // dev keeps the mock /idioms navigate instead of fetching a bogus URL.
  it('functions URL unconfigured: router-navigates to /idioms with zero network calls', async () => {
    configState.functionsUrl = ''
    try {
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      const container = await renderLanding('/')

      await clickSignIn(container)

      expect(fetchSpy).not.toHaveBeenCalled()
      expect(navCalls.urls).toEqual([])
      expect(container.textContent).toContain('idioms-destination')
    } finally {
      configState.functionsUrl = 'https://fn.example'
    }
  })
})

// ---- CYJ-53: Settings entry in the mobile menu; Google sign-in when logged out ----

describe('Landing mobile menu (CYJ-53)', () => {
  const CYJ53_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }

  function sessionFetchStub(user: Record<string, unknown> | null, status = 200) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), { status }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
  }

  async function openMenu(container: HTMLElement) {
    const menuBtn = container.querySelector<HTMLButtonElement>('.lz-menu-btn')!
    expect(menuBtn.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      menuBtn.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(menuBtn.getAttribute('aria-expanded')).toBe('true')
    const menu = container.querySelector('.lz-menu')
    expect(menu).not.toBeNull()
    return menu!
  }

  const menuButton = (menu: Element, label: string) =>
    Array.from(menu.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)

  // CYJ-77: with an active session, the opened mobile menu shows "Settings"
  // alongside "Start Playing"; tapping it opens the profile modal (URL stays
  // on /) and closes the menu. Queries are scoped to .lz-menu so the desktop
  // nav instance (which jsdom also renders at width 0) can't satisfy them.
  it('signed-in menu: Settings present next to Start Playing; tap opens the profile modal and closes the menu', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(CYJ53_USER))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    expect(menu.querySelector('a.push-btn')?.textContent?.trim()).toBe('Start Playing')
    const settings = menuButton(menu, 'Settings')
    expect(settings).toBeDefined()

    await act(async () => {
      settings!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Jane Doe')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expect(container.querySelector('.lz-menu')).toBeNull()
  })

  // AC #3: signed-out, the opened menu shows "Sign in with Google" instead of
  // "Settings" (the control already existed; this locks the contract).
  it('signed-out menu: Sign in with Google inside the menu, no Settings inside the menu', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(null, 401))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    const google = menu.querySelector('.landing-google')
    expect(google).not.toBeNull()
    expect(google!.textContent).toContain('Sign in with Google')
    expect(menuButton(menu, 'Settings')).toBeUndefined()
  })

  // While the session check is in flight, the opened menu shows neither
  // control — just the links and the Start Playing anchor.
  it('loading-session menu: neither Settings nor Google button inside the menu', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        )
      }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    expect(menuButton(menu, 'Settings')).toBeUndefined()
    expect(menu.querySelector('.landing-google')).toBeNull()
    expect(menu.querySelector('a.push-btn')?.textContent?.trim()).toBe('Start Playing')
  })
})

// ---- CYJ-56: signed-in "Welcome back" greeting in the mobile menu ----

describe('Landing mobile menu greeting (CYJ-56)', () => {
  const CYJ56_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }

  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  function sessionFetchStub(user: Record<string, unknown> | null, status = 200) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), { status }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
  }

  async function openMenu(container: HTMLElement) {
    const menuBtn = container.querySelector<HTMLButtonElement>('.lz-menu-btn')!
    await act(async () => {
      menuBtn.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    const menu = container.querySelector('.lz-menu')
    expect(menu).not.toBeNull()
    return menu!
  }

  // AC #1/#5: with an active session, the opened mobile menu renders the
  // exact same "Welcome back <display_name>" string the desktop nav shows —
  // identical case/spacing, same capitalizeName logic. Scoped to .lz-menu so
  // the desktop .lz-nav instance (jsdom renders it too at width 0) can't
  // satisfy the assertion.
  it('signed-in menu renders "Welcome back Jane Doe" inside .lz-menu', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(CYJ56_USER))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    const welcome = menu.querySelector('.lz-welcome')
    expect(welcome).not.toBeNull()
    expect(welcome!.textContent).toBe('Welcome back Jane Doe')
  })

  // AC #2: signed-out, no "Welcome back" text anywhere in the mobile menu.
  it('signed-out menu contains no "Welcome back" text', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(null, 401))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    expect(menu.textContent).not.toContain('Welcome back')
  })

  // AC #2 (loading): while the session check is in flight, no greeting either.
  it('loading-session menu contains no "Welcome back" text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        )
      }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    expect(menu.textContent).not.toContain('Welcome back')
  })

  // AC #4: a long display name must not overflow the menu at 360px. jsdom does
  // no layout, so (CYJ-46 precedent) assert the behavior-bearing CSS rule:
  // the menu-scoped .lz-welcome truncates with an ellipsis instead of
  // overflowing, and the full name still renders (accessible, not clipped
  // from the DOM).
  it('long display name renders inside .lz-menu and the CSS truncates with ellipsis', async () => {
    const longName = 'Jane Doe-With-A-Very-Long-Family-Name That Goes On And On'
    vi.stubGlobal('fetch', sessionFetchStub({ ...CYJ56_USER, display_name: longName }))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    const welcome = menu.querySelector('.lz-welcome')
    expect(welcome).not.toBeNull()
    expect(welcome!.textContent).toContain('Welcome back')
    expect(welcome!.textContent).toContain(longName)

    expect(landingCss).toMatch(/\.miaoyu \.lz-menu \.lz-welcome\s*\{[^}]*overflow:\s*hidden/)
    expect(landingCss).toMatch(/\.miaoyu \.lz-menu \.lz-welcome\s*\{[^}]*text-overflow:\s*ellipsis/)
  })
})

// ---- CYJ-118: Start Playing and Settings render at identical widths in the
// mobile drawer. jsdom does no layout, so (CYJ-56 precedent) assert the
// behavior-bearing CSS rule plus element membership.

describe('Landing mobile menu CTA alignment (CYJ-118)', () => {
  const CYJ118_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }

  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  function sessionFetchStub(user: Record<string, unknown> | null, status = 200) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), { status }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
  }

  async function openMenu(container: HTMLElement) {
    const menuBtn = container.querySelector<HTMLButtonElement>('.lz-menu-btn')!
    await act(async () => {
      menuBtn.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    const menu = container.querySelector('.lz-menu')
    expect(menu).not.toBeNull()
    return menu!
  }

  // AC #1/#2: the "Start Playing" anchor and "Settings" button must render at
  // identical widths/insets. "Start Playing" is an <a> (content-box default)
  // and "Settings" a <button> (border-box default), so a bare width: 100%
  // yields two different rendered widths. The menu-scoped rule must pin
  // box-sizing: border-box alongside width: 100% (precedent: .lz-game-btn).
  it('menu rule pins box-sizing so both CTAs share identical width and insets', () => {
    const block = landingCss.match(/\.miaoyu \.lz-menu \.push-btn\s*\{([^}]*)\}/)
    expect(block).not.toBeNull()
    expect(block![1]).toContain('width: 100%')
    expect(block![1]).toContain('box-sizing: border-box')
  })

  // Element membership: both CTAs in the opened signed-in menu are matched by
  // .lz-menu .push-btn, so the single rule above governs both. Nav links and
  // the Close button (outside .push-btn) are untouched.
  it('signed-in menu: both Start Playing and Settings match .lz-menu .push-btn', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(CYJ118_USER))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const menu = await openMenu(container)
    const ctas = menu.querySelectorAll('.push-btn')
    const labels = Array.from(ctas).map((el) => el.textContent?.trim())
    expect(labels).toContain('Start Playing')
    expect(labels).toContain('Settings')
    // The nav links and Close button must NOT be governed by the CTA rule.
    for (const el of ctas) {
      expect(['Start Playing', 'Settings']).toContain(el.textContent?.trim())
    }
    expect(menu.querySelector('a[href="#play"]')).not.toBeNull()
  })
})

// ---- CYJ-56 acceptance: desktop nav greeting unchanged ----
// (covered by the pre-existing desktop tests above — lines 255-280 assert
// the exact "Welcome back …" strings on /auth/me 200)

describe('charQuest question builder', () => {
  // Deterministic PRNG (mulberry32) so the random picks are reproducible
  // in CI — the lib takes `rand` as an injectable for exactly this.
  function seededRand(seed: number) {
    let a = seed >>> 0
    return () => {
      a |= 0
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it('buildRound returns the requested number of distinct-character questions', () => {
    const round = buildRound(10, seededRand(42))
    expect(round).toHaveLength(10)
    const chars = new Set(round.map((q) => q.card.char))
    expect(chars.size).toBe(10)
  })

  it('a question offers 4 options and exactly one correct pinyin', () => {
    const q = buildQuestion(new Set<string>(), seededRand(7))
    expect(q.options).toHaveLength(4)
    expect(new Set(q.options).size).toBe(4)
    expect(q.options.filter((p) => p === q.card.pinyin)).toHaveLength(1)
  })

  it('distractors never share the correct answer pinyin', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const q = buildQuestion(new Set<string>(), seededRand(seed))
      const distractors = q.options.filter((p) => p !== q.card.pinyin)
      expect(distractors).toHaveLength(3)
      for (const d of distractors) expect(d).not.toBe(q.card.pinyin)
    }
  })

  it('round scoring is 10 points per correct answer', () => {
    expect(POINTS_CORRECT).toBe(10)
    const round = buildRound(3, seededRand(99))
    expect(3 * POINTS_CORRECT).toBe(30)
    expect(round).toHaveLength(3)
  })

  it('CHAR_CARDS covers the 46 grade-1 starter characters', () => {
    expect(CHAR_CARDS).toHaveLength(46)
    const chars = new Set(CHAR_CARDS.map((c) => c.char))
    expect(chars.size).toBe(46)
    for (const c of CHAR_CARDS) {
      expect(c.pinyin.length).toBeGreaterThan(0)
      expect(c.word.length).toBeGreaterThan(0)
    }
  })

  // CYJ-43: the signed-in round is built from the next-set API rows, never
  // re-drawn from the local deck.
  describe('buildRoundFromCharacters (CYJ-43)', () => {
    const rows = [
      { character: '山', pinyin: ['shān'], complexity: 1 },
      { character: '水', pinyin: ['shuǐ'], complexity: 1 },
      { character: '火', pinyin: ['huǒ'], complexity: 1 },
      { character: '好', pinyin: ['hǎo', 'hào'], complexity: 2 },
    ]

    it('preserves the server row order as question order, with the first reading as the answer', () => {
      const round = buildRoundFromCharacters(rows, seededRand(5))
      expect(round.map((q) => q.card.char)).toEqual(['山', '水', '火', '好'])
      expect(round.map((q) => q.answer)).toEqual(['shān', 'shuǐ', 'huǒ', 'hǎo'])
    })

    it('every question offers the answer plus distinct first readings of the other rows', () => {
      const round = buildRoundFromCharacters(rows, seededRand(5))
      for (const q of round) {
        expect(q.options).toContain(q.answer)
        expect(new Set(q.options).size).toBe(q.options.length)
        expect(q.options.length).toBe(4)
        for (const opt of q.options.filter((o) => o !== q.answer)) {
          expect(['shān', 'shuǐ', 'huǒ', 'hǎo']).toContain(opt)
        }
      }
    })

    it('uses the first reading of a multi-reading row and leaves word empty', () => {
      const round = buildRoundFromCharacters(rows, seededRand(5))
      const hao = round.find((q) => q.card.char === '好')!
      expect(hao.card.pinyin).toBe('hǎo')
      expect(hao.card.word).toBe('')
    })

    it('degrades to fewer options with fewer than 4 rows — never throws', () => {
      const round = buildRoundFromCharacters(rows.slice(0, 2), seededRand(5))
      expect(round).toHaveLength(2)
      for (const q of round) {
        expect(q.options).toContain(q.answer)
        expect(q.options.length).toBe(2)
      }
    })

    it('returns an empty round for an empty row list', () => {
      expect(buildRoundFromCharacters([], seededRand(5))).toEqual([])
    })
  })
})

describe('Landing redesign smoke', () => {
  it('renders the Char Quest idle state with a Start-the-Quest action', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.querySelector('.cq-idle')).not.toBeNull()
    const start = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Start the Quest',
    )
    expect(start).toBeDefined()
    // Starting the game renders a question character + 4 pinyin options
    await act(async () => {
      start!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(container.querySelector('.cq-char')?.textContent).toMatch(/\S/)
    expect(container.querySelectorAll('.cq-option').length).toBe(4)
  })

  it('renders the plaza, how-it-works, and private progress sections in order', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const h2s = Array.from(container.querySelectorAll('h2')).map((h) => h.textContent)
    expect(h2s).toContain('One plaza, every skill')
    expect(h2s).toContain('Play is the hook. Review is the engine.')
    const progress = container.querySelector('#progress')
    expect(progress).not.toBeNull()
    expect(progress!.textContent).toContain('FOR PARENTS')
    expect(progress!.textContent).toContain('They speak it at home. Now they’ll read it.')
    // CYJ-121 AC #3: the section names the parent pain point — spoken
    // Mandarin at home, struggling once the words appear as characters.
    expect(progress!.textContent).toMatch(/understands spoken Mandarin at home/i)
    expect(progress!.textContent).toMatch(/struggles? to read/i)
    expect(progress!.textContent).toContain('No ads, no in-app purchases, no DMs')
    // The sample-report modal actually opens on click — the section is live,
    // not just rendered copy.
    const reportBtn = Array.from(progress!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'See a sample report',
    )
    expect(reportBtn).toBeDefined()
    await act(async () => {
      reportBtn!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(progress!.querySelector('[role="dialog"]')).not.toBeNull()
    // Idiom Chain stays last in the plaza (hardest game first-timers meet last)
    const names = Array.from(container.querySelectorAll('.lz-game-name')).map((n) => n.textContent)
    expect(names[names.length - 1]).toContain('Idiom Chain')
  })

  it('Idiom Chain card links to /idioms (the live multiplayer game)', async () => {
    // CYJ-128: the click-through only exists with the flag ON.
    configState.idiomChainEnabled = true
    const container = await renderLanding('/')
    await flushMicrotasks()

    const idiomCard = Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.textContent?.includes('Idiom Chain'),
    )
    expect(idiomCard).toBeDefined()
    const link = idiomCard!.querySelector('a[href="/idioms"]')
    expect(link).not.toBeNull()
  })
})

// ---- CYJ-70: hero copy promotes sign-up with adaptive games ----

describe('Landing hero copy (CYJ-70)', () => {
  it('hero lede promotes sign-up with adaptive games and drops the old no-sign-up copy', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const hero = container.querySelector('.lz-hero')
    expect(hero).not.toBeNull()
    const lede = hero!.querySelector('.lz-lede')
    expect(lede).not.toBeNull()
    expect(lede!.textContent).toContain('Sign up — get games that adapt to your scores.')
    expect(hero!.textContent).not.toContain('Play right here, no sign-up')
  })

  // AC #3: the hero CTA's label, href, and click behavior are unchanged from
  // current main — the copy rework touches only the lede.
  it('hero CTA "Explore the Games" still targets #games', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const cta = container.querySelector('.lz-hero-ctas a.push-btn--lg')
    expect(cta).not.toBeNull()
    expect(cta!.textContent?.trim()).toBe('Explore the Games')
    expect(cta!.getAttribute('href')).toBe('#games')
  })
})

// ---- CYJ-82: sign-up value proposition emphasized in the hero ----

describe('Landing hero sign-up emphasis (CYJ-82)', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  /** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
  function decl(selector: string, prop: string): string | undefined {
    const block = landingCss.match(new RegExp(`${selector}[\\s,][^\\{]*\\{([^}]*)\\}`))?.[1] ?? ''
    return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  }

  it('renders the exact sign-up value proposition as bold supporting-copy emphasis in the hero', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const emphasis = container.querySelector('.lz-hero .lz-lede .lz-hero-signup')
    expect(emphasis).not.toBeNull()
    expect(emphasis!.tagName).toBe('STRONG')
    expect(emphasis!.textContent).toBe('Sign up — get games that adapt to your scores.')
    expect(emphasis!.textContent).not.toMatch(/age|rank|leaderboard|compare/i)
  })

  it('emphasizes the line above the other hero supporting copy and allows natural wrapping', () => {
    expect(decl('\\.miaoyu \\.lz-hero-signup', 'display')).toBe('block')
    expect(decl('\\.miaoyu \\.lz-hero-signup', 'font-weight')).toBe('800')
    expect(decl('\\.miaoyu \\.lz-hero-signup', 'font-size')).toBe('1.25rem')
    expect(decl('\\.miaoyu \\.lz-lede', 'font-size')).toBe('1.125rem')
    expect(decl('\\.miaoyu \\.lz-lede', 'font-weight')).not.toBe('800')

    const signupBlock =
      landingCss.match(/\.miaoyu \.lz-hero-signup\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(signupBlock).not.toBe('')
    expect(signupBlock).not.toMatch(/white-space\s*:\s*nowrap/)
    expect(signupBlock).not.toMatch(/(?:min-)?width\s*:\s*\d+px/)
  })
})

// ---- CYJ-121: hero and section copy repositioned for heritage speakers ----

describe('Landing heritage repositioning (CYJ-121)', () => {
  it('hero renders the exact EN headline alongside the Simplified Chinese rendering', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const hero = container.querySelector('.lz-hero')!
    const h1 = hero.querySelector('.lz-h1')!
    expect(h1.textContent!.replace(/\s+/g, ' ').trim()).toBe(
      'Already speaks Chinese. Now, learning to read.',
    )
    const cn = hero.querySelector('.lz-hero-cn')!
    expect(cn.textContent).toBe('会讲中文，更要会读中文')
  })

  it('no generic learn-Chinese / start-from-zero positioning copy in the audited surfaces', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    // CYJ-121 AC #2: the mobile nav drawer is part of the string-by-string
    // audit — open it (jsdom does no layout; this is pure rendered DOM copy).
    const menuBtn = container.querySelector<HTMLButtonElement>('.lz-menu-btn')!
    await act(async () => {
      menuBtn.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const generic = /learn chinese|learn mandarin|start from zero|start from scratch/i
    for (const sel of ['.lz-hero', '.lz-how', '#progress', '.lz-footer', '.lz-menu']) {
      const surface = container.querySelector(sel)!
      expect(surface, sel).not.toBeNull()
      expect(surface.textContent, sel).not.toMatch(generic)
    }

    // CYJ-121 AC #6: the audit found no generic copy in the drawer, so this
    // ticket changes no drawer copy — the CYJ-118 alignment spec is preserved
    // untouched and remains locked by the CYJ-118 test block below (both
    // action buttons render via the .lz-menu .push-btn rule that pins
    // box-sizing: border-box alongside width: 100%).
    expect(container.querySelectorAll('.lz-menu .push-btn').length).toBeGreaterThanOrEqual(2)
  })
})

// ---- CYJ-108: guest-mode device note hidden after sign-in ----

describe('Landing guest-mode note (CYJ-108)', () => {
  const CYJ108_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }

  function sessionFetchStub(user: Record<string, unknown> | null, status = 200) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), { status }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
  }

  it('signed-out: renders the guest-mode device note alongside the hero CTAs', async () => {
    vi.stubGlobal('fetch', sessionFetchStub(null, 401))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const note = container.querySelector('.lz-hero .lz-guest-note')
    expect(note).not.toBeNull()
    expect(note!.textContent).toBe('Guest mode · scores stay on this device')

    const explore = container.querySelector('.lz-hero-ctas a[href="#games"]')
    expect(explore).not.toBeNull()
    expect(explore!.textContent?.trim()).toBe('Explore the Games')
    const track = container.querySelector('.lz-hero-ctas a[href="#progress"]')
    expect(track).not.toBeNull()
    expect(track!.textContent?.trim()).toBe('Track your progress')
  })

  it('signed-in: omits the guest-mode note without removing hero controls or leaving an empty note element', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ user: CYJ108_USER }), { status: 200 }),
          )
        }
        if (url.endsWith('/char-quest/progress')) {
          return Promise.resolve(new Response(JSON.stringify({ totalXp: 60 }), { status: 200 }))
        }
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        )
      }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    const hero = container.querySelector('.lz-hero')
    expect(hero).not.toBeNull()
    expect(hero!.querySelector('.lz-guest-note')).toBeNull()
    expect(hero!.textContent).not.toContain('Guest mode')
    expect(hero!.textContent).not.toContain('scores stay on this device')

    expect(hero!.querySelector('.cq-card')).not.toBeNull()
    const explore = hero!.querySelector('.lz-hero-ctas a[href="#games"]')
    expect(explore).not.toBeNull()
    expect(explore!.textContent?.trim()).toBe('Explore the Games')
    const levelButton = hero!.querySelector('.lz-hero-ctas button')
    expect(levelButton).not.toBeNull()
    expect(levelButton!.textContent?.trim()).toContain('Level')
    expect(hero!.querySelector('.lz-hero-ctas a[href="#progress"]')).toBeNull()
  })
})

// ---- CYJ-83: flashcard count copy updated to 5000+ (deck data unchanged) ----

describe('Landing flashcard count copy (CYJ-83)', () => {
  it('idle Char Quest card shows "5000+ flashcards" instead of "46 flashcards"', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const meta = container.querySelector('.cq-idle .cq-idle-meta')
    expect(meta).not.toBeNull()
    expect(meta!.textContent).toBe('5000+ flashcards · the deck keeps growing')
    expect(container.textContent).not.toContain('46 flashcards')
  })

  it('hero Flashcards stat shows 5000+ instead of 46+', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const stats = container.querySelector('.lz-hero-stats')
    expect(stats).not.toBeNull()
    const entries = Array.from(stats!.querySelectorAll('div')).map((d) => ({
      label: d.querySelector('dt')?.textContent,
      value: d.querySelector('dd')?.textContent,
    }))
    expect(entries.find((e) => e.label === 'Flashcards')?.value).toBe('5000+')
    expect(stats!.textContent).not.toContain('46+')
    expect(stats!.textContent).not.toContain('46 flashcards')
  })
})

describe('Char Quest next-set wiring (CYJ-43)', () => {
  const CYJ43_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Characters deliberately NOT in CHAR_CARDS, so any fixture leakage into a
  // signed-in round is visible.
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
  ]
  const okBody = () =>
    JSON.stringify({ characters: API_ROWS, based_on_sessions: [], fallback: false })

  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((res) => {
      resolve = res
    })
    return { promise, resolve }
  }

  function findButton(container: HTMLElement, label: string) {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  function signedInFetchStub(
    nextSet: (call: number) => Promise<Response>,
    // CYJ-44: completing a signed-in round fires a result-save POST; the
    // default keeps pre-CYJ-44 tests on the success path.
    result: () => Promise<Response> = () =>
      Promise.resolve(new Response('{"sessionId":"s1"}', { status: 201 })),
  ) {
    let calls = 0
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: CYJ43_USER }), { status: 200 }),
        )
      }
      if (url.includes('/char-quest/next-set')) {
        calls += 1
        return nextSet(calls)
      }
      if (url.includes('/char-quest/result')) {
        return result()
      }
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  const nextSetCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/next-set'))

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  // Plays the loaded API_ROWS round to completion: every question correct
  // except the last, which picks a wrong option — so the save payload
  // carries both 'y' and 'n' outcomes.
  async function playMixedRound(container: HTMLElement) {
    vi.useFakeTimers()
    try {
      for (const [i, row] of API_ROWS.entries()) {
        const options = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.cq-option'),
        )
        const target =
          i === API_ROWS.length - 1
            ? options.find((b) => b.textContent !== row.pinyin[0])
            : options.find((b) => b.textContent === row.pinyin[0])
        await act(async () => {
          target!.click()
          vi.advanceTimersByTime(1000)
        })
        // CYJ-48: the wrong final answer now holds for review — the explicit
        // Next control is what navigates to the result screen.
        if (i === API_ROWS.length - 1) {
          await act(async () => {
            findButton(container, 'Next')!.click()
          })
        }
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()
  }

  // AC #1/#2/#5: signed-in success — immediate loading state, one request
  // across a double click, and a round of exactly the returned characters.
  it('signed-in success: loading state, one request across a double click, round of exactly the returned characters', async () => {
    const gate = deferred<Response>()
    const fetchSpy = signedInFetchStub(() => gate.promise)
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    const start = findButton(container, 'Start the Quest')
    expect(start).toBeDefined()
    await act(async () => {
      start!.click()
      start!.click() // AC #5: rapid repeat click while the request is in flight
    })

    // AC #1: the card transitions immediately to a loading state.
    expect(container.querySelector('.cq-card [role="status"]')).not.toBeNull()
    expect(container.querySelector('.cq-char')).toBeNull()
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(1)
    const [requestUrl] = nextSetCallsOf(fetchSpy)[0] as unknown as [string]
    // CYJ-49: the hero quiz sends its own game enum explicitly.
    expect(requestUrl).toBe('https://fn.example/char-quest/next-set?size=10&game=char_quest')

    await act(async () => {
      gate.resolve(new Response(okBody(), { status: 200 }))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    // AC #2: the rendered round is exactly the returned characters, in
    // order — none of them exist in the local fixture deck.
    const localChars = new Set(CHAR_CARDS.map((c) => c.char))
    for (const row of API_ROWS) expect(localChars.has(row.character)).toBe(false)
    vi.useFakeTimers()
    try {
      for (const row of API_ROWS) {
        expect(container.querySelector('.cq-char')?.textContent).toBe(row.character)
        const options = Array.from(container.querySelectorAll('.cq-option')).map(
          (b) => b.textContent,
        )
        expect(options).toContain(row.pinyin[0])
        for (const opt of options) {
          expect(API_ROWS.flatMap((r) => r.pinyin)).toContain(opt)
        }
        const correct = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.cq-option'),
        ).find((b) => b.textContent === row.pinyin[0])
        await act(async () => {
          correct!.click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    // CYJ-44: the result is an inline phase inside the gameplay card, not a
    // fixed-position modal.
    expect(container.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    expect(container.querySelector('.lz-modal-backdrop')).toBeNull()
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(1)
  })

  // AC #4: non-2xx — visible error + retry that re-fetches; the local deck
  // is never substituted.
  it('signed-in non-2xx failure: error alert with retry that re-fetches, never the local deck', async () => {
    const fetchSpy = signedInFetchStub((call) =>
      call === 1
        ? Promise.resolve(new Response('{"error":"history lookup failed"}', { status: 500 }))
        : Promise.resolve(new Response(okBody(), { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-card [role="alert"]')?.textContent).toContain(
      'history lookup failed',
    )
    expect(container.querySelector('.cq-char')).toBeNull()

    const retry = findButton(container, 'Retry')
    expect(retry).toBeDefined()
    await act(async () => {
      retry!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-char')?.textContent).toBe('甲')
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(2)
  })

  // AC #4: network error — same visible failure, never a silent fallback.
  it('signed-in network failure: error alert carrying the network error, no local-deck question', async () => {
    const fetchSpy = signedInFetchStub(() => Promise.reject(new TypeError('Failed to fetch')))
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-card [role="alert"]')?.textContent).toContain(
      'network error',
    )
    expect(container.querySelector('.cq-char')).toBeNull()
  })

  // AC #4: a 401 mid-session is a visible error with retry, not a quiet
  // downgrade to the guest deck.
  it('signed-in 401: session-expired error with retry, no local-deck question', async () => {
    const fetchSpy = signedInFetchStub(() =>
      Promise.resolve(new Response('{"error":"no session"}', { status: 401 })),
    )
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-card [role="alert"]')?.textContent).toContain(
      'sign in again',
    )
    expect(container.querySelector('.cq-char')).toBeNull()
    expect(findButton(container, 'Retry')).toBeDefined()
  })

  // AC #3: signed-out click plays the local deck with zero next-set requests.
  it('signed-out click plays the local deck and makes no next-set request', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response('{"error":"no session"}', { status: 401 }))
      }
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const shownChar = container.querySelector('.cq-char')?.textContent
    expect(CHAR_CARDS.map((c) => c.char)).toContain(shownChar)
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(0)
  })

  // ---- CYJ-44: result-save wiring + inline result phase ----

  async function startSignedInRound(fetchSpy: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    return container
  }

  // AC #4: completing a signed-in round fires exactly one result-save POST
  // whose body matches the answers clicked AND passes the server's own
  // CYJ-41 validator — shape drift fails here, not in production.
  it('signed-in completion sends exactly one result-save POST with the clicked outcomes', async () => {
    const fetchSpy = signedInFetchStub(() =>
      Promise.resolve(new Response(okBody(), { status: 200 })),
    )
    const container = await startSignedInRound(fetchSpy)
    await playMixedRound(container)

    const saveCalls = resultCallsOf(fetchSpy)
    expect(saveCalls).toHaveLength(1)
    const [url, init] = saveCalls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://fn.example/char-quest/result')
    expect(init.method).toBe('POST')
    const body = JSON.parse(init.body as string)
    expect(body.game_type).toBe('char_quest')
    // CYJ-45: 3 correct of 4 — "N/M" text plus the per-character y/n object;
    // the last question was answered wrong.
    expect(body.score).toBe('3/4')
    expect(body.result).toEqual({ 甲: 'y', 乙: 'y', 丙: 'y', 丁: 'n' })
    expect(parseResultBody(body).ok).toBe(true)

    // AC #1/#2 (structural): the result is an inline phase inside the
    // gameplay card — same card as gameplay, no fixed-position modal.
    const result = container.querySelector('.cq-card .cq-result')
    expect(result).not.toBeNull()
    expect(container.querySelector('.lz-modal-backdrop')).toBeNull()
    expect(result!.textContent).toContain('Round complete!')
    expect(result!.textContent).toContain('30')
    // Both actions are plain in-flow buttons, present without hover.
    expect(findButton(container, 'Play again')).toBeDefined()
    expect(findButton(container, 'Return to Game Plaza')).toBeDefined()
  })

  // AC #5: a non-2xx save failure is a visible error with a retry control,
  // and "Play again" stays enabled and starts a new round via the CYJ-43
  // next-set flow.
  it('save failure (500) shows a retryable error; Play again still starts a new round', async () => {
    const fetchSpy = signedInFetchStub(
      () => Promise.resolve(new Response(okBody(), { status: 200 })),
      () => Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 })),
    )
    const container = await startSignedInRound(fetchSpy)
    await playMixedRound(container)

    expect(container.querySelector('.cq-result [role="alert"]')?.textContent).toContain(
      'result recording failed',
    )
    expect(findButton(container, 'Retry save')).toBeDefined()

    const playAgain = findButton(container, 'Play again')
    expect(playAgain).toBeDefined()
    await act(async () => {
      playAgain!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(2)
    expect(container.querySelector('.cq-char')?.textContent).toBe('甲')
  })

  // AC #5: a network-level failure surfaces the same retryable error.
  it('save network failure shows a retryable error', async () => {
    const fetchSpy = signedInFetchStub(
      () => Promise.resolve(new Response(okBody(), { status: 200 })),
      () => Promise.reject(new TypeError('Failed to fetch')),
    )
    const container = await startSignedInRound(fetchSpy)
    await playMixedRound(container)

    expect(container.querySelector('.cq-result [role="alert"]')?.textContent).toContain(
      'network error',
    )
    expect(findButton(container, 'Retry save')).toBeDefined()
  })

  // AC #6: retry re-sends the same request; on success the error is gone.
  it('Retry save re-sends the request and dismisses the error on success', async () => {
    let resultCalls = 0
    const fetchSpy = signedInFetchStub(
      () => Promise.resolve(new Response(okBody(), { status: 200 })),
      () => {
        resultCalls += 1
        return resultCalls === 1
          ? Promise.resolve(new Response('{"error":"result recording failed"}', { status: 500 }))
          : Promise.resolve(new Response('{"sessionId":"s1"}', { status: 201 }))
      },
    )
    const container = await startSignedInRound(fetchSpy)
    await playMixedRound(container)
    expect(container.querySelector('.cq-result [role="alert"]')).not.toBeNull()

    await act(async () => {
      findButton(container, 'Retry save')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(resultCalls).toBe(2)
    expect(container.querySelector('.cq-result [role="alert"]')).toBeNull()
    expect(container.querySelector('.cq-result')).not.toBeNull()
  })

  // AC #3: "Return to Game Plaza" leaves the result screen for the card's idle
  // (Landing) state.
  it('Return to Game Plaza returns the card to the idle state', async () => {
    const fetchSpy = signedInFetchStub(() =>
      Promise.resolve(new Response(okBody(), { status: 200 })),
    )
    const container = await startSignedInRound(fetchSpy)
    await playMixedRound(container)
    expect(container.querySelector('.cq-result')).not.toBeNull()

    await act(async () => {
      findButton(container, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-result')).toBeNull()
    expect(container.querySelector('.cq-idle')).not.toBeNull()
  })

  // Guest regression: a signed-out round completes with zero save calls —
  // the result phase renders, scores stay in localStorage only.
  it('signed-out completion shows the result with no result-save request', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response('{"error":"no session"}', { status: 401 }))
      }
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    vi.useFakeTimers()
    try {
      for (let i = 0; i < QUESTIONS_PER_ROUND; i++) {
        const char = container.querySelector('.cq-char')?.textContent
        const card = CHAR_CARDS.find((c) => c.char === char)!
        const correct = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.cq-option'),
        ).find((b) => b.textContent === card.pinyin)
        await act(async () => {
          correct!.click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(container.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
    expect(container.querySelector('.cq-result [role="alert"]')).toBeNull()
  })
})

// ---- CYJ-46: enlarged Char Quest play area ----

describe('Char Quest enlarged play area (CYJ-46)', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  function findButton(container: HTMLElement, label: string) {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  async function startGuestRound(container: HTMLElement) {
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // Plays the 10-question local-deck round to completion (all correct) with
  // fake timers covering the ADVANCE_MS inter-question delay — same pattern
  // as the signed-out completion test above.
  async function playFullGuestRound(container: HTMLElement) {
    vi.useFakeTimers()
    try {
      for (let i = 0; i < QUESTIONS_PER_ROUND; i++) {
        const char = container.querySelector('.cq-char')?.textContent
        const card = CHAR_CARDS.find((c) => c.char === char)!
        const correct = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.cq-option'),
        ).find((b) => b.textContent === card.pinyin)
        await act(async () => {
          correct!.click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()
  }

  // AC #1/#2: clicking "Start the Quest" expands the card; the question and
  // all four options render inside the expanded card.
  it('guest start expands the card; question and options render inside it', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    // idle: the standard inline hero card, no expansion
    expect(container.querySelector('.cq-card')).not.toBeNull()
    expect(container.querySelector('.cq-card--expanded')).toBeNull()

    await startGuestRound(container)

    const expanded = container.querySelector('.cq-card.cq-card--expanded')
    expect(expanded).not.toBeNull()
    expect(expanded!.querySelector('.cq-char')?.textContent).toMatch(/\S/)
    expect(expanded!.querySelectorAll('.cq-option')).toHaveLength(4)
  })

  // AC #3/#4: the result phase renders inside the same expanded card with
  // both actions present without hover; "Play again" starts the next round
  // still expanded.
  it('result phase stays expanded with both actions; Play again starts the next round expanded', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    await playFullGuestRound(container)

    const expanded = container.querySelector('.cq-card.cq-card--expanded')
    expect(expanded).not.toBeNull()
    expect(expanded!.querySelector('.cq-result')).not.toBeNull()
    // Both actions are plain in-flow buttons inside the expanded card —
    // rendered without any hover state.
    const playAgain = findButton(container, 'Play again')
    const takeBreak = findButton(container, 'Return to Game Plaza')
    expect(playAgain).toBeDefined()
    expect(takeBreak).toBeDefined()
    expect(expanded!.contains(playAgain!)).toBe(true)
    expect(expanded!.contains(takeBreak!)).toBe(true)

    await act(async () => {
      playAgain!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const again = container.querySelector('.cq-card.cq-card--expanded')
    expect(again).not.toBeNull()
    expect(again!.querySelector('.cq-result')).toBeNull()
    expect(again!.querySelector('.cq-char')?.textContent).toMatch(/\S/)
    expect(again!.querySelectorAll('.cq-option')).toHaveLength(4)
  })

  // AC #5: "Return to Game Plaza" collapses the card back to the inline idle size.
  it('Return to Game Plaza removes the expansion and restores the idle card', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    await playFullGuestRound(container)
    expect(container.querySelector('.cq-card--expanded')).not.toBeNull()

    await act(async () => {
      findButton(container, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-card--expanded')).toBeNull()
    expect(container.querySelector('.cq-card .cq-idle')).not.toBeNull()
  })

  // AC #5: the enlarged state never persists — a fresh Landing mount renders
  // the standard inline card.
  it('a fresh Landing visit renders the standard-size card', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.querySelector('.cq-card')).not.toBeNull()
    expect(container.querySelector('.cq-card--expanded')).toBeNull()
  })

  // AC #1/#3: the class toggle above is only meaningful if the CSS actually
  // pins the expanded card to ≥90% of the viewport and suppresses the hover
  // lift — jsdom does no layout, so assert the rules exist (tokens.test.ts
  // readFileSync precedent). inset: 5vh 5vw = exactly 90vw × 90vh at any
  // viewport, including the AC's 1280×800 and 375×667.
  it('Landing.css pins the expanded card to 90% of the viewport with a no-flicker hover', () => {
    expect(landingCss).toMatch(/\.cq-card--expanded\s*\{[^}]*inset:\s*5vh 5vw/)
    // Tall result-phase content must scroll inside the card (375×667 AC) —
    // overflow-y: auto absorbs it, overflow-x stays hidden from .cq-card.
    expect(landingCss).toMatch(/\.cq-card--expanded\s*\{[^}]*overflow-y:\s*auto/)
    expect(landingCss).toMatch(/\.cq-card--expanded:hover\s*\{[^}]*transform:\s*none/)
    // A transformed .rise ancestor would become the containing block for the
    // fixed card — the revealed transform is identity, so dropping it while
    // expanded is a visual no-op that keeps the card viewport-anchored.
    // transition: none is load-bearing: .rise transitions transform over
    // 480ms, and any interpolated non-`none` value would keep it the
    // containing block, anchoring the card to the hero cell before snapping.
    expect(landingCss).toMatch(/\.rise:has\(\.cq-card--expanded\)\s*\{[^}]*transform:\s*none/)
    expect(landingCss).toMatch(/\.rise:has\(\.cq-card--expanded\)\s*\{[^}]*transition:\s*none/)
  })
})

// ---- CYJ-47: end-game-early button with confirmation ----

describe('Char Quest end-game-early (CYJ-47)', () => {
  const CYJ47_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Signed-in rounds play exactly these rows (CYJ-43 wiring), so question
  // identity and progress are deterministic across tests.
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
  ]

  function findButton(container: HTMLElement, label: string) {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  function signedInFetchStub() {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: CYJ47_USER }), { status: 200 }),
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
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  async function startGuestRound(container: HTMLElement) {
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  async function startSignedInRound() {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    return { container, fetchSpy }
  }

  // Clicks the correct option for the currently shown API-row question.
  function correctOption(container: HTMLElement, pinyin: string) {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('.cq-option')).find(
      (b) => b.textContent === pinyin,
    )!
  }

  // AC #1/#6: the button is a plain in-flow control inside the expanded
  // card's question view; idle and the result screen don't have it.
  it('End Game renders in-flow during play and is absent from idle and the result screen', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    expect(findButton(container, 'End Game')).toBeUndefined()

    await startGuestRound(container)
    const expanded = container.querySelector('.cq-card.cq-card--expanded')
    expect(expanded).not.toBeNull()
    const endGame = findButton(container, 'End Game')
    expect(endGame).toBeDefined()
    expect(expanded!.querySelector('.cq-controls')!.contains(endGame!)).toBe(true)

    vi.useFakeTimers()
    try {
      for (let i = 0; i < QUESTIONS_PER_ROUND; i++) {
        const char = container.querySelector('.cq-char')?.textContent
        const card = CHAR_CARDS.find((c) => c.char === char)!
        const correct = Array.from(
          container.querySelectorAll<HTMLButtonElement>('.cq-option'),
        ).find((b) => b.textContent === card.pinyin)
        await act(async () => {
          correct!.click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    // The result screen keeps its existing actions and gains no End Game.
    expect(container.querySelector('.cq-result')).not.toBeNull()
    expect(findButton(container, 'Play again')).toBeDefined()
    expect(findButton(container, 'Return to Game Plaza')).toBeDefined()
    expect(findButton(container, 'End Game')).toBeUndefined()
  })

  // AC #2: the dialog opens over the question; a pick made just before
  // opening must NOT advance the quiz while the dialog is up.
  it('opening the dialog freezes the round — the pending advance does not fire while it is open', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!

    vi.useFakeTimers()
    try {
      const card = CHAR_CARDS.find((c) => c.char === firstChar)!
      const correct = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.cq-option'),
      ).find((b) => b.textContent === card.pinyin)
      await act(async () => {
        correct!.click() // schedules the 950ms advance
        findButton(container, 'End Game')!.click() // dialog opens inside the window
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()

      await act(async () => {
        vi.advanceTimersByTime(2000) // well past ADVANCE_MS
      })

      expect(container.querySelector('.cq-char')?.textContent).toBe(firstChar)
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #3: cancel dismisses the dialog and the round resumes — same question,
  // picked feedback and score intact, then advancing normally.
  it('cancel closes the dialog and resumes the same question with progress intact', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!

    vi.useFakeTimers()
    try {
      const card = CHAR_CARDS.find((c) => c.char === firstChar)!
      const correct = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.cq-option'),
      ).find((b) => b.textContent === card.pinyin)
      await act(async () => {
        correct!.click()
        findButton(container, 'End Game')!.click()
      })

      await act(async () => {
        findButton(container, 'Keep playing')!.click()
      })

      expect(container.querySelector('[role="dialog"]')).toBeNull()
      expect(container.querySelector('.cq-char')?.textContent).toBe(firstChar)
      expect(container.querySelector('.cq-ok')).not.toBeNull() // correct-pick feedback intact
      expect(
        container.querySelector('.game-chip[aria-label^="Score"] .mono')?.textContent,
      ).toBe(String(POINTS_CORRECT))

      // The re-armed advance continues the round normally.
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
      expect(container.querySelector('.cq-char')?.textContent).not.toBe(firstChar)
      expect(container.querySelector('.cq-ok')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #4/#5: confirm exits to the idle, non-enlarged card and NEVER saves —
  // even when the dialog froze the final question's advance, which would
  // otherwise land on the result phase and fire the CYJ-44 save.
  it('confirm ends the quest: idle non-expanded card, no result-save, no late advance', async () => {
    const { container, fetchSpy } = await startSignedInRound()
    expect(container.querySelector('.cq-char')?.textContent).toBe('甲')

    vi.useFakeTimers()
    try {
      for (const row of API_ROWS.slice(0, 3)) {
        await act(async () => {
          correctOption(container, row.pinyin[0]).click()
          vi.advanceTimersByTime(1000)
        })
      }
      await act(async () => {
        correctOption(container, API_ROWS[3].pinyin[0]).click() // last question
        findButton(container, 'End Game')!.click()
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()

      await act(async () => {
        findButton(container, 'End game')!.click()
        vi.advanceTimersByTime(2000)
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(container.querySelector('.cq-card--expanded')).toBeNull()
    expect(container.querySelector('.cq-card .cq-idle')).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('.cq-result')).toBeNull()
    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
  })

  // AC #7: a full completion still triggers the existing save-once flow.
  it('completing all questions still saves exactly once; the result screen has no End Game button', async () => {
    const { container, fetchSpy } = await startSignedInRound()

    vi.useFakeTimers()
    try {
      for (const row of API_ROWS) {
        await act(async () => {
          correctOption(container, row.pinyin[0]).click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(container.querySelector('.cq-result')).not.toBeNull()
    expect(resultCallsOf(fetchSpy)).toHaveLength(1)
    expect(findButton(container, 'End Game')).toBeUndefined()
  })
})

// ---- CYJ-48: wrong answers hold for review; advance only on explicit Next ----

describe('Char Quest wrong-answer review (CYJ-48)', () => {
  const CYJ48_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Signed-in rounds play exactly these rows (CYJ-43 wiring), so question
  // identity and progress are deterministic across tests.
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
  ]

  function findButton(container: HTMLElement, label: string) {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  function signedInFetchStub() {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: CYJ48_USER }), { status: 200 }),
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
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  async function startGuestRound(container: HTMLElement) {
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  async function startSignedInRound() {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    return { container, fetchSpy }
  }

  // Clicks the correct option for the currently shown API-row question.
  function correctOption(container: HTMLElement, pinyin: string) {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('.cq-option')).find(
      (b) => b.textContent === pinyin,
    )!
  }

  // Any visible option that is NOT the correct pinyin for the shown question.
  function wrongOption(container: HTMLElement, correctPinyin: string) {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('.cq-option')).find(
      (b) => b.textContent !== correctPinyin,
    )!
  }

  // Guest-deck correct pinyin for the currently shown question.
  function shownCard(container: HTMLElement) {
    const char = container.querySelector('.cq-char')!.textContent!
    return CHAR_CARDS.find((c) => c.char === char)!
  }

  // AC #1/#2: a wrong pick holds the question on screen — the timer alone
  // never advances out of it — and the review state reuses today's feedback
  // (the .cq-bad "Answer: …" line) with a Next control.
  it('wrong pick holds the question past the advance window and shows the review state', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!
    const card = shownCard(container)

    vi.useFakeTimers()
    try {
      await act(async () => {
        wrongOption(container, card.pinyin).click()
      })

      await act(async () => {
        vi.advanceTimersByTime(2000) // well past ADVANCE_MS — no auto-advance
      })

      expect(container.querySelector('.cq-char')?.textContent).toBe(firstChar)
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
      // Same wrong-answer feedback the quiz shows today — no new reveal UI.
      const bad = container.querySelector('.cq-bad')
      expect(bad?.textContent).toBe(`Answer: ${firstChar} (${card.pinyin})`)
      expect(container.querySelector('.cq-ok')).toBeNull()
      expect(findButton(container, 'Next')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #3: Next advances exactly one question — a same-tick second click on
  // the (already consumed) control must not skip ahead.
  it('Next advances exactly one question; a same-tick repeat click does not skip', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!

    vi.useFakeTimers()
    try {
      await act(async () => {
        wrongOption(container, shownCard(container).pinyin).click()
      })
      const nextBtn = findButton(container, 'Next')!

      await act(async () => {
        nextBtn.click()
        nextBtn.click() // same tick: the control is spent after the first click
      })

      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
      expect(container.querySelector('.cq-char')?.textContent).not.toBe(firstChar)
      expect(findButton(container, 'Next')).toBeUndefined()
      expect(container.querySelector('.cq-bad')).toBeNull()

      // The fresh question has no stray timer — it must wait for a pick.
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #4: a correct pick still auto-advances on the existing timer and never
  // shows the Next control.
  it('correct pick auto-advances with no Next control', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!

    vi.useFakeTimers()
    try {
      await act(async () => {
        correctOption(container, shownCard(container).pinyin).click()
      })
      expect(findButton(container, 'Next')).toBeUndefined()

      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
      expect(container.querySelector('.cq-char')?.textContent).not.toBe(firstChar)
      expect(findButton(container, 'Next')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #5: a wrong final answer also holds for review; Next from it navigates
  // to the result screen.
  it('wrong final answer holds for review; Next navigates to the result screen', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)

    vi.useFakeTimers()
    try {
      for (let i = 0; i < QUESTIONS_PER_ROUND - 1; i++) {
        await act(async () => {
          correctOption(container, shownCard(container).pinyin).click()
          vi.advanceTimersByTime(1000)
        })
      }
      // Final question, answered wrong: review state, no auto-advance.
      const lastChar = container.querySelector('.cq-char')!.textContent!
      await act(async () => {
        wrongOption(container, shownCard(container).pinyin).click()
        vi.advanceTimersByTime(2000)
      })
      expect(container.querySelector('.cq-char')?.textContent).toBe(lastChar)
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe(
        `${QUESTIONS_PER_ROUND}/${QUESTIONS_PER_ROUND}`,
      )
      expect(container.querySelector('.cq-result')).toBeNull()

      await act(async () => {
        findButton(container, 'Next')!.click()
      })
      expect(container.querySelector('.cq-result')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // AC #6/#7: the wrong answer is recorded as 'n' and exactly one result-save
  // fires — repeated Next clicks cannot double-send.
  it('signed-in wrong final answer saves once with the character mapped to n', async () => {
    const { container, fetchSpy } = await startSignedInRound()
    expect(container.querySelector('.cq-char')?.textContent).toBe('甲')

    vi.useFakeTimers()
    try {
      for (const row of API_ROWS.slice(0, 3)) {
        await act(async () => {
          correctOption(container, row.pinyin[0]).click()
          vi.advanceTimersByTime(1000)
        })
      }
      // Last question wrong: review state shows End Game (CYJ-47) and Next.
      await act(async () => {
        wrongOption(container, API_ROWS[3].pinyin[0]).click()
      })
      expect(container.querySelector('.cq-bad')).not.toBeNull()
      expect(findButton(container, 'End Game')).toBeDefined()
      expect(findButton(container, 'Next')).toBeDefined()

      const nextBtn = findButton(container, 'Next')!
      await act(async () => {
        nextBtn.click()
        nextBtn.click() // same tick — still exactly one save
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(container.querySelector('.cq-result')).not.toBeNull()
    const saveCalls = resultCallsOf(fetchSpy)
    expect(saveCalls).toHaveLength(1)
    const [, init] = saveCalls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.score).toBe('3/4')
    expect(body.result).toEqual({ 甲: 'y', 乙: 'y', 丙: 'y', 丁: 'n' })
  })

  // AC #7 (CYJ-47 regression): cancelling the End Game dialog during review
  // must NOT re-arm an advance — the review state has no timer to restore.
  it('cancelling End Game during review keeps the held question — no timer fires', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)
    const firstChar = container.querySelector('.cq-char')!.textContent!

    vi.useFakeTimers()
    try {
      await act(async () => {
        wrongOption(container, shownCard(container).pinyin).click()
        findButton(container, 'End Game')!.click()
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()

      await act(async () => {
        findButton(container, 'Keep playing')!.click()
      })
      expect(container.querySelector('[role="dialog"]')).toBeNull()

      // Still in review after the full advance window — no re-armed timer.
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
      expect(container.querySelector('.cq-char')?.textContent).toBe(firstChar)
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
      expect(findButton(container, 'Next')).toBeDefined()

      // Next still works after the dialog round-trip.
      await act(async () => {
        findButton(container, 'Next')!.click()
      })
      expect(container.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---- CYJ-49: Pinyin Quest — the pinyin → character game in the Game Plaza ----
// Always-on as of CYJ-50: no feature flag gates the quiz, so these tests run
// against a plain '/' URL (signed-out and signed-in alike).

// ---- CYJ-76: Quest Han characters render in the Song (宋体) stack ----
// One quiz component renders Han characters in BOTH directions: Char Quest's
// prompt and Pinyin Quest's options. Romanization (Char Quest options, Pinyin
// Quest prompt) keeps its pre-existing stacks — so the Song switch is
// direction-conditional via modifier classes. jsdom applies no stylesheets,
// so resolution is asserted two ways: behavior (the modifier rides only on
// Han content) and CSS source (each class's font-family — the read-the-CSS
// idiom of CYJ-46/IdiomTile.test.tsx).

describe('Quest Han characters use the Song stack (CYJ-76)', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  /** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
  function decl(selector: string, prop: string): string | undefined {
    // [^\{]* tolerates a combined selector list (e.g. ".a,\n.b {") — it
    // stops at the rule's opening brace. The leading [\s,] guards against
    // prefix matches on longer class names (.cq-options, .cq-option--han).
    const block = landingCss.match(new RegExp(`${selector}[\\s,][^\\{]*\\{([^}]*)\\}`))?.[1] ?? ''
    return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  }

  // AC #2: the modifier classes resolve to the Song-led --font-idiom token.
  it('.cq-char--han and .cq-option--han resolve to var(--font-idiom) in Landing.css', () => {
    expect(decl('\\.miaoyu \\.cq-char--han', 'font-family')).toBe('var(--font-idiom)')
    expect(decl('\\.miaoyu \\.cq-option--han', 'font-family')).toBe('var(--font-idiom)')
  })

  // AC #3 regression lock: romanization's classes keep their old stacks.
  it('plain .cq-char/.cq-option keep their pre-existing stacks (no Song leak)', () => {
    expect(decl('\\.miaoyu \\.cq-option', 'font-family')).toBe(
      "'Space Mono', 'Noto Sans SC', monospace",
    )
    // .cq-char sets no font-family of its own — the pinyin prompt branch
    // inherits --font-display untouched.
    const charBlock = landingCss.match(/\.miaoyu \.cq-char\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(charBlock).not.toContain('font-family')
  })

  // Behavior: the modifier rides only on Han content, in both directions.
  const USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Characters deliberately NOT in CHAR_CARDS (same discipline as CYJ-43/49).
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
  ]
  const EXTRA_PQ_ROWS = [
    { character: '戊', pinyin: ['wù'], complexity: 1 },
    { character: '己', pinyin: ['jǐ'], complexity: 1 },
    { character: '庚', pinyin: ['gēng'], complexity: 1 },
    { character: '辛', pinyin: ['xīn'], complexity: 1 },
    { character: '壬', pinyin: ['rén'], complexity: 1 },
    { character: '癸', pinyin: ['guǐ'], complexity: 1 },
  ]
  // The round deck's romanized readings, for tying Han options to the prompt
  // (signed-in autoStart rounds deal the API deck — CYJ-49 AC #4).
  const readingOf = new Map([...API_ROWS, ...EXTRA_PQ_ROWS].map((r) => [r.character, r.pinyin[0]]))

  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const plaza = (container: HTMLElement) => container.querySelector('#games')!
  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!
  const questCard = (container: HTMLElement) => plaza(container).querySelector('.cq-card')

  async function clickPlazaPlay(container: HTMLElement, name: string) {
    const play = findButton(gameCard(container, name), 'Play')
    expect(play).toBeDefined()
    await act(async () => {
      play!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  function signedInFetchStub() {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: USER }), { status: 200 }))
      }
      if (url.includes('/char-quest/next-set')) {
        // CYJ-94: Pinyin Quest rounds require 10 rows; Char Quest still uses
        // the first 4. The extra rows carry distinct readings so both
        // directions keep 4 unambiguous options on every question.
        const rows = url.includes('game=pinyin_quest') ? [...API_ROWS, ...EXTRA_PQ_ROWS] : API_ROWS
        return Promise.resolve(
          new Response(
            JSON.stringify({ characters: rows, based_on_sessions: [], fallback: false }),
            { status: 200 },
          ),
        )
      }
      if (url.includes('/char-quest/result')) {
        return Promise.resolve(new Response('{"sessionId":"s1"}', { status: 201 }))
      }
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  // Char Quest (char-to-pinyin): the Han prompt takes the Song modifier; the
  // pinyin romanization options do not.
  it('Char Quest: Han prompt carries cq-char--han, pinyin options stay plain (AC #2/#3)', async () => {
    vi.stubGlobal('fetch', signedInFetchStub())
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container, 'Char Quest')

    const prompt = questCard(container)!.querySelector('.cq-char')!
    expect(prompt.textContent, 'Char Quest prompt must be a Han character').toMatch(
      /^\p{Script=Han}$/u,
    )
    expect(prompt.classList.contains('cq-char--han')).toBe(true)
    const options = questCard(container)!.querySelectorAll('.cq-option')
    expect(options.length).toBe(4)
    for (const option of options) {
      expect(option.classList.contains('cq-option--han')).toBe(false)
    }
  })

  // Pinyin Quest (pinyin-to-char): the romanization prompt stays plain; the
  // Han-character options take the Song modifier.
  it('Pinyin Quest: pinyin prompt stays plain, Han options carry cq-option--han (AC #2/#3)', async () => {
    vi.stubGlobal('fetch', signedInFetchStub())
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container, 'Pinyin Quest')

    const card = questCard(container)!
    const prompt = card.querySelector('.cq-char')!
    const promptText = prompt.textContent!
    expect(prompt.classList.contains('cq-char--han')).toBe(false)
    const options = Array.from(card.querySelectorAll('.cq-option'))
    expect(options.length).toBe(4)
    for (const option of options) {
      expect(option.classList.contains('cq-option--han')).toBe(true)
      // The options really are the Han content: single CJK codepoints dealt
      // from the round deck, exactly one reading matching the romanized prompt.
      const text = option.textContent!
      expect(text, `option ${text} must be Han`).toMatch(/^\p{Script=Han}$/u)
      expect(readingOf.has(text), `option ${text} must come from the round deck`).toBe(true)
    }
    expect(
      options.filter((o) => readingOf.get(o.textContent!) === promptText),
    ).toHaveLength(1)
  })
})

describe('Pinyin Quest (CYJ-49)', () => {
  const CYJ49_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Characters deliberately NOT in CHAR_CARDS (same discipline as CYJ-43).
  // CYJ-94: Pinyin Quest rounds are 10 questions, so the signed-in fixture
  // carries 10 distinct characters with distinct readings.
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
    { character: '戊', pinyin: ['wù'], complexity: 1 },
    { character: '己', pinyin: ['jǐ'], complexity: 1 },
    { character: '庚', pinyin: ['gēng'], complexity: 1 },
    { character: '辛', pinyin: ['xīn'], complexity: 1 },
    { character: '壬', pinyin: ['rén'], complexity: 1 },
    { character: '癸', pinyin: ['guǐ'], complexity: 1 },
  ]
  const pinyinOf = new Map(CHAR_CARDS.map((c) => [c.char, c.pinyin]))

  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const plaza = (container: HTMLElement) => container.querySelector('#games')!

  // A single plaza game card located by its name line (CYJ-51: two cards now
  // render a Play button, so Play lookups must be scoped to one card).
  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const plazaQuestCard = (container: HTMLElement) => plaza(container).querySelector('.cq-card')

  const nextSetCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/next-set'))

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  function signedInFetchStub() {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: CYJ49_USER }), { status: 200 }),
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
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  // Clicks the Pinyin Quest card's Play control and waits for the quiz to mount.
  async function clickPlazaPlay(container: HTMLElement) {
    const play = findButton(gameCard(container, 'Pinyin Quest'), 'Play')
    expect(play).toBeDefined()
    await act(async () => {
      play!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // The correct option for the currently shown guest-deck question: the only
  // option character whose reading matches the pinyin prompt.
  function guestCorrectOption(container: HTMLElement) {
    const prompt = plazaQuestCard(container)!.querySelector('.cq-char')!.textContent!
    return Array.from(
      plazaQuestCard(container)!.querySelectorAll<HTMLButtonElement>('.cq-option'),
    ).find((b) => pinyinOf.get(b.textContent ?? '') === prompt)!
  }

  function guestWrongOption(container: HTMLElement) {
    const prompt = plazaQuestCard(container)!.querySelector('.cq-char')!.textContent!
    return Array.from(
      plazaQuestCard(container)!.querySelectorAll<HTMLButtonElement>('.cq-option'),
    ).find((b) => pinyinOf.get(b.textContent ?? '') !== prompt)!
  }

  // AC #1: the entry renders unconditionally — no flag gate.
  it('renders the Pinyin Quest entry by default, without any flag', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const entry = Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.textContent?.includes('Pinyin Quest'),
    )
    expect(entry).toBeDefined()
    expect(entry!.textContent).toContain('拼音识字')
    expect(findButton(entry!, 'Play')).toBeDefined()
  })

  it('the plaza renders a separately labeled, playable Pinyin Quest entry', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const entry = Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.textContent?.includes('Pinyin Quest'),
    )
    expect(entry).toBeDefined()
    expect(entry!.textContent).toContain('拼音识字')
    expect(findButton(entry!, 'Play')).toBeDefined()
    // The pre-existing entries: Idiom Chain stays last; the Char Quest card
    // is now playable too (CYJ-51) — Live chip, Play CTA, no Notify me.
    const names = Array.from(plaza(container).querySelectorAll('.lz-game-name')).map(
      (n) => n.textContent,
    )
    expect(names[names.length - 1]).toContain('Idiom Chain')
    const charQuestCard = gameCard(container, 'Char Quest')
    expect(charQuestCard.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(charQuestCard, 'Play')).toBeDefined()
    expect(findButton(charQuestCard, 'Notify me')).toBeUndefined()
  })

  // Session gating: Play stays disabled until the session check resolves, so
  // a signed-in user is never mis-routed to the guest deck.
  it('Play is disabled while the session check is in flight', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        )
      }),
    )
    const container = await renderLanding('/')
    await flushMicrotasks()

    const play = findButton(plaza(container), 'Play')
    expect(play).toBeDefined()
    expect(play!.disabled).toBe(true)
  })

  // AC #1/#2: the entry launches the reverse quiz in the enlarged play area —
  // pinyin prompt, character options, exactly one correct answer.
  it('guest Play launches the reverse quiz: enlarged card, pinyin prompt, character options, one correct answer', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)

    const card = plazaQuestCard(container)!
    expect(card.classList.contains('cq-card--expanded')).toBe(true)
    expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
    const prompt = card.querySelector('.cq-char')!.textContent!
    // The prompt is a pinyin reading, not a character.
    expect([...pinyinOf.values()]).toContain(prompt)
    const options = Array.from(card.querySelectorAll('.cq-option')).map((b) => b.textContent!)
    expect(options).toHaveLength(4)
    for (const opt of options) expect(pinyinOf.has(opt)).toBe(true)
    expect(options.filter((o) => pinyinOf.get(o) === prompt)).toHaveLength(1)
    // The hero quiz stays idle and untouched.
    expect(container.querySelector('#play .cq-card--expanded')).toBeNull()
    expect(container.querySelector('#play .cq-idle')).not.toBeNull()
  })

  // AC #2/#3: correct picks auto-advance; a wrong pick holds with the same
  // feedback UI and moves on only via Next.
  it('correct pick auto-advances; wrong pick holds with Answer feedback and advances only on Next', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)
    const card = plazaQuestCard(container)!

    vi.useFakeTimers()
    try {
      // Q1 correct: auto-advance, no Next control.
      await act(async () => {
        guestCorrectOption(container).click()
      })
      expect(findButton(card, 'Next')).toBeUndefined()
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')

      // Q2 wrong: holds past the advance window with the shared feedback UI.
      const firstPrompt = card.querySelector('.cq-char')!.textContent!
      await act(async () => {
        guestWrongOption(container).click()
        vi.advanceTimersByTime(2000)
      })
      expect(card.querySelector('.cq-char')?.textContent).toBe(firstPrompt)
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
      const correctChar = Array.from(
        card.querySelectorAll<HTMLButtonElement>('.cq-option'),
      ).find((b) => pinyinOf.get(b.textContent ?? '') === firstPrompt)!.textContent
      expect(card.querySelector('.cq-bad')?.textContent).toBe(
        `Answer: ${correctChar} (${firstPrompt})`,
      )

      await act(async () => {
        findButton(card, 'Next')!.click()
      })
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('3/10')
    } finally {
      vi.useRealTimers()
    }
  })

  it('CYJ-107 AC #6: signed-out Pinyin Quest and Character Quest draw random local CHAR_CARDS questions with zero /next-set or /result calls', async () => {
    const fetchSpy = defaultFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    for (const questName of ['Pinyin Quest', 'Char Quest'] as const) {
      const answerChars: string[] = []
      await act(async () => {
        findButton(gameCard(container, questName), 'Play')!.click()
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
      vi.useFakeTimers()
      try {
        for (let i = 0; i < 10; i++) {
          const prompt = container.querySelector('.cq-card--expanded .cq-char')?.textContent
          expect(prompt).toBeTruthy()
          let answerChar: string
          if (questName === 'Pinyin Quest') {
            expect([...pinyinOf.values()]).toContain(prompt)
            answerChar = guestCorrectOption(container).textContent!
          } else {
            expect(CHAR_CARDS.map((c) => c.char)).toContain(prompt)
            answerChar = prompt!
          }
          answerChars.push(answerChar)
          await act(async () => {
            if (questName === 'Pinyin Quest') guestCorrectOption(container).click()
            else {
              const target = CHAR_CARDS.find((c) => c.char === prompt)!.pinyin
              Array.from(container.querySelectorAll<HTMLButtonElement>('.cq-card--expanded .cq-option'))
                .find((b) => b.textContent === target)!.click()
            }
            vi.advanceTimersByTime(1000)
          })
        }
      } finally {
        vi.useRealTimers()
      }
      await flushMicrotasks()
      expect(answerChars).toHaveLength(10)
      expect(new Set(answerChars).size).toBe(10)
      await act(async () => {
        findButton(container, 'Return to Game Plaza')!.click()
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
    }

    expect(nextSetCallsOf(fetchSpy)).toHaveLength(0)
    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
  })

  // AC #4/#5/#6: a completed guest round shows the result in the enlarged
  // card, saves nothing, tracks its own best score, and Return to Game Plaza
  // restores the original non-enlarged Landing layout.
  it('guest completion: result in the enlarged card, no save call, own best key; Return to Game Plaza restores the layout', async () => {
    const fetchSpy = defaultFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)

    vi.useFakeTimers()
    try {
      for (let i = 0; i < 10; i++) {
        await act(async () => {
          guestCorrectOption(container).click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    const card = plazaQuestCard(container)!
    expect(card.classList.contains('cq-card--expanded')).toBe(true)
    expect(card.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    expect(card.querySelector('.lz-modal-den')?.textContent).toBe('/100')
    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
    // Per-direction best score: the reverse game never touches the hero key.
    expect(localStorage.getItem('miaoyu-pinyinquest-best')).toBe(String(10 * POINTS_CORRECT))
    expect(localStorage.getItem('miaoyu-charquest-best')).toBeNull()

    await act(async () => {
      findButton(card, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('.cq-card--expanded')).toBeNull()
    expect(plazaQuestCard(container)!.querySelector('.cq-idle')).not.toBeNull()
  })

  // AC #6/#7/#8: the signed-in round is fetched scoped to pinyin_quest and
  // completion saves under the new enum value.
  it('signed-in round fetches next-set with game=pinyin_quest and saves game_type pinyin_quest', async () => {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)

    const [requestUrl] = nextSetCallsOf(fetchSpy)[0] as unknown as [string]
    expect(requestUrl).toBe('https://fn.example/char-quest/next-set?size=10&game=pinyin_quest')

    const card = plazaQuestCard(container)!
    vi.useFakeTimers()
    try {
      for (const row of API_ROWS) {
        expect(card.querySelector('.cq-char')?.textContent).toBe(row.pinyin[0])
        const options = Array.from(card.querySelectorAll('.cq-option')).map((b) => b.textContent)
        expect(options).toContain(row.character)
        await act(async () => {
          Array.from(card.querySelectorAll<HTMLButtonElement>('.cq-option'))
            .find((b) => b.textContent === row.character)!
            .click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(card.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    expect(card.querySelector('.lz-modal-den')?.textContent).toBe('/100')
    const saveCalls = resultCallsOf(fetchSpy)
    expect(saveCalls).toHaveLength(1)
    const [, init] = saveCalls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.game_type).toBe('pinyin_quest')
    expect(body.score).toBe('10/10')
    expect(body.result).toEqual(Object.fromEntries(API_ROWS.map((r) => [r.character, 'y'])))
    expect(parseResultBody(body).ok).toBe(true)
  })

  // CYJ-94 AC #6: a short (<10) 200 set or a 503 generation failure never
  // starts a short attempt — the quiz shows role="alert" with Retry instead.
  it('signed-in Pinyin Quest shows role="alert" error with Retry and never renders playing options on a short set or 503', async () => {
    for (const response of [
      new Response(JSON.stringify({ characters: API_ROWS.slice(0, 4), based_on_sessions: [], fallback: false }), { status: 200 }),
      new Response(JSON.stringify({ error: 'question generation failed' }), { status: 503 }),
    ]) {
      const fetchSpy = vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) {
          return Promise.resolve(new Response(JSON.stringify({ user: CYJ49_USER }), { status: 200 }))
        }
        if (url.includes('/char-quest/next-set')) return Promise.resolve(response.clone())
        return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
      })
      vi.stubGlobal('fetch', fetchSpy)
      const container = await renderLanding('/')
      await flushMicrotasks()
      await clickPlazaPlay(container)

      const card = plazaQuestCard(container)!
      expect(card.querySelector('[role="alert"]')).not.toBeNull()
      expect(card.querySelector('.cq-options')).toBeNull()
      expect(findButton(card, 'Retry')).toBeDefined()
      expect(resultCallsOf(fetchSpy)).toHaveLength(0)
    }
  })

  // AC #5: confirmed end-early fires no result-save call and exits the
  // enlarged layout back to the Landing page.
  it('confirmed end-early fires no save call and exits to the non-enlarged layout', async () => {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)
    const card = plazaQuestCard(container)!

    vi.useFakeTimers()
    try {
      await act(async () => {
        Array.from(card.querySelectorAll<HTMLButtonElement>('.cq-option'))
          .find((b) => b.textContent === API_ROWS[0].character)!
          .click()
        vi.advanceTimersByTime(1000)
      })
      await act(async () => {
        findButton(card, 'End Game')!.click()
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
      await act(async () => {
        findButton(container, 'End game')!.click()
        vi.advanceTimersByTime(2000)
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
    expect(container.querySelector('.cq-card--expanded')).toBeNull()
    expect(container.querySelector('.cq-result')).toBeNull()
    expect(plazaQuestCard(container)!.querySelector('.cq-idle')).not.toBeNull()
  })

  // CYJ-52 AC #1: after a confirmed early end, Play starts a fresh round —
  // question 1 of N with selectable options, no page refresh needed.
  it('Play after a confirmed early end starts a fresh round — no refresh', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)

    vi.useFakeTimers()
    try {
      await act(async () => {
        guestCorrectOption(container).click()
        vi.advanceTimersByTime(1000)
      })
      await act(async () => {
        findButton(plazaQuestCard(container)!, 'End Game')!.click()
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
      await act(async () => {
        findButton(container, 'End game')!.click()
        vi.advanceTimersByTime(2000)
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    // The quiz collapsed back to its idle card…
    expect(plazaQuestCard(container)!.querySelector('.cq-idle')).not.toBeNull()

    // …and Play starts a brand-new session on question 1 of N.
    await clickPlazaPlay(container)
    const freshCard = plazaQuestCard(container)!
    expect(freshCard.classList.contains('cq-card--expanded')).toBe(true)
    expect(freshCard.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
    expect(freshCard.querySelectorAll('.cq-option')).toHaveLength(4)
  })

  // CYJ-52 AC #2 + CYJ-45 regression: after completing a round and exiting
  // via Return to Game Plaza, Play fetches a fresh question set and starts a new
  // round; the completed session's single save is untouched.
  it('Play after Return to Game Plaza starts a fresh round with a fresh next-set fetch', async () => {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container)

    const card = plazaQuestCard(container)!
    vi.useFakeTimers()
    try {
      for (const row of API_ROWS) {
        await act(async () => {
          Array.from(card.querySelectorAll<HTMLButtonElement>('.cq-option'))
            .find((b) => b.textContent === row.character)!
            .click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()
    expect(card.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    expect(resultCallsOf(fetchSpy)).toHaveLength(1)

    await act(async () => {
      findButton(plazaQuestCard(container)!, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(plazaQuestCard(container)!.querySelector('.cq-idle')).not.toBeNull()

    await clickPlazaPlay(container)

    // A fresh question set was fetched for the new session…
    expect(nextSetCallsOf(fetchSpy)).toHaveLength(2)
    const freshCard = plazaQuestCard(container)!
    expect(freshCard.classList.contains('cq-card--expanded')).toBe(true)
    expect(freshCard.querySelector('.cq-char')?.textContent).toBe(API_ROWS[0].pinyin[0])
    expect(freshCard.querySelectorAll('.cq-option')).toHaveLength(4)
    // …and no save fired for the new in-progress session (CYJ-45/47 unchanged).
    expect(resultCallsOf(fetchSpy)).toHaveLength(1)
  })

  // CYJ-52 AC #3 + CYJ-47 regression: two consecutive open → end-early →
  // exit → Play cycles both succeed; abandoned rounds never save.
  it('two consecutive open → end-early → exit → Play cycles both succeed', async () => {
    const fetchSpy = defaultFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    for (let cycle = 0; cycle < 2; cycle++) {
      await clickPlazaPlay(container)
      const card = plazaQuestCard(container)!
      expect(card.classList.contains('cq-card--expanded')).toBe(true)
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
      expect(card.querySelectorAll('.cq-option')).toHaveLength(4)

      vi.useFakeTimers()
      try {
        await act(async () => {
          guestCorrectOption(container).click()
          vi.advanceTimersByTime(1000)
        })
        await act(async () => {
          findButton(plazaQuestCard(container)!, 'End Game')!.click()
        })
        await act(async () => {
          findButton(container, 'End game')!.click()
          vi.advanceTimersByTime(2000)
          for (let i = 0; i < 10; i++) await Promise.resolve()
        })
      } finally {
        vi.useRealTimers()
      }
      await flushMicrotasks()

      expect(plazaQuestCard(container)!.querySelector('.cq-idle')).not.toBeNull()
      // CYJ-47: an abandoned round never writes a game_results row.
      expect(resultCallsOf(fetchSpy)).toHaveLength(0)
    }
  })
})

// ---- CYJ-51: the Game Plaza Char Quest card launches the char → pinyin quiz ----
// The card's Play CTA mounts the same quiz the hero runs (default
// 'char-to-pinyin' direction, same next-set source, same 'char_quest' enum).

describe('Game Plaza Char Quest (CYJ-51)', () => {
  const CYJ51_USER = {
    id: 'u1',
    email: 'janedoe@example.com',
    display_name: 'Jane Doe',
    avatar_url: null,
  }
  // Characters deliberately NOT in CHAR_CARDS (same discipline as CYJ-43).
  const API_ROWS = [
    { character: '甲', pinyin: ['jiǎ'], complexity: 1 },
    { character: '乙', pinyin: ['yǐ'], complexity: 1 },
    { character: '丙', pinyin: ['bǐng'], complexity: 2 },
    { character: '丁', pinyin: ['dīng'], complexity: 2 },
  ]
  const allPinyin = CHAR_CARDS.map((c) => c.pinyin)

  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const plaza = (container: HTMLElement) => container.querySelector('#games')!

  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const plazaQuestCard = (container: HTMLElement) => plaza(container).querySelector('.cq-card')

  const nextSetCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/next-set'))

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  function signedInFetchStub() {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ user: CYJ51_USER }), { status: 200 }),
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
      return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))
    })
  }

  // Clicks the Char Quest card's Play control and waits for the quiz to mount.
  async function clickCharsPlay(container: HTMLElement) {
    const play = findButton(gameCard(container, 'Char Quest'), 'Play')
    expect(play).toBeDefined()
    await act(async () => {
      play!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // Guest-deck correct pinyin for the currently shown character prompt.
  function shownCharCard(container: HTMLElement) {
    const char = plazaQuestCard(container)!.querySelector('.cq-char')!.textContent!
    return CHAR_CARDS.find((c) => c.char === char)!
  }

  function wrongPinyinOption(container: HTMLElement) {
    const card = shownCharCard(container)
    return Array.from(
      plazaQuestCard(container)!.querySelectorAll<HTMLButtonElement>('.cq-option'),
    ).find((b) => b.textContent !== card.pinyin)!
  }

  // AC #3/#7: the card is playable — Live chip, Play CTA, no Notify me.
  // CYJ-106: 'soon' cards keep only their Coming soon chip (no Notify me).
  // CYJ-109: Reading Nook is live now too — Live chip + Play, no Notify me.
  it('renders the chars card with a Live chip and Play CTA — no Notify me', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const charsCard = gameCard(container, 'Char Quest')
    expect(charsCard.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(charsCard, 'Play')).toBeDefined()
    expect(findButton(charsCard, 'Notify me')).toBeUndefined()
    const readingCard = gameCard(container, 'Reading Nook')
    expect(readingCard.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(readingCard, 'Play')).toBeDefined()
    expect(findButton(readingCard, 'Notify me')).toBeUndefined()
  })

  // CYJ-60 AC #1 + CYJ-62 AC #2: the Pinyin Pop card is live without any
  // feature flag — Live chip, Play CTA (no Notify me) — and Play opens the
  // game in a modal in place, without navigating to the game's route.
  it('renders the Pinyin Pop card live and Play opens the modal without navigating', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const card = gameCard(container, 'Pinyin Pop')
    expect(card.querySelector('.game-chip')?.textContent).toBe('Live')
    const play = findButton(card, 'Play')
    expect(play).toBeDefined()
    expect(findButton(card, 'Notify me')).toBeUndefined()

    await act(async () => {
      play!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // No navigation: the URL stays on the landing page (AC #2).
    expect(container.querySelector('[data-testid="url-probe"]')!.textContent).toBe('/')
    // The game opens in the shared modal on the landing page.
    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    await flushMicrotasks()
    expect(dialog!.querySelector('.pp-target')).not.toBeNull()
    expect(dialog!.querySelectorAll('.pp-tile').length).toBeGreaterThan(0)
  })

  // AC #1/#7: Play mounts the char → pinyin quiz (the hero quiz's direction)
  // inside the plaza, in the CYJ-46 enlarged play area.
  it('Play launches the char → pinyin quiz: enlarged card, character prompt, pinyin options, one correct answer', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickCharsPlay(container)

    const card = plazaQuestCard(container)!
    expect(card.classList.contains('cq-card--expanded')).toBe(true)
    const prompt = card.querySelector('.cq-char')!.textContent!
    // The prompt is a character, not a pinyin reading.
    expect(CHAR_CARDS.map((c) => c.char)).toContain(prompt)
    expect(allPinyin).not.toContain(prompt)
    const options = Array.from(card.querySelectorAll('.cq-option')).map((b) => b.textContent!)
    expect(options).toHaveLength(4)
    for (const opt of options) expect(allPinyin).toContain(opt)
    expect(options.filter((o) => o === shownCharCard(container).pinyin)).toHaveLength(1)
    // The hero quiz stays idle and untouched.
    expect(container.querySelector('#play .cq-card--expanded')).toBeNull()
    expect(container.querySelector('#play .cq-idle')).not.toBeNull()
  })

  // AC #2: a signed-in round from the card fetches and saves under the
  // existing 'char_quest' enum — no new game_enum value.
  it('signed-in round fetches next-set with game=char_quest and saves game_type char_quest', async () => {
    const fetchSpy = signedInFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickCharsPlay(container)

    const [requestUrl] = nextSetCallsOf(fetchSpy)[0] as unknown as [string]
    expect(requestUrl).toBe('https://fn.example/char-quest/next-set?size=10&game=char_quest')

    const card = plazaQuestCard(container)!
    vi.useFakeTimers()
    try {
      for (const row of API_ROWS) {
        expect(card.querySelector('.cq-char')?.textContent).toBe(row.character)
        const options = Array.from(card.querySelectorAll('.cq-option')).map((b) => b.textContent)
        expect(options).toContain(row.pinyin[0])
        await act(async () => {
          Array.from(card.querySelectorAll<HTMLButtonElement>('.cq-option'))
            .find((b) => b.textContent === row.pinyin[0])!
            .click()
          vi.advanceTimersByTime(1000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    expect(card.querySelector('.cq-result')?.textContent).toContain('Round complete!')
    const saveCalls = resultCallsOf(fetchSpy)
    expect(saveCalls).toHaveLength(1)
    const [, init] = saveCalls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.game_type).toBe('char_quest')
    expect(body.score).toBe('4/4')
    expect(body.result).toEqual({ 甲: 'y', 乙: 'y', 丙: 'y', 丁: 'y' })
    expect(parseResultBody(body).ok).toBe(true)
  })

  // AC #4: the card-launched quiz retains the CYJ-47 End Game control and the
  // CYJ-48 wrong-answer hold with explicit Next.
  it('wrong answer holds for review with Next; End Game control is present', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickCharsPlay(container)
    const card = plazaQuestCard(container)!

    vi.useFakeTimers()
    try {
      await act(async () => {
        wrongPinyinOption(container).click()
        vi.advanceTimersByTime(2000)
      })
      // Held: same question, review feedback, Next is the only way forward.
      expect(card.querySelector('.cq-bad')).not.toBeNull()
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('1/10')
      expect(findButton(card, 'Next')).toBeDefined()
      expect(findButton(card, 'End Game')).toBeDefined()

      await act(async () => {
        findButton(card, 'Next')!.click()
      })
      expect(card.querySelector('.cq-chip-sun .mono')?.textContent).toBe('2/10')
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---- CYJ-61: Pinyin Pop opens in a landing-page modal; the route stays as a
// deep link. Mirroring AppRoutes, BOTH / and /games/pinyin-pop render Landing
// here (unlike the renderLanding harness above, which stubs the game route
// for the CYJ-60 navigation test).

describe('Pinyin Pop landing modal (CYJ-61)', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const dialogOf = (container: HTMLElement) => container.querySelector('[role="dialog"]')

  const urlOf = (container: HTMLElement) =>
    container.querySelector('[data-testid="url-probe"]')!.textContent!

  async function renderWithGameRoute(route: string): Promise<HTMLElement> {
    vi.stubGlobal('localStorage', memoryStorage())
    invalidateSessionCache()
    if (!(globalThis.fetch as unknown as { mock?: unknown }).mock) {
      vi.stubGlobal('fetch', defaultFetchStub())
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/" element={<><Landing /><UrlProbe /></>} />
            <Route path="/games/pinyin-pop" element={<><Landing /><UrlProbe /></>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    return container
  }

  async function clickPlay(container: HTMLElement) {
    const play = findButton(gameCard(container, 'Pinyin Pop'), 'Play')!
    await act(async () => {
      play.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // AC #1: Play opens the game in a modal on the landing page — the rendered
  // page is Landing either way (route-derived state), with the game inside
  // the shared Modal.
  it('Pinyin Pop Play opens the game in a modal on the landing page', async () => {
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)

    const dialog = dialogOf(container)
    expect(dialog).not.toBeNull()
    // The game itself: target prompt + tile grid (guest deck, zero network).
    await flushMicrotasks()
    expect(dialog!.querySelector('.pp-target')).not.toBeNull()
    expect(dialog!.querySelectorAll('.pp-tile').length).toBeGreaterThan(0)
    // The landing page is still rendered underneath the modal.
    expect(container.querySelector('#games')).not.toBeNull()
    expect(container.querySelector('.lz-plaza-head')).not.toBeNull()
  })

  // CYJ-71: accidental dismissal mid-run silently discards progress, so the
  // Pinyin Pop modal is dismissible only via the in-game End Game button — no
  // close control is rendered at all.
  it('the Pinyin Pop modal renders no close control', async () => {
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)
    const dialog = dialogOf(container)
    expect(dialog).not.toBeNull()

    expect(dialog!.querySelector('.modal-close')).toBeNull()
    expect(dialogOf(container)).not.toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  // CYJ-71: Escape no longer dismisses the Pinyin Pop modal.
  it('Escape leaves the Pinyin Pop modal open', async () => {
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)
    expect(dialogOf(container)).not.toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).not.toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  // CYJ-71: clicking the backdrop (outside the panel) no longer dismisses.
  it('clicking the modal backdrop leaves the Pinyin Pop modal open', async () => {
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)
    expect(dialogOf(container)).not.toBeNull()

    await act(async () => {
      container.querySelector<HTMLElement>('.modal-scrim')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).not.toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  // AC #4 + AC #5: a direct deep-link visit renders Landing with the modal
  // already open — the URL is the state, so a refresh restores it.
  it('deep link renders the landing page with the Pinyin Pop modal already open', async () => {
    const container = await renderWithGameRoute('/games/pinyin-pop')
    await flushMicrotasks()

    expect(urlOf(container)).toBe('/games/pinyin-pop')
    expect(dialogOf(container)).not.toBeNull()
    expect(container.querySelector('#games')).not.toBeNull()
  })

  // ---- CYJ-62: End Game + speaker icon inside the Pinyin Pop modal ----

  const resultCallsOf = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.filter(([url]) => String(url).includes('/char-quest/result'))

  interface UtteranceLike {
    text: string
    lang: string
    voice: unknown
  }

  function installSpeechMock() {
    const utterances: UtteranceLike[] = []
    const speak = vi.fn((u: UtteranceLike) => {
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
    return { speak, cancel, utterances }
  }

  // AC #3 + AC #4: End Game quits the run, closes the modal, returns to the
  // plain landing page — and persists nothing (the save effect only fires on
  // a natural finish, which End Game never reaches). CYJ-74: the tap opens
  // the two-step confirmation; its "End game" confirm actually quits.
  it('End Game quits the run, closes the modal, and saves nothing', async () => {
    const fetchSpy = defaultFetchStub()
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)
    expect(dialogOf(container)).not.toBeNull()

    await act(async () => {
      findButton(container, 'End Game')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // CYJ-74: the run is NOT over yet — the confirmation dialog is up and the
    // plaza modal is still open behind it.
    expect(findButton(container, 'End game')).toBeDefined()
    expect(dialogOf(container)).not.toBeNull()

    await act(async () => {
      findButton(container, 'End game')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
    expect(container.querySelector('#games')).not.toBeNull()
    expect(resultCallsOf(fetchSpy)).toHaveLength(0)
  })

  // AC #5: after End Game, Play again remounts a fresh run — full grid, zero
  // score, full hearts; no state leaks from the abandoned round.
  it('reopening Pinyin Pop after End Game starts a fresh run', async () => {
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)

    // Pop one matching tile so the abandoned round is visibly in progress.
    const target = container.querySelector('.pp-target-pinyin')!.textContent!.trim()
    const match = Array.from(container.querySelectorAll<HTMLButtonElement>('.pp-tile')).find(
      (t) => CHAR_CARDS.find((c) => c.char === t.textContent!.trim())!.pinyin === target,
    )!
    await act(async () => {
      match.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // CYJ-69: the matched tile stays on the board, green — 16 tiles, 1 green.
    expect(container.querySelectorAll('.pp-tile')).toHaveLength(16)
    expect(container.querySelectorAll('.pp-tile--matched')).toHaveLength(1)

    await act(async () => {
      findButton(container, 'End Game')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // CYJ-74: confirm the quit through the dialog ("End game").
    await act(async () => {
      findButton(container, 'End game')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()

    await clickPlay(container)
    await flushMicrotasks()
    expect(container.querySelectorAll('.pp-tile')).toHaveLength(16)
    expect(container.querySelector('[aria-label^="Score "]')?.getAttribute('aria-label')).toBe('Score 0')
    expect(container.querySelector('[aria-label^="Hearts "]')?.getAttribute('aria-label')).toBe('Hearts 3')
  })

  // AC #6 + AC #7 (CYJ-59 layout; CYJ-68 revision): the speaker icon shares
  // the target prompt's row, immediately to its right at all viewport widths;
  // clicking speaks the matching CHARACTER as a zh-CN utterance, and re-click
  // replays.
  it('speaker icon sits inline-right of the target prompt and speaks zh-CN', async () => {
    const speech = installSpeechMock()
    const container = await renderWithGameRoute('/')
    await flushMicrotasks()
    await clickPlay(container)

    const prompt = container.querySelector('.pp-target-pinyin')!
    const target = prompt.textContent!.trim()
    // The tile whose reading is the target — what the speaker now speaks.
    const tileButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.pp-tile'),
    ).find((t) => {
      const card = CHAR_CARDS.find((c) => c.char === t.textContent!.trim())
      if (!card) throw new Error(`No CHAR_CARDS entry for tile "${t.textContent}"`)
      return card.pinyin === target
    })
    if (!tileButton) throw new Error(`No tile matches target pinyin "${target}"`)
    const matchChar = tileButton.textContent!.trim()
    const button = container.querySelector<HTMLButtonElement>(
      'button.pp-speak[aria-label="Hear it pronounced"]',
    )!
    // Inline-right of the prompt: same row, immediately to its right.
    const row = prompt.parentElement!
    expect(row.classList.contains('pp-target-row')).toBe(true)
    expect(button.parentElement).toBe(row)
    expect(prompt.nextElementSibling).toBe(button)

    await act(async () => {
      button.click()
    })
    expect(speech.cancel).toHaveBeenCalledTimes(1)
    expect(speech.speak).toHaveBeenCalledTimes(1)
    expect(speech.utterances).toHaveLength(1)
    expect(speech.utterances[0].text).toBe(matchChar)
    expect(speech.utterances[0].text).not.toBe(target)
    expect(speech.utterances[0].lang).toBe('zh-CN')

    // Re-click cancels and re-speaks (replay).
    await act(async () => {
      button.click()
    })
    expect(speech.cancel).toHaveBeenCalledTimes(2)
    expect(speech.speak).toHaveBeenCalledTimes(2)
    expect(speech.utterances).toHaveLength(2)
  })
})

// ---- CYJ-95: Word Factory moves to the 4th plaza tile and opens a local
// Chinese-word mockup in the shared on-page modal (mirrors CYJ-61/62). ----

describe('CYJ-95 Game Plaza Word Factory', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const dialogOf = (container: HTMLElement) => container.querySelector('[role="dialog"]')

  const urlOf = (container: HTMLElement) =>
    container.querySelector('[data-testid="url-probe"]')!.textContent!

  async function renderWithWordFactoryRoute(route: string): Promise<HTMLElement> {
    vi.stubGlobal('localStorage', memoryStorage())
    invalidateSessionCache()
    if (!(globalThis.fetch as unknown as { mock?: unknown }).mock) {
      vi.stubGlobal('fetch', defaultFetchStub())
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/" element={<><Landing /><UrlProbe /></>} />
            <Route path="/games/word-factory" element={<><Landing /><UrlProbe /></>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    return container
  }

  async function clickWordFactoryPlay(container: HTMLElement) {
    const play = findButton(gameCard(container, 'Word Factory'), 'Play')!
    expect(play).toBeDefined()
    await act(async () => {
      play.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  it('AC #1: Word Factory is the 4th tile in DOM order; all other tiles keep their relative order', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const names = Array.from(
      container.querySelectorAll('.lz-plaza-grid > .lz-game-card .lz-game-name'),
    ).map((n) => n.firstChild?.textContent?.trim())
    expect(names).toEqual([
      'Char Quest',
      'Pinyin Quest',
      'Pinyin Pop',
      'Word Factory',
      'Dictation Pro',
      'Review Book',
      'Reading Nook',
      'Idiom Chain',
    ])
  })

  it('AC #2: Word Factory Play opens the locked game modal; End Game → confirm exits to /', async () => {
    // CYJ-128: Idiom Chain's click-through is asserted below and only exists
    // with the flag ON.
    configState.idiomChainEnabled = true
    const container = await renderWithWordFactoryRoute('/')
    await flushMicrotasks()

    const card = gameCard(container, 'Word Factory')
    expect(card.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(card, 'Notify me')).toBeUndefined()
    // Other cards' actions are untouched (AC #1).
    expect(findButton(gameCard(container, 'Char Quest'), 'Play')).toBeDefined()
    expect(findButton(gameCard(container, 'Pinyin Quest'), 'Play')).toBeDefined()
    expect(findButton(gameCard(container, 'Pinyin Pop'), 'Play')).toBeDefined()
    expect(findButton(gameCard(container, 'Dictation Pro'), 'Play')).toBeDefined()
    expect(gameCard(container, 'Reading Nook').querySelector('.game-chip')?.textContent).toBe(
      'Live',
    )
    expect(findButton(gameCard(container, 'Reading Nook'), 'Notify me')).toBeUndefined()
    expect(gameCard(container, 'Idiom Chain').querySelector('a[href="/idioms"]')).not.toBeNull()

    await clickWordFactoryPlay(container)
    expect(urlOf(container)).toBe('/')
    const dialog = dialogOf(container)!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.wf')).not.toBeNull()
    expect(WORD_FACTORY_DECK.map((item) => item.meaning)).toContain(
      dialog.querySelector('.wf-meaning strong')?.textContent?.trim(),
    )

    // CYJ-96: the outer game modal is locked — no ✕, and backdrop click does not dismiss it.
    expect(dialog.querySelector('.modal-close')).toBeNull()
    await act(async () => {
      container.querySelector<HTMLElement>('.modal-scrim')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).not.toBeNull()

    // CYJ-96: End Game opens the confirmation dialog; confirming closes the modal on /.
    await act(async () => {
      findButton(dialog, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    const dialogs = container.querySelectorAll<HTMLElement>('[role="dialog"]')
    expect(dialogs).toHaveLength(2)
    await act(async () => {
      findButton(dialogs[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('AC #2 deep link: /games/word-factory locks Escape/backdrop; End Game → Cancel resumes, confirm returns to /', async () => {
    const container = await renderWithWordFactoryRoute('/games/word-factory')
    await flushMicrotasks()
    expect(urlOf(container)).toBe('/games/word-factory')
    const outer = dialogOf(container)!
    expect(outer).not.toBeNull()
    expect(outer.querySelector('.wf')).not.toBeNull()
    expect(outer.querySelector('.modal-close')).toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).not.toBeNull()
    expect(urlOf(container)).toBe('/games/word-factory')

    await act(async () => {
      container.querySelector<HTMLElement>('.modal-scrim')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).not.toBeNull()
    expect(urlOf(container)).toBe('/games/word-factory')

    // End Game → Cancel closes only the confirmation dialog and keeps the run.
    await act(async () => {
      findButton(outer, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    let dialogs = container.querySelectorAll<HTMLElement>('[role="dialog"]')
    expect(dialogs).toHaveLength(2)
    await act(async () => {
      findButton(dialogs[1], 'Keep playing')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(container.querySelector('.wf-progress')?.textContent).toMatch(/Question 1 of 10/)
    expect(urlOf(container)).toBe('/games/word-factory')

    // End Game → confirm returns to the landing route.
    await act(async () => {
      findButton(outer, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    dialogs = container.querySelectorAll<HTMLElement>('[role="dialog"]')
    await act(async () => {
      findButton(dialogs[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('end-to-end plaza run: 10 questions → results → Return to Game Plaza closes the modal', async () => {
    const container = await renderWithWordFactoryRoute('/')
    await flushMicrotasks()
    await clickWordFactoryPlay(container)
    const dialog = dialogOf(container)!

    for (let q = 1; q <= 10; q++) {
      const meaning = dialog.querySelector('.wf-meaning strong')?.textContent?.trim()
      const entry = WORD_FACTORY_DECK.find((item) => item.meaning === meaning)!
      const remainder = Array.from(entry.word)[1]
      await act(async () => {
        Array.from(dialog.querySelectorAll<HTMLButtonElement>('.wf-candidate'))
          .find((b) => b.textContent?.trim() === remainder)!
          .click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      await act(async () => {
        findButton(dialog, 'Submit')!.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      await act(async () => {
        findButton(dialog, q < 10 ? 'Next question' : 'See results')!.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
    }

    expect(dialog.querySelector('.wf-results')?.textContent).toMatch(/10 of 10 correct/)
    await act(async () => {
      findButton(dialog, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('AC #2 session gating: Word Factory Play is disabled while the session check is in flight', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      }),
    )
    const container = await renderWithWordFactoryRoute('/')
    await flushMicrotasks()
    expect(findButton(gameCard(container, 'Word Factory'), 'Play')!.disabled).toBe(true)
  })
})

// ---- CYJ-104: Dictation Pro flips from Coming soon to a live local mockup
// in the shared locked Modal; Word Factory stays a separate game. ----

describe('CYJ-104 Game Plaza Dictation Pro', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const gameCards = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).filter((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )

  const dialogOf = (container: HTMLElement) => container.querySelector('[role="dialog"]')

  const urlOf = (container: HTMLElement) =>
    container.querySelector('[data-testid="url-probe"]')!.textContent!

  async function renderWithDictationRoute(route: string): Promise<HTMLElement> {
    vi.stubGlobal('localStorage', memoryStorage())
    invalidateSessionCache()
    if (!(globalThis.fetch as unknown as { mock?: unknown }).mock) {
      vi.stubGlobal('fetch', defaultFetchStub())
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/" element={<><Landing /><UrlProbe /></>} />
            <Route path="/games/dictation-pro" element={<><Landing /><UrlProbe /></>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    return container
  }

  it('AC #1/#2: the single existing Dictation Pro card is live and Play opens the locked mock modal in place', async () => {
    const container = await renderWithDictationRoute('/')
    await flushMicrotasks()

    const cards = gameCards(container, 'Dictation Pro')
    expect(cards).toHaveLength(1)
    const card = cards[0]
    expect(card.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(card, 'Notify me')).toBeUndefined()
    // Word Factory remains a separate live game.
    expect(gameCards(container, 'Word Factory')).toHaveLength(1)
    expect(gameCards(container, 'Word Factory')[0].querySelector('.game-chip')?.textContent).toBe('Live')

    const play = findButton(card, 'Play')!
    expect(play).toBeDefined()
    expect(play.disabled).toBe(false)
    await act(async () => {
      play.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(urlOf(container)).toBe('/')
    const dialog = dialogOf(container)!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.modal-title')?.textContent).toBe('Dictation Pro 听写小达人')
    expect(dialog.querySelector('.modal-close')).toBeNull()
    expect(dialog.querySelector('.dp-progress')?.textContent).toContain('Question 1 of 10')

    await act(async () => {
      findButton(dialog, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    const dialogs = container.querySelectorAll<HTMLElement>('[role="dialog"]')
    expect(dialogs).toHaveLength(2)
    await act(async () => {
      findButton(dialogs[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('deep link /games/dictation-pro opens the modal; confirming End Game returns to /', async () => {
    const container = await renderWithDictationRoute('/games/dictation-pro')
    await flushMicrotasks()
    expect(urlOf(container)).toBe('/games/dictation-pro')
    const dialog = dialogOf(container)!
    expect(dialog.querySelector('.dp')).not.toBeNull()
    expect(dialog.querySelector('.modal-close')).toBeNull()

    await act(async () => {
      findButton(dialog, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    await act(async () => {
      findButton(container.querySelectorAll('[role="dialog"]')[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('session gating: Dictation Pro Play is disabled while the session check is in flight', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) return new Promise<Response>(() => {})
        return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      }),
    )
    const container = await renderWithDictationRoute('/')
    await flushMicrotasks()
    expect(findButton(gameCards(container, 'Dictation Pro')[0], 'Play')!.disabled).toBe(true)
  })
})

// ---- CYJ-109/CYJ-127: Reading Nook is a live, real backed quest in the
// shared locked Modal (CYJ-104 Dictation Pro pattern); the route stays a
// deep link only. Guests see the sign-in panel inside the modal. ----

describe('CYJ-109/CYJ-127 Game Plaza Reading Nook', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const gameCards = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).filter((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )

  const dialogOf = (container: HTMLElement) => container.querySelector('[role="dialog"]')

  const urlOf = (container: HTMLElement) =>
    container.querySelector('[data-testid="url-probe"]')!.textContent!

  async function renderWithReadingRoute(route: string): Promise<HTMLElement> {
    vi.stubGlobal('localStorage', memoryStorage())
    invalidateSessionCache()
    if (!(globalThis.fetch as unknown as { mock?: unknown }).mock) {
      vi.stubGlobal('fetch', defaultFetchStub())
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/" element={<><Landing /><UrlProbe /></>} />
            <Route path="/games/reading-nook" element={<><Landing /><UrlProbe /></>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    return container
  }

  it('AC #1: the single Reading Nook card is live and Play opens the locked modal showing the guest sign-in panel', async () => {
    const container = await renderWithReadingRoute('/')
    await flushMicrotasks()

    const cards = gameCards(container, 'Reading Nook')
    expect(cards).toHaveLength(1)
    const card = cards[0]
    expect(card.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(card, 'Notify me')).toBeUndefined()
    // Play is NOT gated on the session check resolving — the screen's own
    // boot resolves the session and renders the guest panel inside the modal.
    const play = findButton(card, 'Play')!
    expect(play).toBeDefined()
    expect(play.disabled).toBe(false)
    await act(async () => {
      play.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    // No navigation: the URL stays on the landing page.
    expect(urlOf(container)).toBe('/')
    const dialog = dialogOf(container)!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.modal-title')?.textContent).toBe('Reading Nook 阅读小书屋')
    expect(dialog.querySelector('.modal-close')).toBeNull()
    // CYJ-127: signed-out learners get the visible sign-in panel (the old
    // local start view required a session).
    expect(dialog.querySelector('.rn-panel')?.textContent).toContain('Sign in to read stories')
    expect(findButton(dialog, 'Sign in with Google')).toBeDefined()

    await act(async () => {
      findButton(dialog, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    const dialogs = container.querySelectorAll<HTMLElement>('[role="dialog"]')
    expect(dialogs).toHaveLength(2)
    await act(async () => {
      findButton(dialogs[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('deep link /games/reading-nook initializes the modal open; confirming End Game navigates to /', async () => {
    const container = await renderWithReadingRoute('/games/reading-nook')
    await flushMicrotasks()
    expect(urlOf(container)).toBe('/games/reading-nook')
    const dialog = dialogOf(container)!
    expect(dialog.querySelector('.rn')).not.toBeNull()
    expect(dialog.querySelector('.modal-close')).toBeNull()

    await act(async () => {
      findButton(dialog, 'End Game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    await act(async () => {
      findButton(container.querySelectorAll('[role="dialog"]')[1], 'End game')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })

  it('a full signed-in session in the modal reaches the results review without any navigation', async () => {
    // CYJ-127: the real quest — signed-in fetch router serving /auth/me, the
    // story, and the result save.
    const story = {
      id: '11111111-2222-3333-4444-555555555555',
      title: '小明的学校',
      body: '小明早上去学校。小明最喜欢上语文课。放学后，小明和小红一起踢足球。',
      tier: 2,
      questions: [
        { position: 1, prompt: '谁早上去学校？', options: ['小明', '小红', '小刚', '小燕'], correctIndex: 0 },
        { position: 2, prompt: '小明最喜欢什么课？', options: ['数学课', '语文课', '英语课', '体育课'], correctIndex: 1 },
        { position: 3, prompt: '放学后小明做什么？', options: ['看书', '画画', '踢足球', '唱歌'], correctIndex: 2 },
      ],
    }
    let savedResults = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ user: { id: 'u1', email: 'j@example.com', display_name: 'Jane', avatar_url: null } }),
              { status: 200 },
            ),
          )
        }
        if (url.endsWith('/reading-nook/story')) {
          return Promise.resolve(new Response(JSON.stringify({ story }), { status: 200 }))
        }
        if (url.endsWith('/reading-nook/result')) {
          savedResults += 1
          return Promise.resolve(
            new Response(JSON.stringify({ recorded: 3, sessionId: 'gr-1', xpAwarded: 25 }), { status: 201 }),
          )
        }
        return Promise.reject(new Error(`unexpected request: ${url}`))
      }),
    )
    const container = await renderWithReadingRoute('/')
    await flushMicrotasks()
    await act(async () => {
      findButton(gameCards(container, 'Reading Nook')[0], 'Play')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    const dialog = dialogOf(container) as HTMLElement

    await act(async () => {
      findButton(dialog, 'Start reading')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialog.querySelector('.rn-passage')).not.toBeNull()
    expect(dialog.querySelector('.rn-progress')?.textContent).toContain('Question 1 of 3')

    for (let q = 0; q < 3; q++) {
      const option = dialog.querySelector<HTMLButtonElement>('.rn-option:not(:disabled)')!
      await act(async () => {
        option.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      // The passage stays rendered through every feedback state (AC #4).
      expect(dialog.querySelector('.rn-passage')).not.toBeNull()
      const advance = findButton(dialog, q < 2 ? 'Next question' : 'See results')!
      await act(async () => {
        advance.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
    }
    // The modal clicked the first option every time — only question 1's
    // correct answer sits there, so the fetched round scores 1 / 3.
    expect(dialog.querySelector('.rn-score')?.textContent).toContain('1 / 3')
    expect(dialog.querySelectorAll('.rn-review-item')).toHaveLength(3)
    // The finished round saved exactly once through the shared game_results path.
    expect(savedResults).toBe(1)
    expect(dialog.querySelector('.rn-save-status')?.textContent).toContain('Results saved')
    // Return to Game Plaza closes the modal back on the landing page.
    await act(async () => {
      findButton(dialog, 'Return to Game Plaza')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialogOf(container)).toBeNull()
    expect(urlOf(container)).toBe('/')
  })
})

// ---- CYJ-134: Review Book 复习本 — the CYJ-133 mockup modal wired into the
// Game Plaza as the 6th tile. Consumer-side body scroll lock (CYJ-132 removed
// it from the shared Modal, so it must not return there); the modal ships
// dismissable per AC #3 (✕ / Esc / backdrop all close), unlike the four
// locked quest modals. Placeholder data only: zero network calls.

describe('CYJ-134 Game Plaza Review Book', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const dialogOf = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[role="dialog"]')

  const urlOf = (container: HTMLElement) =>
    container.querySelector('[data-testid="url-probe"]')!.textContent!

  // Counting fetch stub: the initial Landing mount fires the /auth/me session
  // check; AC #6 asserts NO further calls from opening, browsing, or closing
  // the Review Book modal.
  async function renderPlazaWithFetchSpy(): Promise<{ container: HTMLElement; fetchSpy: ReturnType<typeof vi.fn> }> {
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'no session' }), { status: 401 }),
        )
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      )
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()
    return { container, fetchSpy }
  }

  async function openReviewBook(container: HTMLElement) {
    await act(async () => {
      findButton(gameCard(container, 'Review Book'), 'Play')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
  }

  async function gradeDueCards(dialog: HTMLElement, count: number) {
    for (let n = 0; n < count; n++) {
      await act(async () => {
        findButton(dialog, 'Tap to reveal')!.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      await act(async () => {
        findButton(dialog, 'Remembered')!.click()
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
    }
  }

  it('AC #1: Review Book is the 6th tile between Dictation Pro and Reading Nook, live, with a Due 5 badge and an ungated Play', async () => {
    const { container } = await renderPlazaWithFetchSpy()

    const names = Array.from(
      container.querySelectorAll('.lz-plaza-grid > .lz-game-card .lz-game-name'),
    ).map((n) => n.firstChild?.textContent?.trim())
    expect(names).toEqual([
      'Char Quest',
      'Pinyin Quest',
      'Pinyin Pop',
      'Word Factory',
      'Dictation Pro',
      'Review Book',
      'Reading Nook',
      'Idiom Chain',
    ])

    const card = gameCard(container, 'Review Book')
    expect(card.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(card.querySelector('.rb-due-badge')?.textContent).toBe('Due 5')
    // Placeholder deck: Play is never gated on the session check (AC #6).
    expect(findButton(card, 'Play')!.disabled).toBe(false)
    expect(card.textContent).toContain('Every character you miss comes back here')
    expect(card.querySelector('.lz-tag')?.textContent).toBe('Spaced repetition · Memory')
  })

  it('AC #2 + #6: Play opens the modal on / with the body scroll-locked, and a full browse makes zero network calls', async () => {
    const { container, fetchSpy } = await renderPlazaWithFetchSpy()
    const callsAfterMount = fetchSpy.mock.calls.length
    // CYJ-46 CharQuest's own plaza scroll lock can leak 'hidden' onto the
    // shared jsdom body from an earlier test — normalize so the lock
    // assertion below compares against a known prior value.
    document.body.style.overflow = ''

    await openReviewBook(container)
    const dialog = dialogOf(container)!
    expect(dialog).not.toBeNull()
    expect(urlOf(container)).toBe('/')
    expect(document.body.style.overflow).toBe('hidden')

    // Browse the whole session: reveal + grade all 5 due cards.
    await gradeDueCards(dialog, 5)
    expect(dialog.textContent).toContain('Session complete')
    // Badge live-updated to zero remaining due.
    expect(gameCard(container, 'Review Book').querySelector('.rb-due-badge')?.textContent).toBe(
      'Due 0',
    )
    expect(fetchSpy.mock.calls.length).toBe(callsAfterMount)
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('AC #5: flashcard flow and schedule summary match the CYJ-133 mockup; Play Again resets', async () => {
    const { container } = await renderPlazaWithFetchSpy()
    await openReviewBook(container)
    const dialog = dialogOf(container)!

    expect(dialog.querySelector('.modal-title')?.textContent).toBe('Review Book 复习本')
    expect(dialog.querySelector('.rb-progress')?.textContent).toBe('Card 1 of 5 · 5 due')
    expect(dialog.querySelector('.rb-prompt')?.textContent).toBe('龙')
    // Answer hidden until the reveal.
    expect(dialog.querySelector('.rb-pinyin')).toBeNull()

    await act(async () => {
      findButton(dialog, 'Tap to reveal')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialog.querySelector('.rb-pinyin')?.textContent).toBe('lóng')
    expect(dialog.querySelector('.rb-meaning')?.textContent).toBe('dragon')

    // Grade the first card; the queue advances with the remaining due count.
    await act(async () => {
      findButton(dialog, 'Remembered')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialog.querySelector('.rb-progress')?.textContent).toBe('Card 2 of 5 · 4 due')
    expect(dialog.querySelector('.rb-prompt')?.textContent).toBe('学')

    // Finish the session and check the mockup's schedule summary.
    await gradeDueCards(dialog, 4)
    expect(dialog.textContent).toContain('Session complete')
    const rows = Array.from(dialog.querySelectorAll('.rb-summary dt')).map(
      (dt) => `${dt.textContent}=${dt.nextElementSibling?.textContent}`,
    )
    expect(rows).toEqual([
      'Total in book=20',
      'Due today=5',
      'due in 1 day=3',
      'due in 2 days=2',
      'due in 1 day=4',
      'due in 3 days=6',
    ])

    await act(async () => {
      findButton(dialog, 'Play Again')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(dialog.querySelector('.rb-progress')?.textContent).toBe('Card 1 of 5 · 5 due')
  })

  it('AC #3 + #4 (CYJ-132 regression guard): every exit path closes the modal, restores scrolling, and never navigates', async () => {
    const { container } = await renderPlazaWithFetchSpy()
    // Normalize away any 'hidden' leaked onto the shared jsdom body by an
    // earlier plaza test (CYJ-46 CharQuest lock) — restore must bring back
    // THIS prior value, whatever it is.
    document.body.style.overflow = ''
    const priorOverflow = document.body.style.overflow

    const exits: Array<[string, (dialog: HTMLElement) => void]> = [
      [
        '✕ close button',
        (dialog) => {
          dialog.querySelector<HTMLButtonElement>('button.modal-close')!.click()
        },
      ],
      [
        'Escape',
        () => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        },
      ],
      [
        'backdrop click',
        () => {
          container.querySelector<HTMLElement>('.modal-scrim')!.click()
        },
      ],
      [
        'Return to Game Plaza',
        (dialog) => {
          findButton(dialog, 'Return to Game Plaza')!.click()
        },
      ],
    ]

    for (const [name, exit] of exits) {
      await openReviewBook(container)
      const dialog = dialogOf(container)!
      expect(dialog, `open before ${name}`).not.toBeNull()
      expect(document.body.style.overflow, `locked before ${name}`).toBe('hidden')

      await act(async () => {
        exit(dialog)
        for (let i = 0; i < 5; i++) await Promise.resolve()
      })
      expect(dialogOf(container), `closed via ${name}`).toBeNull()
      expect(document.body.style.overflow, `overflow restored via ${name}`).toBe(priorOverflow)
      expect(urlOf(container), `no navigation via ${name}`).toBe('/')
    }
  })
})

// ---- CYJ-57: click-to-pronounce audio on the quiz question prompt ----
// One shared button inside .cq-question for both quiz directions; answer
// options never render it or trigger speech. speechSynthesis mocks are
// installed per test — the file-level afterEach unstubs them.

describe('Pronunciation button (CYJ-57)', () => {
  function findButton(root: ParentNode, label: string) {
    return Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  const plaza = (container: HTMLElement) => container.querySelector('#games')!

  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(plaza(container).querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const plazaQuestCard = (container: HTMLElement) => plaza(container).querySelector('.cq-card')

  const pinyinOf = new Map(CHAR_CARDS.map((c) => [c.char, c.pinyin]))

  const speakerButton = (root: ParentNode) =>
    root.querySelector<HTMLButtonElement>('button.cq-speak[aria-label="Hear it pronounced"]')

  interface UtteranceLike {
    text: string
    lang: string
    voice: unknown
  }

  function installSpeechMock(opts: { voices?: { name: string; lang: string }[] } = {}) {
    const utterances: UtteranceLike[] = []
    const speak = vi.fn((u: UtteranceLike) => {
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
    vi.stubGlobal('speechSynthesis', {
      speak,
      cancel,
      getVoices: () => opts.voices ?? [],
    })
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)
    return { speak, cancel, utterances }
  }

  async function startGuestRound(container: HTMLElement) {
    await act(async () => {
      findButton(container, 'Start the Quest')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // Clicks a plaza card's Play control and waits for the quiz to mount.
  async function clickPlazaPlay(container: HTMLElement, name: string) {
    const play = findButton(gameCard(container, name), 'Play')
    expect(play).toBeDefined()
    await act(async () => {
      play!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  // AC #1 (CYJ-59 layout): the button shares the prompt's row, immediately
  // to its right; clicking speaks the displayed character as a zh-CN
  // utterance.
  it('Char Quest speaks the displayed character with lang zh-CN', async () => {
    const speech = installSpeechMock()
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)

    const prompt = container.querySelector('.cq-question .cq-char')!
    const shownChar = prompt.textContent!
    const button = speakerButton(container.querySelector('.cq-question')!)
    expect(button).not.toBeNull()
    // Inline-right of the prompt: same row, immediately to its right.
    const row = prompt.parentElement!
    expect(row.classList.contains('cq-prompt-row')).toBe(true)
    expect(button!.parentElement).toBe(row)
    expect(prompt.nextElementSibling).toBe(button)
    // Ancillary example-word copy, when present, stays on its own line
    // below the row.
    const word = row.nextElementSibling
    if (word) expect(word.classList.contains('cq-word')).toBe(true)

    await act(async () => {
      button!.click()
    })
    expect(speech.cancel).toHaveBeenCalledTimes(1)
    expect(speech.speak).toHaveBeenCalledTimes(1)
    expect(speech.utterances).toHaveLength(1)
    expect(speech.utterances[0].text).toBe(shownChar)
    expect(speech.utterances[0].lang).toBe('zh-CN')
  })

  // AC #2: Pinyin Quest — the button sits next to the pinyin prompt on the
  // same row, and clicking speaks the character whose reading is the
  // displayed pinyin.
  it('Pinyin Quest speaks the prompt card’s character with lang zh-CN', async () => {
    const speech = installSpeechMock()
    const container = await renderLanding('/')
    await flushMicrotasks()
    await clickPlazaPlay(container, 'Pinyin Quest')

    const card = plazaQuestCard(container)!
    const promptEl = card.querySelector('.cq-question .cq-char')!
    const prompt = promptEl.textContent!

    const button = speakerButton(card.querySelector('.cq-question')!)
    expect(button).not.toBeNull()
    // Inline-right of the pinyin prompt: same row, immediately to its right.
    const row = promptEl.parentElement!
    expect(row.classList.contains('cq-prompt-row')).toBe(true)
    expect(button!.parentElement).toBe(row)
    expect(promptEl.nextElementSibling).toBe(button)

    await act(async () => {
      button!.click()
    })
    expect(speech.speak).toHaveBeenCalledTimes(1)
    // The spoken character is whichever card the quiz drew — pinyin readings
    // are not unique across the deck (e.g. 木/目 both "mù"), so resolve the
    // spoken char back to its card rather than guessing the first pinyin match.
    const spokenCard = CHAR_CARDS.find((c) => c.char === speech.utterances[0].text)!
    expect(spokenCard).toBeDefined()
    expect(spokenCard.pinyin).toBe(prompt)
    expect(speech.utterances[0].lang).toBe('zh-CN')
  })

  // AC #3: re-click while "playing" cancels and starts a NEW utterance.
  it('re-click cancels the current utterance and speaks a new one', async () => {
    const speech = installSpeechMock()
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)

    const button = speakerButton(container)!
    await act(async () => {
      button.click()
    })
    await act(async () => {
      button.click()
    })
    expect(speech.cancel).toHaveBeenCalledTimes(2)
    expect(speech.speak).toHaveBeenCalledTimes(2)
    expect(speech.utterances).toHaveLength(2)
    expect(speech.utterances[0]).not.toBe(speech.utterances[1])
  })

  // AC #5: no option renders the icon or triggers speech.
  it('answer options carry no speaker icon and never trigger speech', async () => {
    const speech = installSpeechMock()
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)

    const options = container.querySelectorAll('.cq-option')
    expect(options.length).toBeGreaterThan(0)
    expect(speakerButton(container.querySelector('.cq-options')!)).toBeNull()

    const prompt = container.querySelector('.cq-question .cq-char')!.textContent!
    const wrong = Array.from(options).find((b) => b.textContent !== pinyinOf.get(prompt))!
    await act(async () => {
      ;(wrong as HTMLButtonElement).click()
    })
    expect(speech.speak).not.toHaveBeenCalled()
    expect(speech.cancel).not.toHaveBeenCalled()
    // The quiz still shows the review state — picking was unaffected.
    expect(container.querySelector('.cq-bad')).not.toBeNull()
  })

  // AC #4 (UI level): with no speechSynthesis on the window, clicking the
  // button throws nothing and renders no visible error state.
  it('with speechSynthesis undefined the click is a silent no-op', async () => {
    // Deliberately NO speech mock installed — jsdom has no speechSynthesis.
    const container = await renderLanding('/')
    await flushMicrotasks()
    await startGuestRound(container)

    const button = speakerButton(container)!
    await act(async () => {
      button.click()
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('.cq-status--error')).toBeNull()
    // The quiz is still playable.
    expect(container.querySelector('.cq-question .cq-char')).not.toBeNull()
  })
})

// ---- CYJ-79: age-neutral framing and learner-led private progress ----

describe('CYJ-79 age-neutral framing and private mastery', () => {
  it('strips age-band tags and kid/parent segmentation from Landing, Plaza cards, and index.html metadata', async () => {
    // CYJ-128: the Idiom Chain click-through asserted below only exists with
    // the flag ON, so flip it before rendering.
    configState.idiomChainEnabled = true
    const container = await renderLanding('/')
    await flushMicrotasks()

    expect(container.textContent).not.toMatch(/\bages?\s*\d+/i)
    // CYJ-121: the #progress section is deliberately parent-facing — its
    // entire purpose is naming the parent pain point (child understands
    // spoken Mandarin at home, struggles to read characters). Age-neutral
    // framing is asserted for every other surface on the page.
    const ageNeutralScope = container.cloneNode(true) as HTMLElement
    ageNeutralScope.querySelector('#progress')?.remove()
    expect(ageNeutralScope.textContent).not.toMatch(/\b(kids?|children|parents?|child)\b/i)

    const cards = Array.from(container.querySelectorAll('.lz-game-card'))
    expect(cards.length).toBeGreaterThan(0)
    for (const card of cards) {
      const tags = Array.from(card.querySelectorAll('.lz-tag'))
      expect(tags).toHaveLength(1)
      expect(tags[0].textContent?.trim()).not.toBe('')
      expect(card.textContent).not.toMatch(/\bages?\s*\d+/i)
    }

    const indexHtml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../../index.html'),
      'utf8',
    )
    expect(indexHtml).not.toMatch(/\b(kids?|children|parents?|child)\b|\bages?\s*\d+/i)

    // Play actions still navigate / launch as before (AC #7).
    const idiomLink = Array.from(container.querySelectorAll('.lz-game-card'))
      .find((c) => c.textContent?.includes('Idiom Chain'))!
      .querySelector('a[href="/idioms"]')
    expect(idiomLink).not.toBeNull()
  })

  it('opens the sample weekly report with learner-first wording and a next step', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const reportBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'See a sample report',
    )!
    await act(async () => {
      reportBtn.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('Next step:')
    expect(dialog.textContent).not.toMatch(/\b(she|her|child|kid|parent)\b/i)
  })

  it('leads a completed guest Char Quest round with private mastery, missed characters to review, and a next step', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()
    const start = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Start the Quest',
    )!
    await act(async () => {
      start.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    vi.useFakeTimers()
    try {
      for (let i = 0; i < QUESTIONS_PER_ROUND; i++) {
        const char = container.querySelector('.cq-char')?.textContent
        const card = CHAR_CARDS.find((c) => c.char === char)!
        await act(async () => {
          if (i === 0) {
            // Miss question 1 so the review list + review next step are exercised.
            const wrong = Array.from(
              container.querySelectorAll<HTMLButtonElement>('.cq-option'),
            ).find((b) => b.textContent !== card.pinyin)!
            wrong.click()
          } else {
            const correct = Array.from(
              container.querySelectorAll<HTMLButtonElement>('.cq-option'),
            ).find((b) => b.textContent === card.pinyin)!
            correct.click()
            vi.advanceTimersByTime(1000)
          }
          for (let j = 0; j < 5; j++) await Promise.resolve()
        })
        if (i === 0) {
          await act(async () => {
            Array.from(container.querySelectorAll('button'))
              .find((b) => b.textContent?.trim() === 'Next')!
              .click()
          })
        }
      }
    } finally {
      vi.useRealTimers()
    }
    await flushMicrotasks()

    const result = container.querySelector('.cq-result')!
    expect(result).not.toBeNull()
    expect(result.textContent).toContain('Characters practiced')
    expect(result.textContent).toContain('To review')
    expect(result.textContent).toContain('Next step:')
    expect(result.textContent).not.toMatch(/\bages?\s*\d+/i)
    // Existing round actions are untouched (AC #7).
    expect(result.textContent).toContain('Play again')
    expect(result.textContent).toContain('Return to Game Plaza')
  })
})

// ---- CYJ-80: restore Miaomiao mascot on CharQuest ----

describe('CYJ-80 Miaomiao mascot on CharQuest', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  /** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
  function decl(selector: string, prop: string): string | undefined {
    const block = landingCss.match(new RegExp(`${selector}[\\s,][^\\{]*\\{([^}]*)\\}`))?.[1] ?? ''
    return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  }

  it('renders Miaomiao in its pre-CYJ-79 .cq-idle position with the exact src and accessible name', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const idle = container.querySelector('.cq-idle')!
    expect(idle).not.toBeNull()
    const mascot = idle.querySelector<HTMLImageElement>('img.cq-mascot')
    expect(mascot).not.toBeNull()
    expect(mascot!.getAttribute('src')).toBe('/assets/mascot.png')
    // <img alt="..."> has implicit role="img" and its alt text as accessible name.
    expect(mascot!.getAttribute('alt')).toBe('Miaomiao the dragon, site mascot')
    expect(mascot!.getAttribute('role')).toBeNull()
    // Pre-CYJ-79 slot: first child of .cq-idle, directly above .cq-idle-copy.
    expect(idle.firstElementChild).toBe(mascot)
    expect(mascot!.nextElementSibling?.classList.contains('cq-idle-copy')).toBe(true)
    expect(idle.querySelector('.cq-seal')).toBeNull()
  })

  it('restores the pre-CYJ-79 .cq-mascot styling and drops the obsolete .cq-seal rules', () => {
    expect(decl('\\.miaoyu \\.cq-mascot', 'height')).toBe('9rem')
    expect(decl('\\.miaoyu \\.cq-mascot', 'width')).toBe('9rem')
    expect(decl('\\.miaoyu \\.cq-mascot', 'object-fit')).toBe('contain')
    expect(decl('\\.miaoyu \\.cq-mascot', 'animation')).toBe('lz-bob 3.2s ease-in-out infinite')
    expect(landingCss).toContain('@keyframes lz-bob')
    const reducedMotion = landingCss.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{([^}]*)\}/,
    )?.[1] ?? ''
    expect(reducedMotion).toContain('.miaoyu .cq-mascot')
    expect(decl('\\.miaoyu \\.cq-seal', 'width')).toBeUndefined()
  })
})

// ---- CYJ-81: restore Miaomiao mascot to the Landing header brand ----

describe('CYJ-81 Miaomiao mascot in Landing header brand', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  /** Value of `prop: <value>;` inside a CSS rule block, or undefined. */
  function decl(selector: string, prop: string): string | undefined {
    const block = landingCss.match(new RegExp(`${selector}[\\s,][^\\{]*\\{([^}]*)\\}`))?.[1] ?? ''
    return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
  }

  it.each(['/#top', '/'])(
    'renders Miaomiao in the header brand on %s with the exact src and accessible name',
    async (route) => {
      const container = await renderLanding(route)
      await flushMicrotasks()

      const brand = container.querySelector('.lz-brand')!
      expect(brand).not.toBeNull()
      const mascot = brand.querySelector<HTMLImageElement>('img.lz-brand-mark')
      expect(mascot).not.toBeNull()
      expect(mascot!.getAttribute('src')).toBe('/assets/mascot.png')
      // <img alt="..."> has implicit role="img" and its alt text as accessible name.
      expect(mascot!.getAttribute('alt')).toBe('Miaomiao the dragon, site mascot')
      expect(mascot!.getAttribute('role')).toBeNull()
      expect(mascot!.getAttribute('aria-hidden')).toBeNull()
      // Pre-CYJ-79 slot: first child of .lz-brand, directly before .lz-brand-name.
      expect(brand.firstElementChild).toBe(mascot)
      expect(mascot!.nextElementSibling?.classList.contains('lz-brand-name')).toBe(true)
    },
  )

  it('drops the typographic seal while keeping the #top brand link and name unchanged', async () => {
    const container = await renderLanding('/#top')
    await flushMicrotasks()

    const brand = container.querySelector<HTMLAnchorElement>('a.lz-brand')!
    expect(brand).not.toBeNull()
    expect(brand.querySelector('.lz-brand-seal')).toBeNull()
    expect(Array.from(brand.querySelectorAll('span')).some((s) => s.textContent?.trim() === '妙')).toBe(false)
    expect(brand.getAttribute('href')).toBe('#top')
    expect(brand.getAttribute('aria-label')).toBe('Miaoyu home')

    const name = brand.querySelector('.lz-brand-name')
    expect(name?.firstChild?.textContent?.trim()).toBe('妙语')
    expect(name?.querySelector('.lz-brand-tag')?.textContent).toBe('PLAY & LEARN')
    expect(name?.textContent?.trim()).toBe('妙语PLAY & LEARN')
  })

  it('restores the pre-CYJ-79 .lz-brand-mark styling and keeps header controls alongside the brand', async () => {
    const container = await renderLanding('/#top')
    await flushMicrotasks()

    expect(decl('\\.miaoyu \\.lz-brand-mark', 'height')).toBe('2.5rem')
    expect(decl('\\.miaoyu \\.lz-brand-mark', 'width')).toBe('2.5rem')
    expect(decl('\\.miaoyu \\.lz-brand-mark', 'border-radius')).toBe('999px')
    expect(decl('\\.miaoyu \\.lz-brand-mark', 'border')).toBe('2px solid hsl(var(--lz-ink))')
    expect(decl('\\.miaoyu \\.lz-brand-mark', 'object-fit')).toBe('cover')
    expect(decl('\\.miaoyu \\.lz-brand', 'display')).toBe('flex')
    expect(decl('\\.miaoyu \\.lz-brand', 'align-items')).toBe('center')
    expect(decl('\\.miaoyu \\.lz-brand-seal', 'font-size')).toBeUndefined()

    const headerInner = container.querySelector('.lz-header-inner')!
    expect(headerInner.querySelector('.lz-brand')).not.toBeNull()
    expect(headerInner.querySelector('.lz-menu-btn')).not.toBeNull()
    expect(headerInner.querySelector('.lz-cta')).not.toBeNull()
  })
})

// ---- CYJ-84 / CYJ-85: live learner level in Your Progress (signed-in, flagless) ----

describe('CYJ-84 Your Progress learner level (flagless, CYJ-85)', () => {
  const learner = { id: 'learner-1', email: 'a@b.co', display_name: 'A B', avatar_url: null }

  function stubProgressFetch(user: Record<string, unknown> | null, totalXp = 60) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), {
            status: user ? 200 : 401,
          }),
        )
      }
      if (url.includes('/char-quest/progress')) {
        return Promise.resolve(new Response(JSON.stringify({ totalXp }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
    })
  }

  function levelMarkup(container: HTMLElement): string {
    return container.querySelector('#progress')!.innerHTML
  }

  it('signed-in learner at / (no query params) sees Level 1.6 and a min=0 max=100 bar at 60 inside #progress only', async () => {
    vi.stubGlobal('fetch', stubProgressFetch(learner, 60))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const section = container.querySelector('#progress')!
    // CYJ-110: 60 XP is now Level 1.6 under the threshold curve.
    expect(section.textContent).toContain('Level 1.6')
    expect(section.textContent).toContain('40 XP to Level 2')
    const bar = section.querySelector('progress')!
    expect(bar.getAttribute('min')).toBe('0')
    expect(bar.getAttribute('max')).toBe('100')
    expect(bar.value).toBe(60)
    // CYJ-89: the hero Level button also shows the label; the XP bar stays
    // exclusively in the learner's own Your Progress panel.
    expect(container.querySelector('.lz-hero-ctas button')?.textContent?.trim()).toBe('Level 1.6')
    expect(container.querySelectorAll('progress')).toHaveLength(1)
    expect(container.textContent?.match(/Level 1\.6/g)).toHaveLength(2)
  })

  it.each(['/', '/?flags=flag-cyj-84', '/?flags=flag-cyj-84,flag-other', '/?flags=unrelated'])(
    'CYJ-85 AC #2: signed-in learner at %s renders the identical learner-level panel',
    async (route) => {
      vi.stubGlobal('fetch', stubProgressFetch(learner, 60))
      const baseline = await renderLanding('/')
      await flushMicrotasks()
      const baselineHtml = levelMarkup(baseline)

      const container = await renderLanding(route)
      await flushMicrotasks()

      expect(levelMarkup(container)).toBe(baselineHtml)
      expect(container.querySelector('#progress')!.textContent).toContain('Level 1.6')
    },
  )

  it.each(['/', '/?flags=flag-cyj-84', '/?flags=flag-cyj-84,flag-other', '/?flags=unrelated'])(
    'CYJ-85 AC #2: signed-out visitor at %s keeps the sample report, renders no level UI, and starts OAuth without flags',
    async (route) => {
      const googleUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc'
      const fetchSpy = vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'no session' }), { status: 401 }))
        }
        if (url.includes('/auth/google/start')) {
          return Promise.resolve(new Response(JSON.stringify({ redirect: googleUrl }), { status: 200 }))
        }
        return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      })
      vi.stubGlobal('fetch', fetchSpy)
      const container = await renderLanding(route)
      await flushMicrotasks()

      expect(container.querySelector('#progress')!.textContent).toContain('This week · sample')
      expect(container.querySelector('progress')).toBeNull()
      expect(container.textContent).not.toMatch(/Level \d\.\d/)

      await clickSignIn(container)
      const startCalls = fetchSpy.mock.calls.filter(([url]) =>
        String(url).includes('/auth/google/start'),
      )
      expect(startCalls).toHaveLength(1)
      expect(startCalls[0]?.[0]).toBe('https://fn.example/auth/google/start')
    },
  )
})

// ---- CYJ-89: signed-in hero level button opens Profile → Your Progress ----

describe('CYJ-89 signed-in hero level button & Profile Your Progress', () => {
  const learner = { id: 'learner-1', email: 'a@b.co', display_name: 'A B', avatar_url: null }

  function stubHeroProgressFetch(user: Record<string, unknown> | null, totalXp = 60) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(user ? { user } : { error: 'no session' }), {
            status: user ? 200 : 401,
          }),
        )
      }
      if (url.includes('/char-quest/progress')) {
        return Promise.resolve(new Response(JSON.stringify({ totalXp }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
    })
  }

  async function withScrollSpy(run: (scrollSpy: ReturnType<typeof vi.fn>) => Promise<void>) {
    const original = Element.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    try {
      await run(scrollSpy)
    } finally {
      Element.prototype.scrollIntoView = original
    }
  }

  it('AC #1: signed-in landing hero omits the Sign up copy and the Track your progress anchor', async () => {
    vi.stubGlobal('fetch', stubHeroProgressFetch(learner, 60))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const hero = container.querySelector('.lz-hero')!
    expect(hero.querySelector('.lz-hero-signup')).toBeNull()
    expect(hero.textContent).not.toMatch(/Sign up —/)
    expect(hero.querySelector('.lz-hero-ctas a[href="#progress"]')).toBeNull()
  })

  it('AC #2: signed-out landing hero keeps the Sign up copy and Track your progress anchor unchanged', async () => {
    vi.stubGlobal('fetch', stubHeroProgressFetch(null))
    const container = await renderLanding('/')
    await flushMicrotasks()

    const hero = container.querySelector('.lz-hero')!
    expect(hero.querySelector('.lz-hero-signup')?.textContent).toBe(
      'Sign up — get games that adapt to your scores.',
    )
    const anchor = hero.querySelector<HTMLAnchorElement>('.lz-hero-ctas a[href="#progress"]')
    expect(anchor).not.toBeNull()
    expect(anchor!.textContent?.trim()).toBe('Track your progress')
    expect(hero.querySelector('.lz-hero-ctas button')).toBeNull()
  })

  it.each([
    // CYJ-110: labels re-derive from the threshold curve (0 XP → Level 1.0).
    { xp: 0, label: 'Level 1.0' },
    { xp: 60, label: 'Level 1.6' },
    { xp: 99, label: 'Level 1.9' },
    { xp: 600, label: 'Level 4.6' },
    { xp: 640, label: 'Level 4.7' },
  ])(
    'AC #3: $xp XP renders an exact "$label" hero button with no bar, tier name, or XP remaining',
    async ({ xp, label }) => {
      vi.stubGlobal('fetch', stubHeroProgressFetch(learner, xp))
      const container = await renderLanding('/')
      await flushMicrotasks()

      const cta = container.querySelector('.lz-hero-ctas button')
      expect(cta).not.toBeNull()
      expect(cta!.textContent?.trim()).toBe(label)
      expect(cta!.querySelector('progress')).toBeNull()
      expect(cta!.textContent).not.toMatch(/XP|Beginner|Intermediate|Advanced|Max/)
    },
  )

  it('AC #4 & #5: clicking the hero level button opens Profile scrolled to Your Progress with no URL change', async () => {
    await withScrollSpy(async (scrollSpy) => {
      vi.stubGlobal('fetch', stubHeroProgressFetch(learner, 60))
      const container = await renderLanding('/')
      await flushMicrotasks()
      expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')

      const levelBtn = container.querySelector<HTMLButtonElement>('.lz-hero-ctas button')!
      expect(levelBtn.textContent?.trim()).toBe('Level 1.6')
      await act(async () => {
        levelBtn.click()
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })

      const dialog = container.querySelector('[role="dialog"][aria-modal="true"]')!
      expect(dialog).not.toBeNull()
      const titleId = dialog.getAttribute('aria-labelledby')!
      expect(dialog.querySelector(`#${CSS.escape(titleId)}`)?.textContent).toBe('Profile')

      const progressSection = dialog.querySelector<HTMLElement>('#profile-progress')
      expect(progressSection).not.toBeNull()
      expect(progressSection!.querySelector('#profile-progress-heading')?.textContent).toBe(
        'Your Progress',
      )
      expect(progressSection!.textContent).toContain('Level 1.6')
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'start' })
      expect(scrollSpy.mock.contexts).toContain(progressSection)
      expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
      expect(navCalls.urls).toEqual([])
    })
  })

  it('opening Profile from Settings does not auto-scroll to Your Progress', async () => {
    await withScrollSpy(async (scrollSpy) => {
      vi.stubGlobal('fetch', stubHeroProgressFetch(learner, 60))
      const container = await renderLanding('/')
      await flushMicrotasks()

      const settings = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Settings',
      )!
      await act(async () => {
        settings.click()
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
      expect(scrollSpy).not.toHaveBeenCalled()
    })
  })

  it('updates the hero level label on PROGRESS_CHANGED_EVENT without duplicate progress fetches', async () => {
    let currentXp = 60
    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: learner }), { status: 200 }))
      }
      if (url.includes('/char-quest/progress')) {
        return Promise.resolve(new Response(JSON.stringify({ totalXp: currentXp }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const container = await renderLanding('/')
    await flushMicrotasks()

    const levelBtn = () => container.querySelector('.lz-hero-ctas button')
    expect(levelBtn()?.textContent?.trim()).toBe('Level 1.6')
    expect(
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/char-quest/progress')),
    ).toHaveLength(1)

    currentXp = 125
    await act(async () => {
      window.dispatchEvent(new Event('cyj:progress-changed'))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // CYJ-110: 125 XP is 16% of the 100→250 band → Level 2.1.
    expect(levelBtn()?.textContent?.trim()).toBe('Level 2.1')
  })
})

describe('Landing newsletter section removal (CYJ-106)', () => {
  it('omits the newsletter card and signup controls without leaving an empty wrapper', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    // AC #1: heading and newsletter copy are gone.
    const text = container.textContent ?? ''
    expect(text).not.toContain('New games, straight to your inbox')
    expect(text).not.toContain('One email per game')
    expect(text).not.toContain("You're on the list")

    // AC #2: signup container, email input, and Notify me CTAs are gone.
    expect(container.querySelector('#notify-form')).toBeNull()
    expect(container.querySelector('#notify-email')).toBeNull()
    expect(container.querySelector('.lz-notify')).toBeNull()
    expect(container.querySelector('.lz-notify-form')).toBeNull()
    expect(container.querySelector('input[type="email"]')).toBeNull()
    const findButton = (root: ParentNode, label: string) =>
      Array.from(root.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === label,
      )
    expect(findButton(container, 'Notify me')).toBeUndefined()

    // AC #3: the plaza grid and neighboring sections render in order with no
    // empty placeholder container left behind.
    const plaza = container.querySelector<HTMLElement>('#games')!
    expect(plaza).not.toBeNull()
    const grid = plaza.querySelector<HTMLElement>('.lz-plaza-grid')!
    expect(grid).not.toBeNull()
    // CYJ-134: eight tiles after Review Book joined the plaza.
    expect(grid.querySelectorAll('.lz-game-card')).toHaveLength(8)
    const readingNook = Array.from(grid.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes('Reading Nook'),
    )!
    expect(readingNook.querySelector('.game-chip')?.textContent).toBe('Live')
    expect(findButton(readingNook, 'Notify me')).toBeUndefined()
    expect(Array.from(plaza.children)).toEqual([plaza.querySelector('.lz-plaza-head'), grid])

    const how = plaza.nextElementSibling
    expect(how?.id).toBe('how')
    const progress = how?.nextElementSibling
    expect(progress?.id).toBe('progress')
    expect(progress?.parentElement?.tagName).toBe('MAIN')
    expect(progress?.parentElement?.nextElementSibling?.matches('footer.lz-footer')).toBe(true)
  })
})

describe('Landing plaza CTA uniformity (CYJ-114 AC #1/#2)', () => {
  const landingCss = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'Landing.css'),
    'utf8',
  )

  it('gives every game card exactly one CTA with the identical class list', async () => {
    // CYJ-128: with the flag OFF the Idiom Chain card's CTA is the dimmed
    // span (separately asserted in the CYJ-128 suite); this uniformity pin
    // covers the eight live CTAs (CYJ-134 added Review Book), so flip the
    // flag ON before rendering.
    configState.idiomChainEnabled = true
    const container = await renderLanding('/')
    const grid = container.querySelector<HTMLElement>('.lz-plaza-grid')!
    expect(grid).not.toBeNull()
    const cards = Array.from(grid.querySelectorAll<HTMLElement>(':scope > .lz-game-card'))
    expect(cards).toHaveLength(8)
    const classLists = cards.map((card) => {
      const ctas = Array.from(card.querySelectorAll('button.lz-game-btn, a.lz-game-btn'))
      // AC #1/#2: exactly one primary CTA per card, and the CTA classes are
      // what drive its width (100% via .lz-game-btn) and horizontal insets
      // (the card's shared padding) at 375px/480px and every other viewport.
      expect(ctas).toHaveLength(1)
      return ctas[0].className
    })
    expect(new Set(classLists).size).toBe(1)
    expect(classLists[0]).toBe('push-btn lz-game-btn')
  })

  // AC #1/#2 (CYJ-117): under the default content-box box model,
  // `width: 100%` + `padding: 0.65rem` + 2px borders makes the CTA's outer
  // box ~25px wider than the card content box, so the left inset is the
  // card's 1.5rem padding while the right edge lands on/overflows the card
  // border at ≤480px. jsdom does no layout, so assert the box-model fix and
  // the absence of any per-card width/inset override (Landing.css:1613
  // precedent). Deleting box-sizing: border-box, or narrowing width to
  // something other than 100%, must fail CI.
  it('pins every plaza CTA to the card content box via box-sizing on the shared rule (CYJ-117)', () => {
    const shared = landingCss.match(/\.miaoyu \.lz-game-btn\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(shared).toContain('width: 100%')
    expect(shared).toContain('box-sizing: border-box')

    // A future per-card override (a rule selecting .lz-game-btn under a
    // specific card or any other selector) must not exist — the shared rule
    // is the only lz-game-btn rule in the stylesheet. CYJ-128 added a
    // state-modifier rule for the flag-gated Idiom Chain card; it is not a
    // per-card override and is the only other selector allowed here.
    const selectors = Array.from(
      landingCss.matchAll(/([^{}]*\blz-game-btn\b[^{}]*)\{/g),
    ).map((m) => m[1].trim())
    expect(selectors).toEqual(['.miaoyu .lz-game-btn--disabled', '.miaoyu .lz-game-btn'])
  })
})

// ---- CYJ-125: "Under development" badge on the Idiom Chain plaza card only.
// The badge text is exactly "Under development" (AC #1); every other game
// card must not render it (AC #5); the card's click-through to /idioms is
// untouched (AC #3). ----
describe('Game Plaza under-development badge (CYJ-125)', () => {
  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const OTHER_GAMES = [
    'Char Quest',
    'Pinyin Quest',
    'Pinyin Pop',
    'Word Factory',
    'Dictation Pro',
    'Reading Nook',
  ]

  it('renders an exact-text "Under development" badge on the Idiom Chain card only', async () => {
    const container = await renderLanding('/')
    const chainCard = gameCard(container, 'Idiom Chain')
    expect(chainCard).toBeDefined()

    // Exact text match — a chip reading "Coming soon" or uppercased CSS text
    // must not satisfy this assertion (jsdom applies no stylesheet, so this
    // pins the rendered DOM text, exactly as AC #1 states it).
    const badge = Array.from(chainCard.querySelectorAll('*')).find(
      (el) => el.children.length === 0 && el.textContent?.trim() === 'Under development',
    )
    expect(badge).toBeDefined()

    // AC #5: no other game card renders the badge.
    for (const name of OTHER_GAMES) {
      expect(gameCard(container, name).textContent).not.toContain('Under development')
    }
  })

  it('keeps the Idiom Chain card navigation to /idioms unchanged (AC #3)', async () => {
    // CYJ-128: the pre-CYJ-125 click-through is preserved with the flag ON.
    configState.idiomChainEnabled = true
    const container = await renderLanding('/')
    expect(gameCard(container, 'Idiom Chain').querySelector('a[href="/idioms"]')).not.toBeNull()
  })
})

// ---- CYJ-128: Idiom Chain entry points are gated behind the
// IDIOM_CHAIN_ENABLED flag (default OFF). Flag OFF = no /idioms anchor, a
// dimmed non-navigating control, badge still rendered; flag ON = the
// pre-CYJ-125 click-through; every other card is untouched in both states. ----
describe('Idiom Chain feature flag (CYJ-128)', () => {
  const gameCard = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll('.lz-game-card')).find((c) =>
      c.querySelector('.lz-game-name')?.textContent?.includes(name),
    )!

  const OTHER_GAMES = [
    'Char Quest',
    'Pinyin Quest',
    'Pinyin Pop',
    'Word Factory',
    'Dictation Pro',
    'Reading Nook',
  ]

  it('flag OFF: the chain card has no /idioms anchor and renders a dimmed, non-navigating control', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    const chainCard = gameCard(container, 'Idiom Chain')
    expect(chainCard.querySelector('a[href="/idioms"]')).toBeNull()

    const control = chainCard.querySelector<HTMLElement>('.lz-game-btn--disabled')
    expect(control).not.toBeNull()
    expect(control!.tagName).toBe('SPAN')
    expect(control!.getAttribute('aria-disabled')).toBe('true')

    // Clicking the dimmed control navigates nowhere (UrlProbe stays on /).
    await act(async () => {
      control!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })

  it('flag OFF: the "Under development" badge still renders on the chain card', async () => {
    const container = await renderLanding('/')
    const chainCard = gameCard(container, 'Idiom Chain')
    const badge = Array.from(chainCard.querySelectorAll('*')).find(
      (el) => el.children.length === 0 && el.textContent?.trim() === 'Under development',
    )
    expect(badge).toBeDefined()
  })

  it('flag OFF: every other game card still renders its enabled Play action', async () => {
    const container = await renderLanding('/')
    await flushMicrotasks()

    for (const name of OTHER_GAMES) {
      const card = gameCard(container, name)
      const play = Array.from(card.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Play',
      )
      expect(play, `${name} Play button`).toBeDefined()
      expect(play!.disabled, `${name} Play button must stay enabled`).toBe(false)
    }
  })

  it('flag ON: the chain card links to /idioms (the same target as before CYJ-125)', async () => {
    configState.idiomChainEnabled = true
    const container = await renderLanding('/')
    await flushMicrotasks()

    const chainCard = gameCard(container, 'Idiom Chain')
    const link = chainCard.querySelector('a[href="/idioms"]')
    expect(link).not.toBeNull()
    expect(link!.textContent?.trim()).toBe('Play multiplayer')
    expect(chainCard.querySelector('.lz-game-btn--disabled')).toBeNull()
  })
})
