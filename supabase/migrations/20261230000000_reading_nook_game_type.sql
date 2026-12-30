-- CYJ-127: Reading Nook 阅读小书屋 — completed signed-in rounds persist a
-- game_results row so XP awards stay separated per game. Additive only.
-- PG forbids ALTER TYPE ... ADD VALUE and use of the new value inside the
-- same transaction, so the enum value ships in its own file BEFORE the
-- tables/seed migrations that reference it (word-factory precedent:
-- 20261213000002_word_factory_game_type.sql). Matches the `supabase db diff`
-- enum pattern. Applied by stage 9b via
-- `supabase db push --remote=<ref> --password --yes`. Never hand-edit after
-- apply (CLAUDE.md); future changes via `supabase db diff`.

ALTER TYPE "public"."game_type" ADD VALUE 'reading_nook' AFTER 'dictation_pro';
