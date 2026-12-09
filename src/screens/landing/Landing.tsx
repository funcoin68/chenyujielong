import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FUNCTIONS_URL } from '../../config'
import { navigateTo, startGoogleSignIn } from '../../auth/authStart'
import { saveOauthState } from '../../auth/oauthState'
import { fetchCurrentUser, type AuthUser } from '../../auth/sessionClient'
import { capitalizeName } from '../../lib/capitalizeName'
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
  { href: '#parents', label: 'For Parents' },
]

/**
 * Landing — the Miaoyu marketing page (redesign).
 *
 * Auth behavior is unchanged from the previous landing: session-aware header
 * (loading → welcome/Continue playing → Google sign-in), the CYJ-14
 * auth_error banner,
 * the CYJ-14 oauth-state persistence before navigating to Google, and the
 * unconfigured-FUNCTIONS_URL local-dev fallback to /lobby.
 */
export default function Landing() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [menuOpen, setMenuOpen] = useState(false)
  const [signInFailed, setSignInFailed] = useState(false)
  // CYJ-14 AC #4: the OAuth callback bounces failures back here as ?auth_error=…
  const authError = searchParams.get('auth_error')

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

  useReveal()

  const onSignIn = async () => {
    // Same real Google OAuth flow as before (CYJ-14/16): fetch the authorize
    // URL programmatically (the gateway needs the apikey header), persist the
    // state nonce durably, then navigate. Unconfigured FUNCTIONS_URL (local
    // dev) keeps the mock navigate to the lobby.
    if (FUNCTIONS_URL) {
      setSignInFailed(false)
      try {
        const redirect = await startGoogleSignIn(FUNCTIONS_URL, searchParams.get('flags'))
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
      navigate('/lobby')
    }
  }

  return (
    <div className="miaoyu" id="top">
      <header className="lz-header">
        <div className="lz-header-inner">
          <a href="#top" className="lz-brand" aria-label="Miaoyu home">
            <img src="/assets/mascot.png" alt="" className="lz-brand-mark" />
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
                <span className="lz-welcome">
                  Welcome back{' '}
                  {authUser.display_name ? capitalizeName(authUser.display_name) : authUser.email}
                </span>
                {/* CYJ-38 AC #2 / CYJ-39: inert CTA — intentionally no onClick, so
                    the URL and rendered route cannot change on click. */}
                <button type="button" className="push-btn">
                  Start Playing
                </button>
                <button
                  type="button"
                  className="push-btn"
                  onClick={() => navigate('/profile')}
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
                desktop nav has — /profile is a client-side route, so a button. */}
            {sessionStatus === 'signed-in' && (
              <button
                type="button"
                className="push-btn"
                onClick={() => {
                  setMenuOpen(false)
                  navigate('/profile')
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
        <Hero signedIn={sessionStatus === 'signed-in'} />
        <Marquee />
        {/* CYJ-49: the plaza's Pinyin Quest reuses Landing's resolved session
            state; the entry renders unconditionally (AC #1). */}
        <GamePlaza
          signedIn={sessionStatus === 'signed-in'}
          sessionReady={sessionStatus !== 'loading'}
        />
        <HowItWorks />
        <ForParents />
      </main>
      <Footer />
    </div>
  )
}
