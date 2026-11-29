-- Strong's dictionary (Hebrew, Aramaic and Greek), behind the "@" menu.
-- Reference content like the Bible tables: any signed-in user reads it, only
-- scripts/seed-strong.mjs (direct connection) writes it.

create table public.strong_entries (
  id text primary key,                -- 'H430' / 'G26'
  language text not null,             -- 'heb' | 'grc'
  number integer not null,
  lemma text not null,
  transliteration text,
  pronunciation text,
  part_of_speech text,
  is_aramaic boolean not null default false,
  origin text,
  name_meaning text,
  definition text,
  en_kjv text,
  related text[] not null default '{}',
  -- Folded forms (no accents/diacritics) of the lemma and transliterations.
  search_keys text[] not null default '{}',
  -- Folded Portuguese definition, for "@strong amor".
  definition_folded text not null default ''
);

create index strong_entries_search_keys on public.strong_entries using gin (search_keys);

alter table public.strong_entries enable row level security;

create policy strong_entries_select on public.strong_entries
  for select to authenticated using (true);
