/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import Profile from './Profile'
import { Modal } from '../ui/Modal'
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
// fixture leakage is visible.
const MEI = {
  id: 'u-mei',
  email: 'mei@example.com',
  display_name: 'mei chen',
  avatar_url: null as string | null,
}

/** URL-routed fetch stub: /auth/me is driven by `me`, progress returns 60 XP,
 *  everything else 401s. */
function urlRoutedStub(me: () => Promise<Response>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return me()
    if (url.includes('/char-quest/progress')) {
      return Promise.resolve(new Response(JSON.stringify({ totalXp: 60 }), { status: 200 }))
    }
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

// CYJ-77: Profile is modal content now — this host mirrors how Landing and
// Lobby host it (shared Modal + local open state + onClose), and the
// "Open profile" button stands in for the real entry points.
function ProfileHost() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open profile
      </button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Profile">
          <Profile onClose={() => setOpen(false)} />
        </Modal>
      )}
      <UrlProbe />
    </>
  )
}

async function renderProfileHost() {
  vi.stubGlobal('localStorage', memoryStorage())
  // CYJ-26 cache discipline: never let a previous test's session state leak.
  invalidateSessionCache()
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="*" element={<ProfileHost />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  return container
}

async function openProfile(container: HTMLElement) {
  const entry = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Open profile',
  )
  expect(entry).toBeDefined()
  await act(async () => {
    entry!.click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
})

// The old mock identity (src/mock/data.ts PROFILE) — none of these may ever
// render in the profile modal.
const FIXTURE_STRINGS = ['Wei', 'wei@gmail.com', 'Member since', 'Games played', '一心一意']

function expectNoFixtureContent(container: HTMLElement) {
  for (const s of FIXTURE_STRINGS) expect(container.textContent).not.toContain(s)
}

describe('Profile modal open/close (CYJ-77)', () => {
  it('entry-point click opens the dialog with profile content; the URL stays on /', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    await openProfile(container)

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('.profile-name')?.textContent).toBe('Mei Chen')
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expectNoFixtureContent(container)
  })

  it('the modal ✕ close affordance dismisses the dialog with no route change', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    const close = container.querySelector<HTMLButtonElement>('.modal-close')
    expect(close).not.toBeNull()
    await act(async () => {
      close!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })

  it('a signed-out session closes the modal instead of rendering profile content', async () => {
    vi.stubGlobal(
      'fetch',
      urlRoutedStub(() => Promise.resolve(new Response('{"error":"no session"}', { status: 401 }))),
    )
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('.profile-name')).toBeNull()
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    expectNoFixtureContent(container)
  })

  it('loading: a never-settling /auth/me renders no profile fields inside the dialog', async () => {
    vi.stubGlobal('fetch', urlRoutedStub(() => new Promise<Response>(() => {})))
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('.profile-name')).toBeNull()
    expect(dialog!.querySelector('.profile-meta')).toBeNull()
    expectNoFixtureContent(container)
  })

  it('Sign out clears the client session and closes the modal', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    const signOut = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Sign out',
    )
    expect(signOut).toBeDefined()
    await act(async () => {
      signOut!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })
})

describe('Profile signed-in render inside the modal (CYJ-77)', () => {
  it('renders display name (capitalized), email, and avatar from the /me 200', async () => {
    vi.stubGlobal(
      'fetch',
      signedInStub({ avatar_url: 'https://cdn.example.com/mei.png' }),
    )
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('.profile-name')?.textContent).toBe('Mei Chen')
    expect(dialog.querySelector('.profile-meta')?.textContent).toBe('mei@example.com')
    const img = dialog.querySelector('.profile-avatar-img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe('https://cdn.example.com/mei.png')
    expectNoFixtureContent(container)
  })

  it('a null avatar_url renders the PlayerAvatar fallback and no <img>', async () => {
    vi.stubGlobal('fetch', signedInStub({ avatar_url: null }))
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('.player-avatar')?.textContent).toBe('M')
    expect(dialog.querySelector('img')).toBeNull()
    expectNoFixtureContent(container)
  })
})

