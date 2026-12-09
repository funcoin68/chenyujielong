// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { speakChinese } from './speech'

// jsdom implements neither speechSynthesis nor SpeechSynthesisUtterance, so
// every test installs its own mocks on the global; afterEach unstubs them so
// no mock leaks into other test files.

interface UtteranceLike {
  text: string
  lang: string
  voice: unknown
}

function installSpeechMock(opts: { voices?: { name: string; lang: string }[] } = {}) {
  const speak = vi.fn()
  const cancel = vi.fn()
  const utterances: UtteranceLike[] = []
  class MockUtterance {
    text: string
    lang = ''
    voice: unknown = null
    constructor(text: string) {
      this.text = text
      utterances.push(this)
    }
  }
  const speechSynthesis = {
    speak,
    cancel,
    getVoices: () => opts.voices ?? [],
  }
  vi.stubGlobal('speechSynthesis', speechSynthesis)
  vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)
  return { speak, cancel, utterances, MockUtterance }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('speakChinese', () => {
  it('cancels the current utterance, then speaks the text as a zh-CN utterance', () => {
    const { speak, cancel, utterances } = installSpeechMock()
    speakChinese('甲')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledTimes(1)
    // AC #3: cancel must happen BEFORE the new speak — restart semantics.
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(
      speak.mock.invocationCallOrder[0],
    )
    expect(utterances).toHaveLength(1)
    expect(utterances[0].text).toBe('甲')
    expect(utterances[0].lang).toBe('zh-CN')
  })

  it('assigns a zh voice when getVoices() returns one (zh-CN or zh-TW)', () => {
    const { utterances } = installSpeechMock({
      voices: [
        { name: 'Samantha', lang: 'en-US' },
        { name: 'Ting-Ting', lang: 'zh-TW' },
      ],
    })
    speakChinese('好')
    expect(utterances[0].voice).toMatchObject({ name: 'Ting-Ting', lang: 'zh-TW' })
  })

  it('re-click restarts: a second call cancels again and speaks a new utterance', () => {
    const { speak, cancel, utterances } = installSpeechMock()
    speakChinese('甲')
    speakChinese('甲')
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(utterances).toHaveLength(2)
    expect(utterances[0]).not.toBe(utterances[1])
  })

  it('still speaks with lang=zh-CN when no zh voice is available (AC #4)', () => {
    const { speak, utterances } = installSpeechMock({ voices: [] })
    expect(() => speakChinese('甲')).not.toThrow()
    expect(speak).toHaveBeenCalledTimes(1)
    expect(utterances[0].lang).toBe('zh-CN')
    expect(utterances[0].voice).toBeNull()
  })

  it('is a silent no-op when speechSynthesis is undefined (AC #4)', () => {
    vi.stubGlobal('SpeechSynthesisUtterance', class {})
    // speechSynthesis deliberately NOT installed.
    expect(() => speakChinese('甲')).not.toThrow()
  })

  it('is a silent no-op when SpeechSynthesisUtterance is undefined (AC #4)', () => {
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn(),
      cancel: vi.fn(),
      getVoices: () => [],
    })
    // SpeechSynthesisUtterance deliberately NOT installed.
    expect(() => speakChinese('甲')).not.toThrow()
  })

  it('swallows an engine throw from speak() without rethrowing (AC #4)', () => {
    const { cancel } = installSpeechMock()
    // Make the second call's speak() throw by replacing it after install.
    const synth = (
      globalThis as unknown as {
        speechSynthesis: { speak: ReturnType<typeof vi.fn> }
      }
    ).speechSynthesis
    synth.speak.mockImplementation(() => {
      throw new Error('engine exploded')
    })
    expect(cancel).not.toHaveBeenCalled()
    expect(() => speakChinese('甲')).not.toThrow()
    expect(cancel).toHaveBeenCalledTimes(1)
  })
})
