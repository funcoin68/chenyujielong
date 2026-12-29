// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import Landing from '../screens/landing/Landing'
import Lobby from '../screens/Lobby'
import WaitingRoom from '../screens/WaitingRoom'
import { invalidateSessionCache, signOutClient } from './sessionClient'
import { memoryStorage } from './memoryStorage'
import { PROFILE } from '../mock/data'

// The functions URL + anon key are baked at build time; tests provide both so
// the session lookup is enabled (same hoisted-getter pattern as
// Landing.test.tsx).
const configState = vi.hoisted(() => ({
  functionsUrl: 'https://fn.example',
  anonKey: 'anon-key-123',
  // CYJ-128: these suites navigate Landing → Lobby → Enter Room through the
  // Quick Play entry, i.e. they exercise the flag-ON (pre-CYJ-128) behavior.
  idiomChainEnabled: true,
}))
vi.mock('../config', () => ({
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

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

const USER = {
  id: 'u-1',
  email: 'player@example.com',
  display_name: 'Test Player',
  avatar_url: null,
}

// WaitingRoom's room-authority payload — includes a player row for the
// session user so the "(you)" marker renders (identity cross-check, AC #2).
const ROOM_PAYLOAD = {
  room: {
    roomId: 'r-real-1',
    code: 'ZZ99ZZ',
    name: 'Nav Room',
    status: 'waiting',
    ownerId: 'u-1',
    maxPlayers: 4,
    // CYJ-28: the settings columns ride the same GET response (required in
    // the client contract from here on).
    rule: 'strict',
    turnSeconds: 30,
    winCondition: 'rounds',
    dictionary: 'common',
  },
  players: [
    { userId: 'u-1', name: 'Test Player', avatarUrl: null, isHost: true },
    { userId: 'u-guest', name: 'Greta Guest', avatarUrl: null, isHost: false },
  ],
}

function stubFetch(me: { user: Record<string, unknown> | null; status: number }) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) {
      return Promise.resolve(
        new Response(
          JSON.stringify(me.user ? { user: me.user } : { error: 'no session' }),
          { status: me.status },
        ),
      )
    }
    if (url.endsWith('/room-authority/active-room')) {
      return Promise.resolve(new Response(JSON.stringify({ room: null }), { status: 200 }))
    }
    // CYJ-34: the Lobby's joined-rooms read answers with the normal empty
    // state so these assertions stay about the session cache.
    if (url.endsWith('/room-authority/joined-rooms')) {
      return Promise.resolve(new Response(JSON.stringify({ rooms: [] }), { status: 200 }))
    }
    if (url.includes('/room-authority/room/')) {
      return Promise.resolve(new Response(JSON.stringify(ROOM_PAYLOAD), { status: 200 }))
    }
    return Promise.resolve(new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 }))
  })
}

async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

// CYJ-38: Landing's signed-in CTA is now inert ("Continue playing"), so this
// test-only probe preserves the exact Landing → Lobby SPA route-change
// semantics that CYJ-26's one-/me-fetch assertion depends on.
function NavProbe() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/idioms')}>
      Go to Lobby
    </button>
  )
}

async function renderAt(route: string): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/" element={<><Landing /><NavProbe /></>} />
          <Route path="/idioms" element={<Lobby />} />
          <Route path="/room/:roomId" element={<WaitingRoom />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await flushMicrotasks()
  return container
}

