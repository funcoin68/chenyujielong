import { describe, it, expect } from 'vitest'
import {
  buildAuthorizeUrl,
  generateState,
  handleCallback,
} from './flow'
import { SESSION_COOKIE, hashSessionToken } from './session'
import type { GoogleClaims } from './googleIdToken'

const APP = 'https://idiom.example.com'

const CLAIMS: GoogleClaims = {
  sub: 'google-sub-1',
  iss: 'https://accounts.google.com',
  aud: 'client-id',
  exp: 9999999999,
  email: 'player@example.com',
  name: 'Test Player',
  picture: 'https://example.com/p.png',
}

function query(init: Record<string, string>): URLSearchParams {
  return new URLSearchParams(init)
}

function sessionCookieValue(setCookies: string[]): string | undefined {
  return setCookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`))
}

describe('buildAuthorizeUrl', () => {
  it('targets Google with the authorization-code parameters', () => {
    const url = new URL(
      buildAuthorizeUrl({ clientId: 'cid', redirectUri: 'https://f.example/cb', state: 'st' }),
    )
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe('cid')
    expect(url.searchParams.get('redirect_uri')).toBe('https://f.example/cb')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe('st')
    expect(url.searchParams.get('scope')).toContain('openid')
    expect(url.searchParams.get('scope')).toContain('email')
  })

  it('generates unique URL-safe state values', () => {
    const a = generateState()
    expect(a).not.toBe(generateState())
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('handleCallback — Google error branch (AC #4)', () => {
  it('redirects to the login page with an error indicator and issues NO session', async () => {
    const decision = await handleCallback({
      query: query({ error: 'access_denied' }),
      stateCookie: 'whatever',
      claims: null,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=access_denied`)
    expect(sessionCookieValue(decision.setCookies)).toBeUndefined()
    expect(decision.session).toBeUndefined()
    expect(decision.userUpsert).toBeUndefined()
  })

  it('CYJ-85: a legacy composite state on the error branch never appends a flags param', async () => {
    const state = 'random.legacy%2Cparams'
    const decision = await handleCallback({
      query: query({ error: 'access_denied', state }),
      stateCookie: state,
      claims: null,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=access_denied`)
  })
})

describe('handleCallback — state validation', () => {
  // CYJ-8: failures must land back on the app with a visible error (AC #5),
  // not a raw 401 JSON page.
  it('redirects a state mismatch to the app with auth_error and no session', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'from-google' }),
      stateCookie: 'from-cookie',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=state_mismatch`)
    expect(sessionCookieValue(decision.setCookies)).toBeUndefined()
    expect(decision.session).toBeUndefined()
  })

  it('redirects a missing state cookie to the app with auth_error', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'from-google' }),
      stateCookie: undefined,
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=state_mismatch`)
    expect(decision.session).toBeUndefined()
  })
})

describe('handleCallback — client-stored state (CYJ-14)', () => {
  // AC #2 (server hop): browsers that block the third-party state cookie
  // send no cyj_oauth_state cookie; the client-verified `stored` value the
  // app route supplies takes its place.
  it('accepts a matching storedState with no state cookie and issues a session', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: undefined,
      storedState: 'st',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(new URL(decision.redirect!).pathname).toBe('/')
    expect(decision.session).toBeDefined()
    expect(sessionCookieValue(decision.setCookies)).toBeDefined()
  })

  it('rejects a mismatched storedState with no state cookie — no session', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'from-google' }),
      stateCookie: undefined,
      storedState: 'from-storage',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=state_mismatch`)
    expect(decision.session).toBeUndefined()
  })

  // Cookie-first precedence: when both channels arrive, the cookie is the
  // expected value and the stored param cannot override a cookie mismatch.
  it('cookie present wins over storedState when both are given', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      storedState: 'other',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(new URL(decision.redirect!).pathname).toBe('/')
    expect(decision.session).toBeDefined()
  })

  it('still mismatches when neither cookie nor storedState is present', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: undefined,
      storedState: undefined,
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.redirect).toBe(`${APP}/?auth_error=state_mismatch`)
    expect(decision.session).toBeUndefined()
  })
})

