import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { CharQuest, type QuizDirection } from './CharQuest'
import { Modal } from '../../ui/Modal'
import PinyinPop from '../PinyinPop'
import WordFactory from '../WordFactory'
import DictationPro from '../DictationPro'
import ReadingNook from '../ReadingNook'
import ReviewBook from '../ReviewBook'
import { REVIEW_BOOK_FIXTURE, dueToday } from '../../lib/reviewBook'
import { IDIOM_CHAIN_ENABLED } from '../../config'

interface Game {
  id: string
  name: string
  cn: string
  desc: string
  skill: string
  status: 'live' | 'soon'
  /** CYJ-125: renders a second "Under development" chip next to the status
      chip. Idiom Chain is live (click-through works) but still unfinished. */
  underDevelopment?: boolean
  accent: 'pink' | 'sun'
  icon: ReactNode
}

const ICON_PROPS = {
  width: 32,
  height: 32,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  viewBox: '0 0 24 24',
}

/** Easiest first; Idiom Chain is deliberately the last card (final boss). */
const GAMES: Game[] = [
  {
    id: 'chars',
    name: 'Char Quest',
    cn: '识字大冒险',
    desc: 'Pick the right character from pinyin, guess from pictures, and follow the level map from 100 characters all the way to 1,000. Try it right on this page!',
    skill: 'Characters · Pinyin',
    status: 'live',
    accent: 'sun',
    icon: (
      <svg {...ICON_PROPS}>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M8 8h8M8 12h8M8 16h5" />
      </svg>
    ),
  },
  // CYJ-49: the reverse quiz, separately labeled from the hero Char Quest,
  // rendered unconditionally (AC #1).
  {
    id: 'pinyin-quest',
    name: 'Pinyin Quest',
    cn: '拼音识字',
    desc: 'The mirror of Char Quest: read the pinyin, pick the right character from four. Signed-in rounds adapt to your last five games. Try it right on this page!',
    skill: 'Pinyin · Characters',
    status: 'live',
    accent: 'pink',
    icon: (
      <svg {...ICON_PROPS}>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 9h10M7 13h6" />
      </svg>
    ),
  },
  // CYJ-62: Pinyin Pop plays in an on-page modal; Play opens it in place with
  // no navigation. The route stays as a deep link only — a direct visit (or a
  // refresh with the URL unchanged) initializes the modal open.
  {
    id: 'pinyin',
    name: 'Pinyin Pop',
    cn: '拼音消消乐',
    desc: 'Pop every tile whose reading matches the target pinyin — tones matter! Clear the whole grid before your three hearts run out.',
    skill: 'Pinyin · Tones',
    status: 'live',
    accent: 'pink',
    icon: (
      <svg {...ICON_PROPS}>
        <circle cx="7" cy="7" r="3" />
        <circle cx="17" cy="7" r="3" />
        <circle cx="7" cy="17" r="3" />
        <circle cx="17" cy="17" r="3" />
      </svg>
    ),
  },
  // CYJ-95: Word Factory moves to the 4th tile (between Pinyin Pop and
  // Dictation Pro) and plays a local Chinese-word mockup in the shared Modal.
  // Name, label, description, factory icon, and sun accent stay unchanged.
  {
    id: 'words',
    name: 'Word Factory',
    cn: '组词工厂',
    desc: 'How many words can one character make? Fire up the word assembly line: turn 学 into 学生, 学习, 学校, 好学…',
    skill: 'Vocabulary · Word building',
    status: 'live',
    accent: 'sun',
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M3 21V10l6 4V10l6 4V6h6v15H3Z" />
      </svg>
    ),
  },
  {
    id: 'dictation',
    name: 'Dictation Pro',
    cn: '听写小达人',
    desc: 'Hear the word, write the character — like a tiny spelling bee. Missed characters auto-enter the review book and come back in 3 days.',
    skill: 'Dictation · Memory',
    status: 'live',
    accent: 'sun',
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M12 3v10" />
        <path d="M8 7a4 4 0 0 1 8 0v3a4 4 0 0 1-8 0" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    ),
  },
  // CYJ-134: Review Book 复习本 opens the CYJ-133 mockup modal in place —
  // no deep-link route (AC #4 forbids route navigation), placeholder data
  // only, so Play is never gated on sessionReady.
  {
    id: 'review',
    name: 'Review Book',
    cn: '复习本',
    desc: 'Every character you miss comes back here on a 1-day, then 3-day schedule — short, friendly flashcard sessions until it sticks.',
    skill: 'Spaced repetition · Memory',
    status: 'live',
    accent: 'pink',
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M12 5c-2-1.5-4.5-2-8-2v15c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V3c-3.5 0-6 .5-8 2Z" />
        <path d="M12 5v15" />
      </svg>
    ),
  },
  // CYJ-109: Reading Nook 阅读小书屋 flips from Coming soon to a live local
  // reading-comprehension mock in the locked shared Modal.
  {
    id: 'reading',
    name: 'Reading Nook',
    cn: '阅读小书屋',
    desc: 'Three-line stories with three questions each. The feeling of getting them all right is how reading confidence starts.',
    skill: 'Reading comprehension',
    status: 'live',
    accent: 'pink',
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M12 5c-2-1.5-4.5-2-8-2v15c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V3c-3.5 0-6 .5-8 2Z" />
        <path d="M12 5v15" />
      </svg>
    ),
  },
  {
    id: 'chain',
    name: 'Idiom Chain',
    cn: '成语接龙',
    desc: 'The final boss! Chain idioms by their last character — how many can you link in 60 seconds? Duo mode lets you race a partner.',
    skill: 'Idioms · Reflexes',
    status: 'live',
    underDevelopment: true,
    accent: 'pink',
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M4 12h5l2-3 2 6 2-3h5" />
      </svg>
    ),
  },
]

