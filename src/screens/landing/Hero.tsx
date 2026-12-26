import { CharQuest } from './CharQuest'

export function Hero({
  signedIn,
  levelLabel = null,
  onOpenProgress,
}: {
  signedIn: boolean
  levelLabel?: string | null
  onOpenProgress?: () => void
}) {
  return (
    <section id="play" className="lz-hero">
      <div className="lz-hero-bgword" aria-hidden="true">
        妙语连珠
      </div>

      <div className="lz-hero-grid">
        <div className="rise">
          <p className="lz-kicker mono">CHINESE, BUT A GAME</p>
          <h1 className="lz-h1">
            Already speaks <span className="txt-outline">Chinese</span>.
            <br />{' '}
            Now, learning to <span className="lz-pink">read</span>.
          </h1>
          <span className="lz-hero-cn">会讲中文，更要会读中文</span>
          <p className="lz-lede">
            Already speak Chinese at home? Miaoyu turns the words you can say
            into characters you can read — short play-first rounds, with review
            that actually sticks.{' '}
            {!signedIn && (
              <strong className="lz-hero-signup">
                Sign up — get games that adapt to your scores.
              </strong>
            )}
          </p>
          <div className="lz-hero-ctas">
            <a href="#games" className="push-btn push-btn--lg">
              Explore the Games
            </a>
            {signedIn ? (
              <button
                type="button"
                className="push-btn push-btn--ghost push-btn--lg"
                onClick={onOpenProgress}
              >
                Level {levelLabel ?? '…'}
              </button>
            ) : (
              <a href="#progress" className="push-btn push-btn--ghost push-btn--lg">
                Track your progress
              </a>
            )}
          </div>
          <dl className="lz-hero-stats">
            <div>
              <dt className="mono">Flashcards</dt>
              <dd>5000+</dd>
            </div>
            <div>
              <dt className="mono">A Round</dt>
              <dd>10 qs</dd>
            </div>
            <div>
              <dt className="mono">Sign-up Needed</dt>
              <dd>Zero</dd>
            </div>
          </dl>
        </div>

        <div className="rise">
          <CharQuest signedIn={signedIn} />
          {!signedIn && (
            <p className="lz-guest-note mono">Guest mode · scores stay on this device</p>
          )}
        </div>
      </div>
    </section>
  )
}