describe('handleCallback — invalid ID token (AC #3)', () => {
  it('redirects to the app with auth_error and NO session cookie when token verification failed', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      claims: null,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=invalid_token`)
    expect(sessionCookieValue(decision.setCookies)).toBeUndefined()
    expect(decision.session).toBeUndefined()
    expect(decision.userUpsert).toBeUndefined()
  })

  it('rejects a verified token that carries no email', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      claims: { ...CLAIMS, email: undefined },
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.redirect).toBe(`${APP}/?auth_error=invalid_token`)
    expect(decision.session).toBeUndefined()
  })
})

describe('handleCallback — success (AC #1, AC #2)', () => {
  it('upserts a google-provider user with null password hash and issues a session', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(new URL(decision.redirect!).pathname).toBe('/')

    // AC #2: the upsert payload creates a google user with no password hash.
    // (Returning users hit the same upsert keyed on email — PostgREST
    // merge-duplicates reuses the row instead of inserting, covering AC #1.)
    expect(decision.userUpsert).toEqual({
      email: 'player@example.com',
      display_name: 'Test Player',
      avatar_url: 'https://example.com/p.png',
      auth_provider: 'google',
      password_hash: null,
    })

    // AC #1: an httpOnly session cookie is set, and its stored hash matches
    // the cookie token — the DB never sees the raw token.
    const cookie = sessionCookieValue(decision.setCookies)
    expect(cookie).toBeDefined()
    expect(cookie).toContain('HttpOnly')
    const token = cookie!.split(';')[0].slice(`${SESSION_COOKIE}=`.length)
    expect(decision.session).toBeDefined()
    expect(decision.session!.tokenHash).toBe(await hashSessionToken(token))
    expect(decision.session!.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  // CYJ-85: an in-flight OAuth sign-in started before deploy may return a
  // legacy composite state (`<random>.<encoded-flags>`). Verbatim CSRF
  // comparison still accepts it, but the retired flags echo is gone.
  it('CYJ-85: a legacy composite state still passes CSRF validation and redirects with a session token and no flags param', async () => {
    const state = 'random.legacy%2Cparams'
    const decision = await handleCallback({
      query: query({ code: 'c', state }),
      stateCookie: state,
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.session).toBeDefined()
    expect(sessionCookieValue(decision.setCookies)).toBeDefined()
    const redirect = new URL(decision.redirect!)
    expect(redirect.search).toBe('')
    expect(redirect.searchParams.get('flags')).toBeNull()
    expect(new URLSearchParams(redirect.hash.slice(1)).get('cyj_session')).toBeTruthy()
    expect(redirect.searchParams.get('cyj_session')).toBeNull()
  })

  // CYJ-15 AC #1: the client holds no third-party-readable credential after
  // sign-in (the HttpOnly cookie is on the functions domain and cross-site
  // requests never carry it), so the success redirect must hand the raw
  // session token to the app URL, where the Landing consumes it and attaches it
  // as the x-cyj-session header on /auth/me. It rides in the URL FRAGMENT,
  // never the query string — a query param would log the long-lived bearer
  // token in server access logs, address-bar history, and Referer headers.
  it('carries the raw session token on the success redirect', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    expect(decision.status).toBe(302)
    expect(decision.session).toBeDefined()
    const redirect = new URL(decision.redirect!)
    const cookie = sessionCookieValue(decision.setCookies)!
    const cookieToken = cookie.split(';')[0].slice(`${SESSION_COOKIE}=`.length)
    expect(new URLSearchParams(redirect.hash.slice(1)).get('cyj_session')).toBe(cookieToken)
    // never the query string — that is the access-log/history/Referer leak
    expect(redirect.searchParams.get('cyj_session')).toBeNull()
    expect(redirect.pathname).toBe('/')
  })

  // Failure branches issue no token — a failed sign-in must never look signed
  // in (the error contract stays exactly the CYJ-8 shape).
  it('issues no cyj_session on the Google-error redirect', async () => {
    const decision = await handleCallback({
      query: query({ error: 'access_denied', state: 'st' }),
      stateCookie: 'st',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    const failRedirect = new URL(decision.redirect!)
    expect(failRedirect.searchParams.get('cyj_session')).toBeNull()
    expect(failRedirect.hash).not.toContain('cyj_session')
    expect(decision.session).toBeUndefined()
  })

  it('issues no cyj_session on the state_mismatch redirect', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'wrong' }),
      stateCookie: 'st',
      claims: CLAIMS,
      appBaseUrl: APP,
    })
    const failRedirect = new URL(decision.redirect!)
    expect(failRedirect.searchParams.get('cyj_session')).toBeNull()
    expect(failRedirect.hash).not.toContain('cyj_session')
    expect(decision.session).toBeUndefined()
  })

  it('issues no cyj_session on the invalid_token redirect', async () => {
    const decision = await handleCallback({
      query: query({ code: 'c', state: 'st' }),
      stateCookie: 'st',
      claims: null,
      appBaseUrl: APP,
    })
    const failRedirect = new URL(decision.redirect!)
    expect(failRedirect.searchParams.get('cyj_session')).toBeNull()
    expect(failRedirect.hash).not.toContain('cyj_session')
    expect(decision.session).toBeUndefined()
  })
})
