-- CYJ-126: parameterize weekly_quest_stats with p_weeks_back so the "Last
-- week" report (Landing Progress card) reads the immediately previous Mon–Sun
-- UTC window without any client-side date math — all bucketing stays in SQL,
-- written ONLY here and in the track_daily_quest_stats trigger (same
-- CYJ-122 discipline, so write/read bucketing cannot drift). weeks_back = 0
-- keeps the current-week behavior byte-identical for pre-CYJ-126 callers;
-- the Edge Function validates the range (0–8) before the RPC is ever hit.
-- today_index stays as-is: still required by the client's weekDaysFromRows
-- validation, meaningless for a past window, and ignored by the last-week
-- view. No backfill: the CYJ-122 trigger aggregates only from its deploy
-- date, so pre-existing last-week windows read as all-NULL — precisely the
-- card's designed 0%-not-omitted case. Applied by stage 9b via
-- `supabase db push --remote=<ref> --password --yes`. Never hand-edit after
-- apply (CLAUDE.md); future changes via `supabase db diff`.

-- The signature changes, so CREATE OR REPLACE would leave an orphaned
-- (uuid) overload behind — drop first, then create.
DROP FUNCTION public.weekly_quest_stats(uuid);

CREATE FUNCTION public.weekly_quest_stats(p_user_id uuid, p_weeks_back integer DEFAULT 0)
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
      date_trunc('week', now() AT TIME ZONE 'utc')::date - (p_weeks_back * 7),
      date_trunc('week', now() AT TIME ZONE 'utc')::date - (p_weeks_back * 7) + 6,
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

-- Least privilege per the CYJ-122 migration: anon/authenticated get NOTHING
-- on the function; only the service role reaches it.
REVOKE ALL ON FUNCTION "public"."weekly_quest_stats"(uuid, integer) FROM PUBLIC, "anon", "authenticated";

GRANT EXECUTE ON FUNCTION "public"."weekly_quest_stats"(uuid, integer) TO "service_role";