async function clickButton(container: HTMLElement, text: string) {
  const button = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  )
  if (!button) throw new Error(`button "${text}" not found`)
  await act(async () => {
    button.click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function meFetchCalls(spy: ReturnType<typeof vi.fn>) {
  return spy.mock.calls.filter(([url]) => String(url).endsWith('/auth/me'))
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  invalidateSessionCache()
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
  configState.functionsUrl = 'https://fn.example'
  configState.idiomChainEnabled = true
})

describe('session navigation — cached /me across screens (CYJ-26)', () => {
  it('AC #1/#2: Landing → Lobby → Enter Room fires exactly ONE /me fetch and every screen shows the same identity', async () => {
    const spy = stubFetch({ user: USER, status: 200 })
    vi.stubGlobal('fetch', spy)

    const landing = await renderAt('/')
    expect(landing.textContent).toContain('Welcome back Test Player')

    // CYJ-38: the Landing CTA no longer navigates; the test-only NavProbe
    // performs the same SPA route change to /idioms.
    await clickButton(landing, 'Go to Lobby')
    expect(landing.textContent).toContain('Hi, Test Player!')

    await clickButton(landing, 'Quick Play')
    // WaitingRoom renders the room-authority payload…
    expect(landing.textContent).toContain(ROOM_PAYLOAD.room.code)
    // …and marks the session user as "(you)" — the same identity Landing and
    // Lobby rendered, from the single cached /me lookup.
    expect(landing.textContent).toContain('Test Player (you)')

    expect(meFetchCalls(spy)).toHaveLength(1)
  })

  it('401 variant: sequential signed-out navigations stay signed out and still cost only one /me fetch', async () => {
    const spy = stubFetch({ user: null, status: 401 })
    vi.stubGlobal('fetch', spy)

    const landing = await renderAt('/')
    expect(landing.textContent).toContain('Sign in with Google')
    expect(landing.textContent).not.toContain('Welcome back')

    // The next navigation (fresh mount, same as arriving from Landing when
    // signed out): the anonymous 401 is the cached definitive signed-out
    // state, so Lobby renders without refetching.
    const lobby = await renderAt('/idioms')
    expect(lobby.textContent).toContain(`Hi, ${PROFILE.name}!`)
    expect(lobby.textContent).not.toContain(`Hi, ${USER.display_name}!`)

    expect(meFetchCalls(spy)).toHaveLength(1)
  })
})

describe('sign-out immediate guest re-render (CYJ-119)', () => {
  // AC #1/#4: invoking the sign-out flow must flip the SAME mounted Landing
  // container to guest state — no remount, no navigation, no refresh.
  it('AC #1/#4: signOutClient flips Landing from the signed-in header to the guest CTA in the same mounted container', async () => {
    const spy = stubFetch({ user: USER, status: 200 })
    vi.stubGlobal('fetch', spy)

    const landing = await renderAt('/')
    expect(landing.textContent).toContain('Welcome back Test Player')
    expect(landing.textContent).toContain('Settings')

    await act(async () => {
      signOutClient()
    })

    expect(landing.textContent).not.toContain('Welcome back Test Player')
    expect(landing.textContent).toContain('Sign in with Google')
    // AC #3: the re-render is fetch-free — no /me call (certainly none
    // carrying the old session token) followed the sign-out.
    expect(meFetchCalls(spy)).toHaveLength(1)
  })

  // AC #2: Lobby renders the same post-refresh signed-out surface in place —
  // fixture greeting, no session-gated sections.
  it('AC #2: Lobby reverts the greeting and unmounts the session-gated sections without a remount', async () => {
    const spy = stubFetch({ user: USER, status: 200 })
    vi.stubGlobal('fetch', spy)

    const lobby = await renderAt('/idioms')
    expect(lobby.textContent).toContain('Hi, Test Player!')
    expect(lobby.textContent).toContain('Your active room')
    expect(lobby.textContent).toContain("Rooms you've joined")

    const meCallsBeforeSignOut = meFetchCalls(spy).length
    await act(async () => {
      signOutClient()
    })

    expect(lobby.textContent).toContain(`Hi, ${PROFILE.name}!`)
    expect(lobby.textContent).not.toContain('Hi, Test Player!')
    expect(lobby.textContent).not.toContain('Your active room')
    expect(lobby.textContent).not.toContain("Rooms you've joined")
    // AC #3: the guest re-render triggered no further /me request.
    expect(meFetchCalls(spy)).toHaveLength(meCallsBeforeSignOut)
  })

  // AC #1, the literal user path: Settings opens the Profile modal, Sign out
  // closes it, and the host underneath is already in guest state.
  it('AC #1 click-through: Settings → Profile modal → Sign out closes the modal and renders the guest CTA', async () => {
    const spy = stubFetch({ user: USER, status: 200 })
    vi.stubGlobal('fetch', spy)

    const landing = await renderAt('/')
    expect(landing.textContent).toContain('Welcome back Test Player')

    await clickButton(landing, 'Settings')
    expect(landing.textContent).toContain('Sign out')

    await clickButton(landing, 'Sign out')

    expect(landing.textContent).not.toContain('Sign out')
    expect(landing.textContent).not.toContain('Welcome back Test Player')
    expect(landing.textContent).toContain('Sign in with Google')
  })
})
