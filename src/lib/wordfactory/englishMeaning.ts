/**
 * Han-character detection + English-only meaning validation (CYJ-101).
 * Shared verbatim between Vitest and Node/Deno tooling — no client-only imports.
 */

/**
 * CJK Unified Ideographs Ext-A (U+3400–U+4DBF), Unified (U+4E00–U+9FFF),
 * Compatibility (U+F900–U+FAFF), plus astral CJK blocks (U+20000–U+2FA1F).
 * The BMP ranges mirror the Postgres CHECK regex in
 * supabase/migrations/20261213000003_word_factory_english_meanings.sql.
 */
export const HAN_RE = /[㐀-䶿一-鿿豈-﫿\u{20000}-\u{2FA1F}]/u

export function hasHanCharacters(text: string): boolean {
  return HAN_RE.test(text)
}

/** Non-empty after trim and free of Han characters — never a mixed-language gloss. */
export function isEnglishOnlyMeaning(meaning: unknown): boolean {
  return typeof meaning === 'string' && meaning.trim().length > 0 && !HAN_RE.test(meaning)
}
