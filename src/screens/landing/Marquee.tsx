const WORDS: Array<[string, string]> = [
  ['Idiom Chain', '成语接龙'],
  ['Char Quest', '识字大冒险'],
  ['Pinyin Pop', '拼音消消乐'],
  ['Dictation Pro', '听写小达人'],
  ['Reading Nook', '阅读小书屋'],
  ['Word Factory', '组词工厂'],
  ['10 minutes a day', '每天十分钟'],
  ['Play to learn', '越玩越会说'],
]

export function Marquee() {
  const row = [...WORDS, ...WORDS]
  return (
    <div className="lz-marquee" aria-hidden="true">
      <div className="marquee-track">
        {[0, 1].map((half) => (
          <div key={half} className="lz-marquee-half">
            {row.map(([en, cn], i) => (
              <span key={`${half}-${i}`} className="lz-marquee-item">
                {en}
                <span className="lz-marquee-cn">{cn}</span>
                <span className="lz-marquee-dot" />
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
