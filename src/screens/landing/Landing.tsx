import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { FUNCTIONS_URL } from '../../config'
import { navigateTo, startGoogleSignIn } from '../../auth/authStart'
import { saveOauthState } from '../../auth/oauthState'
import { fetchCurrentUser, onSessionChange, type AuthUser } from '../../auth/sessionClient'
import { saveSessionToken } from '../../auth/sessionToken'
import { capitalizeName } from '../../lib/capitalizeName'
import { learnerLevelForXp } from '../../lib/progress/learnerLevel.ts'
import { useLearnerProgress } from '../../quest/useLearnerProgress'
import { Modal } from '../../ui/Modal'
import Profile from '../Profile'
import { GoogleMark } from './GoogleMark'
import { Hero } from './Hero'
import { Marquee } from './Marquee'
import { GamePlaza } from './GamePlaza'
import { HowItWorks } from './HowItWorks'
import { ForParents } from './ForParents'
import { Footer } from './Footer'
import { useReveal } from './useReveal'
import './Landing.css'

const NAV = [
  { href: '#play', label: 'Play' },
  { href: '#games', label: 'Games' },
  { href: '#how', label: 'How It Works' },
  { href: '#progress', label: 'Progress' },
]

/**
 * Landing — the Miaoyu marketing page (redesign).
 *
 * Auth behavior is unchanged from the previous landing: session-aware header
 * (loading → welcome/Continue playing → Google sign-in), the CYJ-14
 * auth_error banner,
 * the CYJ-14 oauth-state persistence before navigating to Google, and the
 * unconfigured-FUNCTIONS_URL local-dev fallback to /idioms.
 *
 * CYJ-55: the OAuth success redirect lands HERE (flow.ts 302s to `/`), so the
 * cyj_session fragment-consumption effect moved here from Lobby — the token
 * must be stored before the session fetch runs.
 */
