-- CYJ-45: denormalized per-round game results — ONE game_results row per
-- finished round: user_id (session-derived), timestamp, game_enum
-- ('char_quest'), result (jsonb mapping each quizzed character to 'y'/'n'),
-- score (text, "N/M"). REPLACES the CYJ-41 quiz_sessions /
-- quiz_character_results pair, which is DROPPED below (approved proposal:
-- single store, no dual-write; the game_type enum is kept — game_results
-- references it). RLS enabled with NO policies: only the service role (the
-- char-quest Edge Function) can read or write — same isolation as
-- users/sessions/rooms/chinese_characters.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

DROP TABLE "public"."quiz_character_results";

DROP TABLE "public"."quiz_sessions";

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

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."game_results" TO "anon", "authenticated";

REVOKE ALL ON TABLE "public"."game_results" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."game_results" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."game_results" TO "service_role";
