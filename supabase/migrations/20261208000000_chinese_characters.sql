-- CYJ-40: chinese_characters — first dictionary-backed data entity.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.
-- Never hand-edit after apply (CLAUDE.md); future changes via `supabase db diff`.

create table public.chinese_characters (
  character text primary key,
  pinyin text[] not null,
  complexity integer not null check (complexity between 1 and 10)
);

-- RLS enabled with NO policies: only the service role (admin tooling such
-- as tools/ingest-chinese-characters.ts, and later the Edge Functions) can
-- read or write — same pattern as users/sessions/rooms above.
alter table public.chinese_characters enable row level security;
