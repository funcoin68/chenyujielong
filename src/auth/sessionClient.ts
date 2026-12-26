/**
 * Client-side session lookup for the CYJ-7 OAuth flow (CYJ-8, CYJ-15).
 * Client-only: deliberately NOT in src/lib/, which is shared verbatim with
 * the Deno Edge Function (onboarding pack §6).
 */
import { FUNCTIONS_URL, SUPABASE_ANON_KEY } from '../config'
import { clearSessionToken, readSessionToken } from './sessionToken'

export interface AuthUser {
  id: string
  email: string
  display_name: string | null
  avatar_url: string | null
}

/** CYJ-54: the tri-state result of a session lookup — what a session-gated
 * screen (e.g. /profile) needs to distinguish "not signed in" (redirect)
 * from "auth broken" (visible error) instead of re-deriving status from a
 * null user. */
export type SessionOutcome =
  | { kind: 'signed-in'; user: AuthUser }
  | { kind: 'signed-out' }
  | { kind: 'error' }

/** CYJ-26: module-level session cache, keyed on the stored token so an OAuth
 * hand-off (token change) naturally misses. `user: null` entries are the
 * definitive signed-out state (only ever written by a 401), never a cached
 * transient failure. */
interface SessionCache {
  token: string | null
  user: AuthUser | null
}
let cached: SessionCache | null = null
// In-flight dedupe: concurrent mounts (Landing + Lobby pattern) share one
// promise, so the whole navigation sequence costs one GET /auth/me. The
// in-flight promise is token-keyed too (review round): a token change
// mid-flight (OAuth hand-off saves a new token, signOutClient clears the old
// one while a slow /me is pending) must not hand the caller the OLD token's
// in-flight promise and its stale identity.
let inflight: Promise<AuthUser | null> | null = null
let inflightToken: string | null = null

/** Test + sign-out hook: drop the cached session AND any in-flight request,
 * so a later caller never inherits a dangling promise (a test that stubbed
 * /auth/me with a never-settling response, or a sign-out racing a slow read).
 * Dropping the reference is safe: results are written token-keyed, so a
 * late-settling old request can only populate a cache entry that a token
 * clear/sign-out has already made unreachable. */
export function invalidateSessionCache(): void {
  cached = null
  inflight = null
  inflightToken = null
}

/** CYJ-119: session-change listeners. signOutClient publishes synchronously
 * AFTER the token and cache are cleared, so a listener-triggered re-render
 * can never observe (or re-send) the old session. */
type SessionChangeListener = () => void
const sessionChangeListeners = new Set<SessionChangeListener>()

/** Subscribe to session changes (currently: sign-out only — the OAuth
 * sign-in path lands via a full navigation, so screens mount fresh). Returns
 * an unsubscribe function so a React effect can register/cleanup in one
 * expression. The name is generic on purpose: a future sign-in publisher
 * doesn't require an API rename. */
export function onSessionChange(listener: SessionChangeListener): () => void {
  sessionChangeListeners.add(listener)
  return () => {
    sessionChangeListeners.delete(listener)
  }
}

/** CYJ-26: client-side sign-out — clear the stored token AND the cached /me
 * lookup so the next navigation re-resolves from scratch (AC #3). There is no
 * server-side revoke endpoint at the mock tier; clearing the client session
 * matches the current behavior.
 * CYJ-119: notify subscribers synchronously after the clear, so every mounted
 * session-aware screen flips to guest state in the same render — no reload,
 * no refetch. */
export function signOutClient(): void {
  clearSessionToken()
  invalidateSessionCache()
  for (const listener of sessionChangeListeners) listener()
}

/**
 * Resolve the stored session token to the signed-in user. CYJ-15: the client
 * attaches the raw token as the x-cyj-session header because the HttpOnly
 * cyj_session cookie lives on the functions domain and browsers blocking
 * third-party cookies never send it on this cross-site fetch — the header
 * travels regardless (the cookie is kept as defense-in-depth for browsers
 * that allow it; the Edge Function prefers the cookie when both arrive).
 * The anon key rides in the apikey header per the CYJ-9 transport pattern
 * (the gateway rejects a query-param apikey).
 *
 * Any failure — no session, expired, network down — resolves to null so
 * callers fall back to the mock identity. Failures that mean broken auth
 * infrastructure (network throw, malformed 200) also warn, so with
 * flag-cyj-7 on "auth broken" is distinguishable from "not signed in"
 * (rule 12); a plain 401 stays quiet — it is the normal signed-out path —
 * but clears the stored token so a wrong/expired token never lingers.
 *
 * The "auth configured?" guard lives HERE (one home): a caller that forgets
 * it would otherwise fetch `<undefined>/auth/me` and fail silently (rule 12).
 *
 * CYJ-26: sequential navigations reuse the token-keyed cache (one /me request
 * per session, not one per screen mount); concurrent mounts share the
 * in-flight promise. Caching rules (failures are never cached as success):
 * a 200 with a user caches it; a 401 caches the definitive signed-out state
 * (and clears the stored token, as before); network throws, non-ok non-401s
 * and malformed 200s cache nothing — the next call retries so transient
 * failures stay visible (rule 12).
 */