export function GamePlaza({
  signedIn,
  sessionReady,
}: {
  /** CYJ-49: Landing's already-resolved session state routes the Pinyin
      Quest between the guest deck and the adaptive next-set API. */
  signedIn: boolean
  /** Play stays disabled until the session check resolves, so a signed-in
      user is never mis-routed to the guest deck. */
  sessionReady: boolean
}) {
  const navigate = useNavigate()
  const location = useLocation()
  // CYJ-62: local open state (initial state only; the route stays the deep
  // link). Closing from a deep link returns to the landing route; on / the
  // URL is untouched.
  const [pinyinPopOpen, setPinyinPopOpen] = useState(
    () => location.pathname === '/games/pinyin-pop',
  )
  const closePinyinPop = () => {
    setPinyinPopOpen(false)
    if (location.pathname === '/games/pinyin-pop') navigate('/')
  }
  // CYJ-95/CYJ-96: Word Factory modal — same local open + deep-link close
  // pattern as Pinyin Pop above. Locked (dismissable={false}): mid-run exits
  // route through the in-game End Game confirmation.
  const [wordFactoryOpen, setWordFactoryOpen] = useState(
    () => location.pathname === '/games/word-factory',
  )
  const closeWordFactory = () => {
    setWordFactoryOpen(false)
    if (location.pathname === '/games/word-factory') navigate('/')
  }
  // CYJ-104: Dictation Pro mock run — same local open + deep-link close
  // pattern as Word Factory above, hosted in a locked shared Modal.
  const [dictationOpen, setDictationOpen] = useState(
    () => location.pathname === '/games/dictation-pro',
  )
  const closeDictation = () => {
    setDictationOpen(false)
    if (location.pathname === '/games/dictation-pro') navigate('/')
  }
  // CYJ-109: Reading Nook session — same local open + deep-link close pattern
  // as Dictation Pro above, hosted in a locked shared Modal. Local-only deck,
  // so Play is never gated on sessionReady: AC #8 forbids any authentication
  // involvement in this game.
  const [readingOpen, setReadingOpen] = useState(
    () => location.pathname === '/games/reading-nook',
  )
  const closeReading = () => {
    setReadingOpen(false)
    if (location.pathname === '/games/reading-nook') navigate('/')
  }
  // CYJ-134: Review Book placeholder session — local open state, NO deep-link
  // route (AC #4 forbids route navigation on open/close) and NO sessionReady
  // gate (placeholder deck, AC #6: no network). The due-count badge starts at
  // the fixture's due-today count and live-updates as cards are graded.
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewDueCount, setReviewDueCount] = useState(
    () => dueToday(REVIEW_BOOK_FIXTURE).length,
  )
  const closeReview = () => setReviewOpen(false)

  // CYJ-134 AC #2/#3: consumer-side body scroll lock. CYJ-132 deliberately
  // removed this lock from the shared Modal, so it must NOT return there —
  // the consumer owns it. Every exit path (✕, Esc, backdrop, Return to Game
  // Plaza) funnels through setReviewOpen(false) → effect cleanup → the saved
  // overflow value restored; GamePlaza unmount restores too.
  useEffect(() => {
    if (!reviewOpen) return
    const savedOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = savedOverflow
    }
  }, [reviewOpen])
  // CYJ-51: either playable quiz card (CYJ-49 Pinyin Quest, CYJ-51 Char
  // Quest) mounts and auto-starts inside this section on Play; "Return to
  // Game Plaza" / a confirmed end collapse it back to its idle inline state.
  // A single state guarantees only one plaza quiz is mounted at a time.
  const [activeQuest, setActiveQuest] = useState<QuizDirection | null>(null)
  // CYJ-52: bumped on every Play click and used as the quiz's React key, so
  // Play after an end/exit always REMOUNTS a fresh instance (auto-start
  // re-arms, question 1 of N renders) instead of re-setting the same latch.
  const [questSession, setQuestSession] = useState(0)

  return (
    <section id="games" className="lz-section">
      <div className="rise lz-plaza-head">
        <div>
          <p className="lz-eyebrow mono">GAME PLAZA</p>
          <h2 className="lz-h2">One plaza, every skill</h2>
        </div>
        <p className="lz-plaza-lede">
          Characters, words, sounds, reading — the full loop of learning Chinese.
          Start with characters and work your way up to the final boss: Idiom Chain.
        </p>
      </div>

      <div className="lz-plaza-grid">
        {GAMES.map((g, i) => (
          <article
            key={g.id}
            className="game-card rise lz-game-card"
            style={{ transitionDelay: `${(i % 3) * 80}ms` }}
          >
            <div className="lz-game-card-top">
              <span className={`lz-game-icon lz-game-icon--${g.accent}`}>{g.icon}</span>
              <span className="lz-game-chips">
                <span className={`game-chip ${g.status === 'live' ? 'lz-chip-live' : 'lz-chip-soon'}`}>
                  {g.status === 'live' ? 'Live' : 'Coming soon'}
                </span>
                {g.underDevelopment && (
                  <span className="game-chip lz-dev-badge">Under development</span>
                )}
              </span>
            </div>
            <h3 className="lz-game-name">
              {g.name} <span className="lz-game-cn">{g.cn}</span>
              {g.id === 'review' && (
                // CYJ-134: numeric due-count badge (mockup tile markup),
                // live-updated by ReviewBook's onDueCountChange.
                <span className="rb-due-badge mono">Due {reviewDueCount}</span>
              )}
            </h3>
            <p className="lz-game-desc">{g.desc}</p>
            <div className="lz-game-tags mono">
              <span className="lz-tag">{g.skill}</span>
            </div>
            {g.id === 'pinyin' ? (
              // CYJ-60 AC #1 / CYJ-62 AC #2: flagless Play opens the game in
              // the on-page modal without any navigation. Disabled until the
              // session check resolves so a signed-in user is never mis-routed
              // to the guest deck (same discipline as the inline quiz cards).
              <button
                type="button"
                onClick={() => setPinyinPopOpen(true)}
                disabled={!sessionReady}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'words' ? (
              <button
                type="button"
                onClick={() => setWordFactoryOpen(true)}
                disabled={!sessionReady}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'dictation' ? (
              <button
                type="button"
                onClick={() => setDictationOpen(true)}
                disabled={!sessionReady}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'reading' ? (
              // CYJ-109: Reading Nook is a local-only mock — Play opens it
              // immediately, without the sessionReady gate the backend-routed
              // games need (AC #8: no authentication involvement).
              <button
                type="button"
                onClick={() => setReadingOpen(true)}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'review' ? (
              // CYJ-134: placeholder deck, local-only — never gated on
              // sessionReady (AC #6 forbids network involvement).
              <button
                type="button"
                onClick={() => setReviewOpen(true)}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'chars' || g.id === 'pinyin-quest' ? (
              <button
                type="button"
                onClick={() => {
                  setQuestSession((n) => n + 1)
                  setActiveQuest(g.id === 'chars' ? 'char-to-pinyin' : 'pinyin-to-char')
                }}
                disabled={!sessionReady}
                className="push-btn lz-game-btn"
              >
                Play
              </button>
            ) : g.id === 'chain' ? (
              // CYJ-128: Idiom Chain is gated behind the IDIOM_CHAIN_ENABLED
              // flag (default OFF). Flag ON keeps the pre-CYJ-125 /idioms
              // click-through; flag OFF renders a dimmed, non-navigating
              // control (a span — no href, no handler) so the entry point is
              // visibly disabled rather than silently missing.
              IDIOM_CHAIN_ENABLED ? (
                <a href="/idioms" className="push-btn lz-game-btn">
                  Play multiplayer
                </a>
              ) : (
                <span
                  aria-disabled="true"
                  className="push-btn lz-game-btn lz-game-btn--disabled"
                >
                  Play multiplayer
                </span>
              )
            ) : g.status === 'live' ? (
              <a href="/idioms" className="push-btn lz-game-btn">
                Play multiplayer
              </a>
            ) : null}
          </article>
        ))}
      </div>

      {/* CYJ-49/CYJ-51: the plaza quiz play area. Mounted inside a revealed
          .rise wrapper so the CYJ-46 .rise:has(.cq-card--expanded)
          containing-block fix applies unchanged; is-in is set directly
          because this element mounts after useReveal's initial pass.
          key={questSession} (CYJ-52) forces a remount on EVERY Play click —
          direction switches and re-Plays after end/exit alike — so
          autoStartedRef resets, the auto-start effect re-fires, and no
          round state from a previous session can leak into the next. */}
      {activeQuest && (
        <div className="rise is-in lz-plaza-quest">
          <CharQuest key={questSession} signedIn={signedIn} direction={activeQuest} autoStart />
        </div>
      )}

      {/* CYJ-61/CYJ-62/CYJ-71: the Pinyin Pop game plays in the shared Modal.
          Local open state: Play opens it in place (no navigation); the route
          stays live as a deep link only — a direct visit (or refresh)
          initializes it open, and closing from that route returns to the
          landing page. Accidental dismissal mid-run silently discards
          progress, so this modal is dismissible ONLY via the in-game End
          Game button (dismissable={false} disables the ✕, Escape, and
          backdrop-click paths); the End Game button quits via the same
          close. */}
      {pinyinPopOpen && (
        <Modal
          open
          onClose={closePinyinPop}
          title="Pinyin Pop 拼音消消乐"
          dismissable={false}
        >
          <PinyinPop embedded onExit={closePinyinPop} />
        </Modal>
      )}

      {/* CYJ-95/CYJ-96: the Word Factory run plays in a non-dismissable shared
          Modal (CYJ-71 Pinyin Pop pattern) so accidental ✕/Esc/backdrop taps
          cannot discard a 10-question run; End Game routes through Word
          Factory's confirmation dialog before calling closeWordFactory. */}
      {wordFactoryOpen && (
        <Modal
          open
          onClose={closeWordFactory}
          title="Word Factory 组词工厂"
          dismissable={false}
        >
          <WordFactory embedded onExit={closeWordFactory} />
        </Modal>
      )}

      {/* CYJ-104: Dictation Pro plays a local 10-question mock run in a locked
          shared Modal; mid-run exits go through its End Game confirmation. */}
      {dictationOpen && (
        <Modal
          open
          onClose={closeDictation}
          title="Dictation Pro 听写小达人"
          dismissable={false}
        >
          <DictationPro embedded onExit={closeDictation} />
        </Modal>
      )}

      {/* CYJ-109: Reading Nook plays a local 3-question comprehension session
          in a locked shared Modal; mid-session exits go through its End Game
          confirmation. */}
      {readingOpen && (
        <Modal
          open
          onClose={closeReading}
          title="Reading Nook 阅读小书屋"
          dismissable={false}
        >
          <ReadingNook embedded onExit={closeReading} />
        </Modal>
      )}

      {/* CYJ-134: the Review Book placeholder deck plays in the DISMISSABLE
          shared Modal (default dismissable) — AC #3 explicitly requires the
          ✕, Escape, AND backdrop paths to close it and restore scrolling,
          unlike the four locked quest modals above. The in-content Return to
          Game Plaza is a fourth exit. No deep link: closing never navigates. */}
      {reviewOpen && (
        <Modal open onClose={closeReview} title="Review Book 复习本">
          <ReviewBook embedded onExit={closeReview} onDueCountChange={setReviewDueCount} />
        </Modal>
      )}
    </section>
  )
}
