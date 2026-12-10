-- CYJ-84: server-derived CharQuest XP awards on public.game_results.
-- Existing rows default to xp_awarded = 0 and set_key = NULL (no retroactive
-- XP). RLS stays enabled with NO policies; only the service role touches it.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

ALTER TABLE "public"."game_results"
  ADD COLUMN "set_key" text,
  ADD COLUMN "set_difficulty" text,
  ADD COLUMN "xp_awarded" integer NOT NULL DEFAULT 0;

ALTER TABLE "public"."game_results"
  ADD CONSTRAINT "game_results_set_difficulty_check" CHECK ((set_difficulty IN ('easy', 'medium', 'hard'))),
  ADD CONSTRAINT "game_results_xp_awarded_check" CHECK ((xp_awarded >= 0));

-- Partial unique index: one XP-earning completion per (user, game, set).
-- WHERE xp_awarded > 0 keeps pre-CYJ-84 rows (xp_awarded = 0) and 0-XP
-- repeats from blocking a learner's first XP-earning completion; concurrent
-- duplicate submits lose the race with 23505 and record 0 XP instead.
CREATE UNIQUE INDEX "game_results_first_xp_award_idx" ON "public"."game_results" USING btree (user_id, game_enum, set_key) WHERE (xp_awarded > 0);