export async function fetchCurrentUser(): Promise<AuthUser | null> {
  if (!FUNCTIONS_URL) return null
  const token = readSessionToken()
  if (inflight && inflightToken === token) return inflight
  if (cached && cached.token === token) return cached.user
  const promise = requestCurrentUser(token)
  // Track a finally-wrapped copy for clearing, but hand callers the raw
  // promise: requestCurrentUser never rejects, and this keeps the caller-
  // visible resolution timing identical to the pre-cache implementation
  // (screen-test act() flushes sit exactly at the microtask boundary). The
  // `inflight === tracked` check stops a late-settling OLD request (dropped
  // from `inflight` by invalidateSessionCache or superseded by a token change
  // on the fast-path guard above) from nulling out a NEWER in-flight request.
  const tracked = promise.finally(() => {
    if (inflight === tracked) {
      inflight = null
      inflightToken = null
    }
  })
  inflight = tracked
  inflightToken = token
  return promise
}

async function requestCurrentUser(token: string | null): Promise<AuthUser | null> {
  const outcome = await requestSessionOutcome(token)
  if (outcome.kind === 'signed-in') {
    cached = { token, user: outcome.user }
    return outcome.user
  }
  if (outcome.kind === 'signed-out') {
    // The 401 is the definitive signed-out state, not a transient failure:
    // cache it so re-navigating while signed out doesn't refetch. Safe even
    // though the token was just cleared — the key mismatch on the next read
    // simply falls through to one clean signed-out fetch.
    cached = { token, user: null }
    return null
  }
  return null
}

/**
 * CYJ-54: tri-state session resolver for session-gated screens (Profile).
 * Shares the exact request path with fetchCurrentUser but deliberately has
 * NO cache and no in-flight dedupe — Profile mounts once per navigation (the
 * CYJ-26 cache answers sequential mounts of the same session, which Profile
 * doesn't have), and its signed-out vs error distinction must never be
 * flattened into a cached null. Unconfigured FUNCTIONS_URL (local dev)
 * resolves signed-out, matching fetchCurrentUser's null so the caller's
 * signed-out path (redirect) applies there too.
 */
export async function fetchSessionOutcome(): Promise<SessionOutcome> {
  if (!FUNCTIONS_URL) return { kind: 'signed-out' }
  return requestSessionOutcome(readSessionToken())
}

/**
 * The shared /auth/me transport. Never rejects: 401 → signed-out (the stored
 * token is cleared, as before); 200 with a user → signed-in (avatar URL
 * https-validated); non-ok non-401, network throw, and malformed 200 →
 * error. The malformed-200 and network-throw cases warn (rule 12), exactly
 * as fetchCurrentUser always has; a non-ok non-401 stays quiet, matching
 * fetchCurrentUser's silent null. Cache writes are the caller's job.
 */
async function requestSessionOutcome(token: string | null): Promise<SessionOutcome> {
  try {
    const res = await fetch(`${FUNCTIONS_URL}/auth/me`, {
      credentials: 'include',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        ...(token ? { 'x-cyj-session': token } : {}),
      },
    })
    if (res.status === 401) {
      clearSessionToken()
      return { kind: 'signed-out' }
    }
    if (!res.ok) return { kind: 'error' }
    const body = await res.json()
    const user = body?.user
    if (!user) {
      console.warn('fetchCurrentUser: 200 response without a user payload')
      return { kind: 'error' }
    }
    return { kind: 'signed-in', user: { ...user, avatar_url: httpsUrlOrNull(user.avatar_url) } }
  } catch (err) {
    console.warn('fetchCurrentUser: session fetch failed', err)
    return { kind: 'error' }
  }
}

/**
 * Avatar URLs originate from Google ID-token claims via the auth Edge
 * Function (Google hosts them on *.googleusercontent.com over https). Accept
 * only https: URLs so a weakened server path can never push an arbitrary
 * scheme (javascript:, data:) into <img src>.
 */
function httpsUrlOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}
