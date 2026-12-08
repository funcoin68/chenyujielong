-- CYJ-45: denormalized per-round game results — ONE game_results row per
-- finished round: user_id (session-derived), timestamp, game_enum
-- ('char_quest'), result (jsonb mapping each quizzed character to 'y'/'n'),
-- score (text, "N/M"). Existing CYJ-41 quiz_sessions /
-- quiz_character_results history is BACKFILLED into game_results below so
-- next-set selection keeps every user's history (AC #5); the old tables are
-- RETAINED (RLS, no policies — unreachable) and their DROP is deferred to a
-- follow-up migration pending explicit human confirmation. RLS enabled with
-- NO policies: only the service role (the char-quest Edge Function) can read
-- or write — same isolation as users/sessions/rooms/chinese_characters.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

CREATE TABLE "public"."game_results" (
  "id"        uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"   uuid                     NOT NULL,
  "timestamp" timestamp WITH time zone NOT NULL,
  "game_enum" public.game_type         NOT NULL,
  "result"    jsonb                    NOT NULL,
  "score"     text                     NOT NULL,
  CONSTRAINT "game_results_pkey" PRIMARY KEY (id)
);

ALTER TABLE "public"."game_results"
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."game_results"
  ADD CONSTRAINT "game_results_score_check" CHECK ((score ~ '^\d+/\d+$'));

ALTER TABLE "public"."game_results"
  ADD CONSTRAINT "game_results_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

CREATE INDEX game_results_user_timestamp_idx ON public.game_results USING btree (user_id, "timestamp" DESC);

-- Backfill CYJ-41 history (review round 1): one game_results row per old
-- quiz session so existing users keep feeding next-set selection (AC #5)
-- instead of silently reverting to zero rows. score becomes "N/M" text with
-- N = that session's y-count (correct outcomes) and M = its total outcome
-- count, so backfilled rows obey the SAME "N = y-count" invariant
-- parseResultBody enforces for new writes — the old points-based
-- quiz_sessions.score (10 per correct) is deliberately NOT reused, and the
-- result satisfies game_results_score_check either way. A session with no
-- outcome rows aggregates to NULL and aborts the migration loudly (rule 12)
-- — never a silent partial backfill.
INSERT INTO public.game_results (user_id, "timestamp", game_enum, result, score)
SELECT
  s.user_id,
  s.played_at,
  s.game_type,
  (SELECT jsonb_object_agg(c.character, CASE WHEN c.correct THEN 'y' ELSE 'n' END)
     FROM public.quiz_character_results c
    WHERE c.session_id = s.id),
  (SELECT count(*) FROM public.quiz_character_results c
     WHERE c.session_id = s.id AND c.correct)::text || '/' ||
  (SELECT count(*) FROM public.quiz_character_results c WHERE c.session_id = s.id)
FROM public.quiz_sessions s;

-- Least privilege per the header: anon/authenticated get NOTHING (Supabase
-- default privileges would otherwise grant full DML); RLS-with-no-policies
-- stays as the second layer, not the only one.
REVOKE ALL ON TABLE "public"."game_results" FROM "anon", "authenticated";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."game_results" TO "service_role";