export default function Landing() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const [menuOpen, setMenuOpen] = useState(false)
  const [signInFailed, setSignInFailed] = useState(false)
  // CYJ-77: the profile is a modal now (CYJ-60/61 Pinyin Pop pattern). The
  // /profile route is gone from App.tsx — the catch-all renders Landing, so a
  // direct visit (or refresh) initializes the modal open and the URL replaces
  // back to / (end state: Landing with the modal open).
  const [profileOpen, setProfileOpen] = useState(() => location.pathname === '/profile')
  // CYJ-89: set only by the hero Level button so the Profile modal scrolls
  // its Your Progress section into view; Settings opens at the top.
  const [profileScrollToProgress, setProfileScrollToProgress] = useState(false)
  const openProfile = (scrollToProgress = false) => {
    setProfileScrollToProgress(scrollToProgress)
    setProfileOpen(true)
  }
  useEffect(() => {
    if (location.pathname === '/profile') navigate('/', { replace: true })
  }, [location.pathname, navigate])
  // CYJ-14 AC #4: the OAuth callback bounces failures back here as ?auth_error=…
  const authError = searchParams.get('auth_error')

  // CYJ-15: the sign-in success redirect hands the raw session token in a
  // #cyj_session URL FRAGMENT (flow.ts — a query string would leak the
  // long-lived token into server logs/history/Referer). Consume it BEFORE the
  // session fetch below, store it durably so fetchCurrentUser attaches it as
  // the x-cyj-session header, and strip it via a router replace before it
  // lands in browser history — the token is a one-shot hand-off, not a
  // bookmarkable credential. Stripping is NOT flag-gated: the invariant must
  // hold unconditionally, so a token-bearing URL never sits in the address
  // bar/history. CYJ-55: the success redirect lands on /, so this effect
  // lives on Landing (moved verbatim from Lobby.tsx); the replace preserves
  // location.state, so a one-shot notice handed over via router state (CYJ-28)
  // survives the strip. Separate from the fetch effect so stripping the
  // fragment (a location change) cannot retrigger the fetch.
  useEffect(() => {
    const token = new URLSearchParams(location.hash.slice(1)).get('cyj_session')
    if (!token) return
    saveSessionToken(token)
    navigate(location.pathname + location.search, { replace: true, state: location.state })
  }, [location, navigate])

  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [sessionStatus, setSessionStatus] = useState<'loading' | 'signed-out' | 'signed-in'>(
    'loading',
  )
  useEffect(() => {
    let cancelled = false
    fetchCurrentUser().then((user) => {
      if (cancelled) return
      setAuthUser(user)
      setSessionStatus(user ? 'signed-in' : 'signed-out')
    })
    return () => {
      cancelled = true
    }
  }, [])

  // CYJ-119: sign-out is a session event, not a navigation — the Profile
  // modal's Sign out calls signOutClient(), which notifies this subscriber
  // synchronously (after the token is already gone), so the header and every
  // signed-in section flip to guest state in the same render. Fetch-free:
  // the click already knows the answer, so no /me round-trip follows.
  useEffect(
    () =>
      onSessionChange(() => {
        setAuthUser(null)
        setSessionStatus('signed-out')
      }),
    [],
  )

  useReveal()

  // CYJ-56: the desktop nav and the mobile menu render the SAME greeting
  // string — one expression guarantees identical case/spacing in both.
  const welcomeName =
    sessionStatus === 'signed-in' && authUser
      ? authUser.display_name
        ? capitalizeName(authUser.display_name)
        : authUser.email
      : null

  // CYJ-89: one XP fetch shared by the hero Level button and #progress panel.
  const progress = useLearnerProgress(sessionStatus === 'signed-in', authUser?.id ?? null)
  const heroLevelLabel =
    progress.state.status === 'ready'
      ? learnerLevelForXp(progress.state.totalXp).levelLabel
      : null

  const onSignIn = async () => {
    // Same real Google OAuth flow as before (CYJ-14/16): fetch the authorize
    // URL programmatically (the gateway needs the apikey header), persist the
    // state nonce durably, then navigate. Unconfigured FUNCTIONS_URL (local
    // dev) keeps the mock navigate to the idiom lobby.
    if (FUNCTIONS_URL) {
      setSignInFailed(false)
      try {
        const redirect = await startGoogleSignIn(FUNCTIONS_URL)
        const state = new URL(redirect).searchParams.get('state')
        if (state) {
          try {
            saveOauthState(state)
          } catch (err) {
            console.warn('onSignIn: could not persist oauth state, using cookie flow only', err)
          }
        } else {
          console.warn('onSignIn: auth start redirect missing state param')
        }
        navigateTo(redirect)
      } catch (err) {
        console.warn('onSignIn: auth start failed', err)
        setSignInFailed(true)
      }
    } else {
      navigate('/idioms')
    }
  }

  return (
    <div className="miaoyu" id="top">
      <header className="lz-header">
        <div className="lz-header-inner">
          <a href="#top" className="lz-brand" aria-label="Miaoyu home">
            <img
              src="/assets/mascot.png"
              alt="Miaomiao the dragon, site mascot"
              className="lz-brand-mark"
            />
            <span className="lz-brand-name">
              妙语
              <span className="lz-brand-tag">PLAY &amp; LEARN</span>
            </span>
          </a>

          <nav className="lz-nav" aria-label="Main navigation">
            {NAV.map((item) => (
              <a key={item.href} href={item.href} className="lz-nav-link">
                {item.label}
              </a>
            ))}
            {sessionStatus === 'signed-in' && authUser ? (
              <>
                <span className="lz-welcome">Welcome back {welcomeName}</span>
                {/* CYJ-38 AC #2 / CYJ-39: inert CTA — intentionally no onClick, so
                    the URL and rendered route cannot change on click. */}
                <button type="button" className="push-btn">
                  Start Playing
                </button>
                <button
                  type="button"
                  className="push-btn"
                  onClick={() => openProfile()}
                >
                  Settings
                </button>
              </>
            ) : sessionStatus === 'loading' ? (
              <p className="lz-status" role="status">
                Loading…
              </p>
            ) : (
              <button type="button" className="push-btn push-btn--ghost landing-google" onClick={onSignIn}>
                <GoogleMark />
                Sign in with Google
              </button>
            )}
            {sessionStatus !== 'signed-in' && (
              <a href="#play" className="push-btn lz-cta">
                Start Playing
              </a>
            )}
          </nav>

          <button
            type="button"
            className="push-btn push-btn--ghost lz-menu-btn"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </div>

        {menuOpen && (
          <nav className="lz-menu" aria-label="Mobile navigation">
            {/* CYJ-56: signed-in mobile menu shows the same "Welcome back
                <display_name>" the desktop nav shows (shared welcomeName). */}
            {sessionStatus === 'signed-in' && authUser && (
              <span className="lz-welcome">Welcome back {welcomeName}</span>
            )}
            {NAV.map((item) => (
              <a key={item.href} href={item.href} onClick={() => setMenuOpen(false)}>
                {item.label}
              </a>
            ))}
            {sessionStatus === 'signed-out' && (
              <button
                type="button"
                className="push-btn push-btn--ghost landing-google"
                onClick={() => {
                  setMenuOpen(false)
                  void onSignIn()
                }}
              >
                <GoogleMark />
                Sign in with Google
              </button>
            )}
            <a href="#play" onClick={() => setMenuOpen(false)} className="push-btn">
              Start Playing
            </a>
            {/* CYJ-53: signed-in mobile menu gains the same Settings control the
                desktop nav has — CYJ-77: it opens the profile modal (the URL
                stays put), no /profile route involved. */}
            {sessionStatus === 'signed-in' && (
              <button
                type="button"
                className="push-btn"
                onClick={() => {
                  setMenuOpen(false)
                  openProfile()
                }}
              >
                Settings
              </button>
            )}
          </nav>
        )}
      </header>

      {authError && (
        <p className="lz-banner" role="alert">
          Sign-in failed ({authError}). Please try again.
        </p>
      )}
      {signInFailed && (
        <p className="lz-banner" role="alert">
          Sign-in failed. Please try again.
        </p>
      )}

      <main>
        {/* CYJ-43: the session state Landing already resolved decides whether
            the hero CTA fetches the next-set API or plays the local deck. */}
        <Hero
          signedIn={sessionStatus === 'signed-in'}
          levelLabel={heroLevelLabel}
          onOpenProgress={() => openProfile(true)}
        />
        <Marquee />
        {/* CYJ-49: the plaza's Pinyin Quest reuses Landing's resolved session
            state; the entry renders unconditionally (AC #1). */}
        <GamePlaza
          signedIn={sessionStatus === 'signed-in'}
          sessionReady={sessionStatus !== 'loading'}
        />
        <HowItWorks />
        <ForParents
          signedIn={sessionStatus === 'signed-in'}
          userId={authUser?.id ?? null}
          progress={progress}
        />
      </main>
      <Footer />

      {/* CYJ-77 — the profile opens as a modal overlay (CYJ-60/61 Pinyin Pop
          pattern); dismissal via ✕, Esc, or backdrop returns to this screen
          with no route change. */}
      {profileOpen && (
        <Modal open onClose={() => setProfileOpen(false)} title="Profile">
          <Profile
            onClose={() => setProfileOpen(false)}
            scrollToProgress={profileScrollToProgress}
            progress={progress}
          />
        </Modal>
      )}
    </div>
  )
}
