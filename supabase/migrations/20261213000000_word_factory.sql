-- CYJ-99: Word Factory word bank + learner answer history.
-- RLS enabled with NO policies on both tables: only the service role (the
-- word-factory Edge Function) can read or write — anon/authenticated clients
-- get nothing (same isolation as users/sessions/game_results/chinese_characters).
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

CREATE TABLE "public"."word_factory_words" (
  "word"       text    NOT NULL,
  "meaning"    text    NOT NULL,
  "candidates" text[]  NOT NULL,
  "complexity" integer NOT NULL,
  CONSTRAINT "word_factory_words_pkey" PRIMARY KEY (word),
  CONSTRAINT "word_factory_words_meaning_check" CHECK ((length(btrim(meaning)) > 0)),
  CONSTRAINT "word_factory_words_complexity_check" CHECK ((complexity BETWEEN 1 AND 3))
);

CREATE TABLE "public"."word_factory_answers" (
  "id"          uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "user_id"     uuid                     NOT NULL,
  "word"        text                     NOT NULL,
  "correct"     boolean                  NOT NULL,
  "answered_at" timestamp WITH time zone NOT NULL,
  "created_at"  timestamp WITH time zone NOT NULL DEFAULT now(),
  CONSTRAINT "word_factory_answers_pkey" PRIMARY KEY (id),
  CONSTRAINT "word_factory_answers_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE,
  CONSTRAINT "word_factory_answers_word_fkey" FOREIGN KEY (word) REFERENCES public.word_factory_words(word)
);

CREATE INDEX "word_factory_answers_user_answered_idx" ON "public"."word_factory_answers" USING btree (user_id, answered_at DESC);
CREATE INDEX "word_factory_answers_user_word_answered_idx" ON "public"."word_factory_answers" USING btree (user_id, word, answered_at DESC);

ALTER TABLE "public"."word_factory_words" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."word_factory_answers" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."word_factory_words" FROM "anon", "authenticated";
REVOKE ALL ON TABLE "public"."word_factory_answers" FROM "anon", "authenticated";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."word_factory_words" TO "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."word_factory_answers" TO "service_role";
