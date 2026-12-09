/**
 * CYJ-57: client-only Web Speech helper for click-to-pronounce. Deliberately
 * NOT in src/lib/, which is shared verbatim with the Deno Edge Function
 * (onboarding pack §6) — speechSynthesis exists only in the browser.
 *
 * Contract: never throws, never renders an error state. Missing
 * speechSynthesis / SpeechSynthesisUtterance, or any engine throw, is a
 * silent no-op.
 */
export function speakChinese(text: string): void {
  if (typeof window === 'undefined') return
  if (!window.speechSynthesis) return
  if (typeof SpeechSynthesisUtterance === 'undefined') return
  try {
    // Unconditional cancel-before-speak makes a re-click restart the
    // utterance — no speaking-state tracking needed.
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'zh-CN'
    // Chrome populates voices async, but setting lang is sufficient for
    // engine selection — no onvoiceschanged listener (keeps tests
    // deterministic).
    const zh = window.speechSynthesis
      .getVoices()
      .find((voice) => voice.lang.toLowerCase().startsWith('zh'))
    if (zh) utterance.voice = zh
    window.speechSynthesis.speak(utterance)
  } catch {
    // Engine threw (e.g. cancel() during a pending speak) — stay silent.
  }
}