describe('Profile failure visibility inside the modal (CYJ-77)', () => {
  it('/auth/me 500 renders a visible error state with no identity fields or fixture data', async () => {
    vi.stubGlobal(
      'fetch',
      urlRoutedStub(() => Promise.resolve(new Response('{"error":"boom"}', { status: 500 }))),
    )
    const container = await renderProfileHost()
    await openProfile(container)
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
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load your profile",
    )
    expect(warn).toHaveBeenCalled()
    expectNoFixtureContent(container)
  })

  it('a network throw is a visible error, not a blank panel', async () => {
    vi.stubGlobal('fetch', urlRoutedStub(() => Promise.reject(new TypeError('Failed to fetch'))))
    const container = await renderProfileHost()
    await openProfile(container)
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
    const container = await renderProfileHost()
    await openProfile(container)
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

describe('CYJ-79 learner-led goal and skill preferences', () => {
  it('selects a neutral goal and skill level visibly, persists across modal close/reopen, and updates on change', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.textContent).not.toMatch(/\bages?\s*\d+/i)

    const goalGroup = dialog.querySelector('[aria-label="Practice goal"]')!
    const skillGroup = dialog.querySelector('[aria-label="Skill level"]')!
    expect(goalGroup).not.toBeNull()
    expect(skillGroup).not.toBeNull()

    const chip = (group: Element, label: string) =>
      Array.from(group.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!

    // Defaults render as neutral skill choices, never age bands.
    expect(goalGroup.textContent).toContain('Characters')
    expect(skillGroup.textContent).toContain('Starter')

    await act(async () => {
      chip(goalGroup, 'Idioms').click()
      chip(skillGroup, 'Confident').click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })

    expect(chip(goalGroup, 'Idioms').getAttribute('aria-pressed')).toBe('true')
    expect(chip(skillGroup, 'Confident').getAttribute('aria-pressed')).toBe('true')
    expect(chip(goalGroup, 'Characters').getAttribute('aria-pressed')).toBe('false')
    expect(JSON.parse(localStorage.getItem('miaoyu-learning-prefs')!)).toEqual({
      goal: 'idioms',
      skill: 'confident',
    })

    // Close and reopen the modal: the selection stays visibly checked.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.modal-close')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    await openProfile(container)
    await flushMicrotasks()

    const reopened = container.querySelector('[role="dialog"]')!
    const reopenedGoal = reopened.querySelector('[aria-label="Practice goal"]')!
    const reopenedSkill = reopened.querySelector('[aria-label="Skill level"]')!
    expect(chip(reopenedGoal, 'Idioms').getAttribute('aria-pressed')).toBe('true')
    expect(chip(reopenedSkill, 'Confident').getAttribute('aria-pressed')).toBe('true')

    // Changing the selection updates both the UI and the stored preference.
    await act(async () => {
      chip(reopenedGoal, 'Pinyin & tones').click()
      chip(reopenedSkill, 'Building').click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(chip(reopenedGoal, 'Pinyin & tones').getAttribute('aria-pressed')).toBe('true')
    expect(chip(reopenedSkill, 'Building').getAttribute('aria-pressed')).toBe('true')
    expect(JSON.parse(localStorage.getItem('miaoyu-learning-prefs')!)).toEqual({
      goal: 'pinyin',
      skill: 'building',
    })
  })
})

describe('CYJ-87 Profile pop-out content and controls', () => {
  it('renders every required Profile section and control without renaming', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const titleId = dialog.getAttribute('aria-labelledby')!
    expect(dialog.querySelector(`#${CSS.escape(titleId)}`)?.textContent).toBe('Profile')
    expect(dialog.querySelector<HTMLButtonElement>('.modal-close')?.getAttribute('aria-label')).toBe(
      'Close',
    )

    const identity = dialog.querySelector('.profile-identity')!
    expect(identity.textContent).toContain('Mei Chen')
    expect(identity.textContent).toContain('mei@example.com')
    expect(identity.querySelector('.player-avatar')?.textContent).toBe('M')

    expect(dialog.querySelector('#profile-settings-heading')?.textContent).toBe('Settings')
    const checkboxes = Array.from(
      dialog.querySelectorAll<HTMLInputElement>('.profile-setting input[type="checkbox"]'),
    )
    expect(
      checkboxes.map((input) => ({
        label: input.parentElement?.textContent?.trim(),
        checked: input.checked,
      })),
    ).toEqual([
      { label: 'Sound', checked: true },
      { label: 'Vibration', checked: true },
      { label: 'Suggestion chips', checked: true },
    ])

    const language = dialog.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!
    expect(language).not.toBeNull()
    expect(language.value).toBe('zh')
    expect(language.selectedOptions[0]?.textContent).toBe('中文')

    const pressedIn = (groupLabel: string) =>
      Array.from(
        dialog.querySelectorAll<HTMLButtonElement>(`[aria-label="${groupLabel}"] button`),
      ).map((b) => ({ label: b.textContent?.trim(), pressed: b.getAttribute('aria-pressed') }))
    expect(pressedIn('Practice goal')).toEqual([
      { label: 'Characters', pressed: 'true' },
      { label: 'Pinyin & tones', pressed: 'false' },
      { label: 'Idioms', pressed: 'false' },
    ])
    expect(pressedIn('Skill level')).toEqual([
      { label: 'Starter', pressed: 'true' },
      { label: 'Building', pressed: 'false' },
      { label: 'Confident', pressed: 'false' },
    ])
    expect(
      Array.from(dialog.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'Sign out',
      ),
    ).toBe(true)
  })

  it('toggling Sound, Vibration, and Suggestion chips updates their checked state without touching stored learning prefs', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    const checkbox = (label: string) =>
      Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
        (input) => input.parentElement?.textContent?.trim() === label,
      )!

    const language = dialog.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!
    expect(localStorage.getItem('miaoyu-learning-prefs')).toBeNull()

    await act(async () => {
      checkbox('Sound').click()
      checkbox('Vibration').click()
      checkbox('Suggestion chips').click()
      language.value = 'en'
      language.dispatchEvent(new Event('change', { bubbles: true }))
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })

    expect(checkbox('Sound').checked).toBe(false)
    expect(checkbox('Vibration').checked).toBe(false)
    expect(checkbox('Suggestion chips').checked).toBe(false)
    expect(language.value).toBe('en')
    expect(localStorage.getItem('miaoyu-learning-prefs')).toBeNull()

    await act(async () => {
      checkbox('Sound').click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(checkbox('Sound').checked).toBe(true)
    expect(localStorage.getItem('miaoyu-learning-prefs')).toBeNull()

    // Closing and reopening preserves the default checkbox/language behavior
    // (uncontrolled defaults) and leaves the stored learning prefs untouched.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.modal-close')!.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    await openProfile(container)
    await flushMicrotasks()

    const reopened = container.querySelector('[role="dialog"]')!
    expect(reopened.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true)
    expect(reopened.querySelector<HTMLSelectElement>('select[aria-label="Language"]')?.value).toBe(
      'zh',
    )
    expect(localStorage.getItem('miaoyu-learning-prefs')).toBeNull()
  })
})

describe('CYJ-89 Profile Your Progress section', () => {
  function stubWithProgress(totalXp: number) {
    return vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({ user: MEI }), { status: 200 }))
      }
      if (url.includes('/char-quest/progress')) {
        return Promise.resolve(new Response(JSON.stringify({ totalXp }), { status: 200 }))
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
    })
  }

  it('renders the live learner level panel inside Your Progress even without Landing (e.g. Lobby)', async () => {
    vi.stubGlobal('fetch', stubWithProgress(60))
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    const section = dialog.querySelector('#profile-progress')!
    expect(section).not.toBeNull()
    expect(section.querySelector('#profile-progress-heading')?.textContent).toBe('Your Progress')
    // CYJ-110: 60 XP renders Level 1.6 under the threshold curve.
    expect(section.textContent).toContain('Level 1.6')
    expect(section.textContent).toContain('40 XP to Level 2')
    expect(section.querySelector('progress')?.value).toBe(60)
  })

  it('scrollToProgress scrolls #profile-progress into view once the signed-in profile mounts', async () => {
    const original = Element.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    try {
      vi.stubGlobal('fetch', stubWithProgress(120))
      const container = document.createElement('div')
      const root = createRoot(container)
      roots.push(root)
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/']}>
            <Modal open onClose={() => {}} title="Profile">
              <Profile onClose={() => {}} scrollToProgress />
            </Modal>
            <UrlProbe />
          </MemoryRouter>,
        )
        for (let i = 0; i < 10; i++) await Promise.resolve()
      })

      const section = container.querySelector('#profile-progress')!
      expect(section).not.toBeNull()
      // CYJ-110: 120 XP is 13% of the 100→250 band → Level 2.1.
      expect(section.textContent).toContain('Level 2.1')
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'start' })
      expect(scrollSpy.mock.contexts).toContain(section)
      expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})

