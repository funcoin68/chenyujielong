/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import Profile from './Profile'
import { invalidateSessionCache } from '../auth/sessionClient'
import { memoryStorage } from '../auth/memoryStorage'

// Same build-time config mock as Landing.test.tsx: give the session lookup a
// functions URL + anon key (CYJ-16 retired the flag gate — auth is live
// whenever configured).
const configState = vi.hoisted(() => ({
  functionsUrl: 'https://fn.example',
  anonKey: 'anon-key-123',
}))
vi.mock('../config', () => ({
  get FUNCTIONS_URL() {
    return configState.functionsUrl
  },
  get SUPABASE_ANON_KEY() {
    return configState.anonKey
  },
}))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

// The signed-in identity every /auth/me 200 returns unless a test overrides
// it — deliberately distinct from the src/mock/data.ts PROFILE fixture so
// fixture leakage is visible (AC #3).
const MEI = {
  id: 'u-mei',
  email: 'mei@example.com',
  display_name: 'mei chen',
  avatar_url: null as string | null,
}

/** URL-routed fetch stub: /auth/me is driven by `me`, everything else 401s. */
function urlRoutedStub(me: () => Promise<Response>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return me()
    return Promise.resolve(
      new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
    )
  })
}

function signedInStub(overrides: Record<string, unknown> = {}) {
  return urlRoutedStub(() =>
    Promise.resolve(
      new Response(JSON.stringify({ user: { ...MEI, ...overrides } }), { status: 200 }),
    ),
  )
}

async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

// Landing.test.tsx probe pattern: renders the current route so tests can
// assert where the router actually is.
function UrlProbe() {
  const location = useLocation()
  return <output data-testid="url-probe">{location.pathname}</output>
}

async function renderProfile() {
  vi.stubGlobal('localStorage', memoryStorage())
  // CYJ-26 cache discipline: never let a previous test's session state leak.
  invalidateSessionCache()
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/profile']}>
        <Routes>
          <Route path="/" element={<><p>home-destination</p><UrlProbe /></>} />
          <Route path="/lobby" element={<><p>lobby-destination</p><UrlProbe /></>} />
          <Route path="/profile" element={<><Profile /><UrlProbe /></>} />
        </Routes>
      </MemoryRouter>,
    )
  })
  return container
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
})

// The old mock identity (src/mock/data.ts PROFILE) — AC #3 forbids any of
// these from ever rendering on /profile again.
const FIXTURE_STRINGS = ['Wei', 'wei@gmail.com', 'Member since', 'Games played', '一心一意']

function expectNoFixtureContent(container: HTMLElement) {
  for (const s of FIXTURE_STRINGS) expect(container.textContent).not.toContain(s)
}

describe('Profile session gate (CYJ-54)', () => {
  // AC #1: an unauthenticated visitor is redirected to / and no profile
  // content renders before (or after) the redirect.
  it('AC #1: /auth/me 401 redirects to / with no profile content rendered', async () => {
    vi.stubGlobal(
      'fetch',
      urlRoutedStub(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 }))),
    )
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expect(container.textContent).toContain('home-destination')
    // AC #1/#3: the redirect happened instead of rendering — no headings, no
    // fixture-shaped content ever reached the DOM.
    expect(container.querySelector('main')).toBeNull()
    expectNoFixtureContent(container)
  })

  // AC #1 (loading phase): while /auth/me is pending the page renders
  // nothing — not even fixture-shaped skeletons.
  it('loading: a never-settling /auth/me renders no main landmark or content', async () => {
    vi.stubGlobal('fetch', urlRoutedStub(() => new Promise<Response>(() => {})))
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('main')).toBeNull()
    expect(container.querySelector('h1, h2')).toBeNull()
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/profile')
    expectNoFixtureContent(container)
  })
})

describe('Profile signed-in render (CYJ-54 AC #3)', () => {
  it('renders display name (capitalized), email, and avatar from the /me 200', async () => {
    vi.stubGlobal(
      'fetch',
      signedInStub({ avatar_url: 'https://cdn.example.com/mei.png' }),
    )
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('.profile-name')?.textContent).toBe('Mei Chen')
    expect(container.querySelector('.profile-meta')?.textContent).toBe('mei@example.com')
    const img = container.querySelector('.profile-avatar-img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe('https://cdn.example.com/mei.png')
    expectNoFixtureContent(container)
  })

  it('a null avatar_url renders the PlayerAvatar fallback and no <img>', async () => {
    vi.stubGlobal('fetch', signedInStub({ avatar_url: null }))
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('.player-avatar')?.textContent).toBe('M')
    expect(container.querySelector('img')).toBeNull()
    expectNoFixtureContent(container)
  })

  // AC #2: the exit/back control navigates to / (verified in MemoryRouter),
  // never /lobby.
  it('AC #2: clicking "← Home" navigates to /, not /lobby', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfile()
    await flushMicrotasks()

    const home = Array.from(container.querySelectorAll('a')).find((a) =>
      a.textContent?.includes('Home'),
    )
    expect(home).toBeDefined()
    expect(home!.getAttribute('href')).toBe('/')
    await act(async () => {
      home!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expect(container.textContent).toContain('home-destination')
    expect(container.textContent).not.toContain('lobby-destination')
  })
})

describe('Profile failure visibility (CYJ-54 AC #4)', () => {
  it('/auth/me 500 renders a visible error state with no identity fields or fixture data', async () => {
    vi.stubGlobal(
      'fetch',
      urlRoutedStub(() => Promise.resolve(new Response('{"error":"boom"}', { status: 500 }))),
    )
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load your profile",
    )
    expect(container.querySelector('.profile-name')).toBeNull()
    expect(container.querySelector('.profile-meta')).toBeNull()
    expect(container.querySelector('.profile-avatar-img')).toBeNull()
    expectNoFixtureContent(container)
  })

  it('a malformed 200 (no user payload) is a visible error and warns (rule 12)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', urlRoutedStub(() => Promise.resolve(new Response('{}', { status: 200 }))))
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load your profile",
    )
    expect(warn).toHaveBeenCalled()
    expectNoFixtureContent(container)
  })

  it('a network throw is a visible error, not a blank page', async () => {
    vi.stubGlobal('fetch', urlRoutedStub(() => Promise.reject(new TypeError('Failed to fetch'))))
    const container = await renderProfile()
    await flushMicrotasks()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load your profile",
    )
    expect(container.querySelector('.profile-name')).toBeNull()
    expectNoFixtureContent(container)
  })

  it('Try again re-fetches /me and renders the profile on success', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      urlRoutedStub(() => {
        calls += 1
        return Promise.resolve(
          calls === 1
            ? new Response('{"error":"boom"}', { status: 500 })
            : new Response(JSON.stringify({ user: MEI }), { status: 200 }),
        )
      }),
    )
    const container = await renderProfile()
    await flushMicrotasks()
    expect(container.querySelector('[role="alert"]')).not.toBeNull()

    const retry = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Try again',
    )
    expect(retry).toBeDefined()
    await act(async () => {
      retry!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(calls).toBe(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('.profile-name')?.textContent).toBe('Mei Chen')
  })
})
