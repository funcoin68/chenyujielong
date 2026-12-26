const STEPS = [
  {
    n: '01',
    title: 'A quest a day',
    cn: '每天一关',
    desc: 'Ten minutes a day: one round of characters you can already say — now practice recognizing them on sight. Short enough to fit into any routine, long enough to stick.',
  },
  {
    n: '02',
    title: 'Combo & level up',
    cn: '连击升级',
    desc: 'Streaks earn confetti; leveling up unlocks new character sets and reading stages. You’ll find yourself asking for “one more round.”',
  },
  {
    n: '03',
    title: 'Wrong answers come back',
    cn: '错字回头考',
    desc: 'Missed characters and idioms go straight into a review book, then return after 1 day and 3 days — spaced repetition beats forgetting.',
  },
]

export function HowItWorks() {
  return (
    <section id="how" className="lz-how">
      <div className="lz-section">
        <div className="rise">
          <p className="lz-eyebrow mono">HOW IT WORKS</p>
          <h2 className="lz-h2 lz-how-h2">
            Play is the hook. <span className="txt-outline">Review is the engine.</span>
          </h2>
        </div>

        <div className="lz-steps">
          {STEPS.map((s, i) => (
            <div
              key={s.n}
              className="game-card rise lz-step"
              style={{ transitionDelay: `${i * 90}ms` }}
            >
              <span className="lz-step-n mono">{s.n}</span>
              <h3 className="lz-h3">
                {s.title} <span className="lz-step-cn">{s.cn}</span>
              </h3>
              <p className="lz-step-desc">{s.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
