-- CYJ-105: Dictation Pro 听写小达人 — completed signed-in 10-question runs
-- persist one game_results row so history reinforcement and XP awards stay
-- separated per game. Additive enum only; matches the `supabase db diff`
-- pattern of 20261213000002_word_factory_game_type.sql.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

ALTER TYPE "public"."game_type" ADD VALUE 'dictation_pro' AFTER 'word_factory';
