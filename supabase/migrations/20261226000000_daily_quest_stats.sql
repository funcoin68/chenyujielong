-- CYJ-122: per-user/per-day/per-quest aggregates feeding the Progress
-- "This week" card. Every game_results INSERT (char-quest, pinyin-pop via
-- the same enum, dictation-pro, word-factory — ALL writers hit the table)
-- upserts one daily_quest_stats row in the same transaction via
-- track_daily_quest_stats, so the card never aggregates unbounded
-- game_results history at read time. Day boundaries are UTC: a round lands
-- in the day its timestamp falls on in UTC — this bucketing is written ONLY
-- here and in weekly_quest_stats below, so write/read cannot drift
-- (deliberate human-chosen tradeoff over Asia/Shanghai; for CST learners
-- the week boundary shifts 8h). RLS enabled with NO policies; only the
-- service role (the char-quest Edge Function) can read or write — same
-- isolation as game_results. Applied by stage 9b via
-- `supabase db push --remote=<ref> --password --yes`. Never hand-edit after
-- apply (CLAUDE.md); future changes via `supabase db diff`.

CREATE TABLE "public"."daily_quest_stats" (
  "user_id"    uuid                     NOT NULL,
  "day"        date                     NOT NULL,
  "game_enum"  public.game_type         NOT NULL,
  "rounds"     integer                  NOT NULL DEFAULT 0,
  "correct"    integer                  NOT NULL DEFAULT 0,
  "answers"    integer                  NOT NULL DEFAULT 0,
  "updated_at" timestamp WITH time zone NOT NULL DEFAULT now(),
  CONSTRAINT "daily_quest_stats_pkey" PRIMARY KEY (user_id, day, game_enum)
);

ALTER TABLE "public"."daily_quest_stats"
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."daily_quest_stats"
  ADD CONSTRAINT "daily_quest_stats_user_id_fkey" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE "public"."daily_quest_stats"
  ADD CONSTRAINT "daily_quest_stats_correct_le_answers" CHECK (correct <= answers);

-- The PK (user_id, day, game_enum) already backs both the trigger upsert
-- (point lookup) and the weekly_quest_stats read (user_id + day prefix) —
-- no additional index is needed.

-- Same-transaction aggregate: a trigger failure aborts the result insert
-- (rule 12 — a saved round without its aggregate would silently corrupt the
-- card). The duplicate-submit path inserts a SECOND game_results row with 0
-- XP; counting it as a real second round here is correct (it was a played
-- round). correct/answers come from the jsonb result map ('y' outcomes).
CREATE OR REPLACE FUNCTION public.track_daily_quest_stats()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'public', 'pg_temp'
  AS $function$
BEGIN
  INSERT INTO public.daily_quest_stats (user_id, day, game_enum, rounds, correct, answers)
  VALUES (
    NEW.user_id,
    (NEW."timestamp" AT TIME ZONE 'utc')::date,
    NEW.game_enum,
    1,
    (SELECT count(*) FROM jsonb_each_text(NEW.result) kv WHERE kv.value = 'y'),
    (SELECT count(*) FROM jsonb_each_text(NEW.result))
  )
  ON CONFLICT (user_id, day, game_enum) DO UPDATE SET
    rounds     = daily_quest_stats.rounds + EXCLUDED.rounds,
    correct    = daily_quest_stats.correct + EXCLUDED.correct,
    answers    = daily_quest_stats.answers + EXCLUDED.answers,
    updated_at = now();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER "game_results_track_daily_quest_stats"
  AFTER INSERT ON "public"."game_results"
  FOR EACH ROW EXECUTE FUNCTION public.track_daily_quest_stats();

-- One-time backfill of the CURRENT UTC week only (older weeks are never
-- read by weekly_quest_stats). Any group aggregating to NULL rounds/correct/
-- answers aborts the migration loudly (rule 12) — never a silent partial
-- backfill (same discipline as the CYJ-45 quiz-history backfill).
DO $$
DECLARE
  bad_groups integer;
BEGIN
  SELECT count(*) INTO bad_groups FROM (
    SELECT gr.user_id, (gr."timestamp" AT TIME ZONE 'utc')::date AS day, gr.game_enum
    FROM public.game_results gr
    WHERE (gr."timestamp" AT TIME ZONE 'utc')::date >= date_trunc('week', now() AT TIME ZONE 'utc')::date
    GROUP BY 1, 2, 3
    HAVING count(*) IS NULL
        OR sum((SELECT count(*) FROM jsonb_each_text(gr.result) kv WHERE kv.value = 'y')) IS NULL
        OR sum((SELECT count(*) FROM jsonb_each_text(gr.result))) IS NULL
  ) bad;
  IF bad_groups > 0 THEN
    RAISE EXCEPTION 'CYJ-122 backfill: % daily groups aggregated to NULL — aborting', bad_groups;
  END IF;
END $$;

INSERT INTO public.daily_quest_stats (user_id, day, game_enum, rounds, correct, answers)
SELECT
  gr.user_id,
  (gr."timestamp" AT TIME ZONE 'utc')::date,
  gr.game_enum,
  count(*),
  sum((SELECT count(*) FROM jsonb_each_text(gr.result) kv WHERE kv.value = 'y')),
  sum((SELECT count(*) FROM jsonb_each_text(gr.result)))
FROM public.game_results gr
WHERE (gr."timestamp" AT TIME ZONE 'utc')::date >= date_trunc('week', now() AT TIME ZONE 'utc')::date
GROUP BY 1, 2, 3
ON CONFLICT (user_id, day, game_enum) DO NOTHING;

-- The card's read path: seven rows (one per UTC week day via generate_series
-- LEFT JOIN, so an all-quiet week still yields seven rows carrying
-- today_index), each either NULL game (no activity) or one aggregate row.
-- STABLE SECURITY DEFINER with EXECUTE granted only to service_role — the
-- exact quest_set_context pattern (20261215083546_quest_set_context.sql).
-- The PK on daily_quest_stats backs the user_id + day lookup; the week
-- window is generated, never scanned from game_results.
CREATE OR REPLACE FUNCTION public.weekly_quest_stats(p_user_id uuid)
  RETURNS TABLE (
    day_index   integer,
    game_enum   public.game_type,
    rounds      integer,
    correct     integer,
    answers     integer,
    today_index integer
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
  AS $function$
  WITH week AS (
    SELECT generate_series(
      date_trunc('week', now() AT TIME ZONE 'utc')::date,
      date_trunc('week', now() AT TIME ZONE 'utc')::date + 6,
      interval '1 day'
    )::date AS day
  )
  SELECT
    (EXTRACT(ISODOW FROM w.day))::integer AS day_index,
    s.game_enum,
    s.rounds,
    s.correct,
    s.answers,
    (EXTRACT(ISODOW FROM (now() AT TIME ZONE 'utc')::date))::integer AS today_index
  FROM week w
  LEFT JOIN public.daily_quest_stats s
    ON s.user_id = p_user_id AND s.day = w.day
  ORDER BY w.day;
$function$;

-- Least privilege per the header: anon/authenticated get NOTHING on the
-- table or the function; only the service role reaches either.
REVOKE ALL ON TABLE "public"."daily_quest_stats" FROM "anon", "authenticated";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."daily_quest_stats" TO "service_role";

REVOKE ALL ON FUNCTION "public"."weekly_quest_stats"(uuid) FROM PUBLIC, "anon", "authenticated";

GRANT EXECUTE ON FUNCTION "public"."weekly_quest_stats"(uuid) TO "service_role";
