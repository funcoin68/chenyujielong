-- CYJ-100: Word Factory 组词工厂 — completed signed-in runs persist a
-- game_results row so XP awards stay separated per game. Additive only; no
-- backfill needed for pre-CYJ-100 answer-only rows (CYJ-99). Matches the
-- `supabase db diff` enum pattern of 20261209120000_pinyin_pop_enum.sql.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

ALTER TYPE "public"."game_type" ADD VALUE 'word_factory' AFTER 'pinyin_pop';