describe('CYJ-90 Profile pop-out scrolling and pinned close', () => {
  it('scrolling the Profile body reveals Sign out while the close control dismisses without navigation', async () => {
    vi.stubGlobal('fetch', signedInStub())
    const container = await renderProfileHost()
    await openProfile(container)
    await flushMicrotasks()

    const dialog = container.querySelector('[role="dialog"]')!
    const header = dialog.querySelector('.modal-header')!
    const body = dialog.querySelector<HTMLElement>('.modal-body')!
    const close = header.querySelector<HTMLButtonElement>('.modal-close')!

    // The close control lives in the pinned header outside the scrollable
    // body, so scrolling long content can never carry it out of view.
    expect(header.querySelector('.modal-title')?.textContent).toBe('Profile')
    expect(body.contains(header)).toBe(false)
    expect(body.contains(close)).toBe(false)
    expect(body.querySelector('#profile-progress')?.textContent).toContain('Level 1.6')
    const signOut = Array.from(body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Sign out',
    )
    expect(signOut).toBeDefined()

    // Scrolling the body leaves the panel itself and the pinned header untouched.
    await act(async () => {
      body.scrollTop = 1000
      body.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(body.scrollTop).toBe(1000)
    expect(dialog.scrollTop).toBe(0)
    expect(close.disabled).toBe(false)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    // Existing settings selection state and Your Progress content are intact.
    const goalGroup = body.querySelector('[aria-label="Practice goal"]')!
    const idioms = Array.from(goalGroup.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Idioms',
    )!
    await act(async () => {
      idioms.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(idioms.getAttribute('aria-pressed')).toBe('true')
    expect(body.querySelector('#profile-progress-heading')?.textContent).toBe('Your Progress')

    // Dismissal via the pinned ✕ closes the dialog without navigating.
    await act(async () => {
      close.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[data-testid="url-probe"]')?.textContent).toBe('/')
  })
})
