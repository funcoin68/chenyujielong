-- CYJ-127: Reading Nook story bank — 300 tiered Chinese passages + their
-- comprehension questions. RLS enabled with NO policies on both tables: only
-- the service role (the reading-nook Edge Function) can read or write —
-- anon/authenticated clients get nothing (same isolation as
-- word_factory_words). Tier-specific question counts (2/3/4/4/5/6) and the
-- no-pinyin/no-English rule are DB-enforced here (CHECK constraints + a
-- deferred constraint trigger), with the seed migration's DO-block assertion
-- as the final loud check (rule 12). Applied by stage 9b via
-- `supabase db push --remote=<ref> --password --yes`. Never hand-edit after
-- apply (CLAUDE.md); future changes via `supabase db diff`.

CREATE TABLE "public"."reading_nook_stories" (
  "id"         uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "title"      text                     NOT NULL,
  "body"       text                     NOT NULL,
  "tier"       integer                  NOT NULL,
  "created_at" timestamp WITH time zone NOT NULL DEFAULT now(),
  CONSTRAINT "reading_nook_stories_pkey" PRIMARY KEY (id),
  CONSTRAINT "reading_nook_stories_tier_check" CHECK ((tier BETWEEN 1 AND 6)),
  CONSTRAINT "reading_nook_stories_title_check" CHECK ((length(btrim(title)) > 0) AND (title !~ '[A-Za-z]')),
  CONSTRAINT "reading_nook_stories_body_check" CHECK ((length(btrim(body)) > 0) AND (body !~ '[A-Za-z]'))
);

CREATE TABLE "public"."reading_nook_questions" (
  "id"            uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "story_id"      uuid                     NOT NULL,
  "position"      integer                  NOT NULL,
  "prompt"        text                     NOT NULL,
  "options"       text[]                   NOT NULL,
  "correct_index" integer                  NOT NULL,
  CONSTRAINT "reading_nook_questions_pkey" PRIMARY KEY (id),
  CONSTRAINT "reading_nook_questions_story_id_fkey" FOREIGN KEY (story_id) REFERENCES public.reading_nook_stories(id) ON DELETE CASCADE,
  CONSTRAINT "reading_nook_questions_position_check" CHECK ((position >= 1)),
  CONSTRAINT "reading_nook_questions_prompt_check" CHECK ((length(btrim(prompt)) > 0) AND (prompt !~ '[A-Za-z]')),
  CONSTRAINT "reading_nook_questions_options_check" CHECK ((array_length(options, 1) = 4) AND (array_to_string(options, '') !~ '[A-Za-z]')),
  CONSTRAINT "reading_nook_questions_correct_index_check" CHECK ((correct_index BETWEEN 0 AND 3)),
  CONSTRAINT "reading_nook_questions_story_id_position_key" UNIQUE (story_id, position)
);

CREATE INDEX "reading_nook_stories_tier_idx" ON "public"."reading_nook_stories" USING btree (tier);
CREATE INDEX "reading_nook_questions_story_id_idx" ON "public"."reading_nook_questions" USING btree (story_id);

-- Per-row question-count checks cannot work during seeding (the Nth row only
-- exists after the inserts), so the count-vs-tier invariant is a DEFERRED
-- CONSTRAINT TRIGGER: it fires at COMMIT, when every story's full question
-- set is visible. The seed's DO-block asserts the same counts independently,
-- so a trigger bug can never pass silently (rule 12).
CREATE OR REPLACE FUNCTION "public"."reading_nook_question_count_check"() RETURNS trigger
LANGUAGE "plpgsql" AS $func$
BEGIN
  IF (
    SELECT count(*) FROM public.reading_nook_questions
    WHERE story_id = COALESCE(NEW.story_id, OLD.story_id)
  ) <> (
    CASE (
      SELECT tier FROM public.reading_nook_stories
      WHERE id = COALESCE(NEW.story_id, OLD.story_id)
    )
      WHEN 1 THEN 2
      WHEN 2 THEN 3
      WHEN 3 THEN 4
      WHEN 4 THEN 4
      WHEN 5 THEN 5
      WHEN 6 THEN 6
    END
  ) THEN
    RAISE EXCEPTION 'reading_nook story % question count does not match its tier', COALESCE(NEW.story_id, OLD.story_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END $func$;

CREATE CONSTRAINT TRIGGER "reading_nook_question_count"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."reading_nook_questions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "public"."reading_nook_question_count_check"();

ALTER TABLE "public"."reading_nook_stories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."reading_nook_questions" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."reading_nook_stories" FROM "anon", "authenticated";
REVOKE ALL ON TABLE "public"."reading_nook_questions" FROM "anon", "authenticated";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."reading_nook_stories" TO "service_role";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."reading_nook_questions" TO "service_role";
