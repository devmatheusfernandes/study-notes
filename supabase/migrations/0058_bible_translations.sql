-- Several Bible translations, step (a): the registry plus a `translation_id`
-- on every table that holds translation-specific text. Nothing observable
-- changes — every existing row becomes 'nwtsty-T' (the Portuguese Study Bible
-- this app has always shipped), and every reader keeps reading it.
--
-- The primary keys are NOT touched here (`id` alone is still unique). The
-- migration that accompanies the first second translation must change them
-- on bible_verses (id -> (translation_id, id)) AND on bible_footnotes,
-- bible_study_notes, bible_outline (plus its parent_id self-FK) and
-- bible_appendices, whose ids come from the source file and would collide;
-- until then a second set of rows can't exist,
-- so nothing can be duplicated by the search/read paths below.
--
-- Public reference content like the rest of the Bible tables: any signed-in
-- user reads it, writes only through the service role / import actions.

create table if not exists public.bible_translations (
  id text primary key,                       -- '<symbol>-<language letter>', e.g. 'nwtsty-T'
  symbol text not null,                      -- JW publication symbol: nwtsty, nwt, Rbi8, bi12
  meps_language integer not null,            -- MepsLanguageIndex as JW Library stores it (English = 0, Portuguese = 5; checked against jwlibrary_usermarks / jwpub_publications)
  language_code text not null,               -- JW language letter: E, T, S…
  name text not null,
  kind text not null default 'study' check (kind in ('study', 'reference')),
  -- Highlights are anchored by word index, so they only carry across editions
  -- whose text is identical; this groups those editions.
  text_family text not null,
  capabilities jsonb not null default '{}'::jsonb,
  source_checksum text,
  source_modified timestamptz,
  size_bytes bigint,
  status text not null default 'importing' check (status in ('importing', 'ready', 'failed')),
  imported_at timestamptz
);

alter table public.bible_translations enable row level security;

drop policy if exists "bible_translations_read_authenticated" on public.bible_translations;
create policy "bible_translations_read_authenticated" on public.bible_translations
  for select to authenticated using (true);

insert into public.bible_translations
  (id, symbol, meps_language, language_code, name, kind, text_family, capabilities, status, imported_at)
values
  ('nwtsty-T', 'nwtsty', 5, 'T', 'Tradução do Novo Mundo (edição de estudo)', 'study', 'nwt-2015-T',
   '{"footnotes": true, "studyNotes": true, "crossReferences": true, "outline": true, "appendices": true}'::jsonb,
   'ready', now())
on conflict (id) do nothing;

alter table public.bible_verses       add column if not exists translation_id text not null default 'nwtsty-T';
alter table public.bible_footnotes    add column if not exists translation_id text not null default 'nwtsty-T';
alter table public.bible_study_notes  add column if not exists translation_id text not null default 'nwtsty-T';
alter table public.bible_outline      add column if not exists translation_id text not null default 'nwtsty-T';
alter table public.bible_appendices   add column if not exists translation_id text not null default 'nwtsty-T';
-- Only source = 'nwt' rows belong to a translation; 'extended' (per verse,
-- translation-independent) just carries the default and is never filtered.
alter table public.bible_cross_references add column if not exists translation_id text not null default 'nwtsty-T';

create index if not exists bible_verses_translation_chapter_idx
  on public.bible_verses(translation_id, book_order, chapter, verse);

-- Bible search stays Portuguese-only (no English search, by decision), so the
-- RPC is pinned to the Portuguese translation: once a second one exists the
-- same query must not return its rows as duplicates.
create or replace function public.search_bible_verses(
  query_text text,
  max_results int default 20,
  result_offset int default 0
)
returns table (
  id integer,
  book text,
  book_order integer,
  chapter integer,
  verse integer,
  text text,
  headline text,
  rank real
)
language plpgsql
stable
set search_path = public
as $$
declare
  tsq tsquery;
  trimmed_query text := trim(coalesce(query_text, ''));
begin
  if trimmed_query ~ '"' and trimmed_query !~ '[&|!]' then
    tsq := public.pt_exact_tsquery(trimmed_query);
    if tsq is null then
      return;
    end if;

    return query
    with hits as (
      select v.id, v.book, v.book_order, v.chapter, v.verse, v.text,
             ts_rank(v.search_vector_exact, tsq) as rank
      from public.bible_verses v
      where v.translation_id = 'nwtsty-T' and v.search_vector_exact @@ tsq
      order by ts_rank(v.search_vector_exact, tsq) desc, v.id
      limit greatest(max_results, 0) offset greatest(result_offset, 0)
    )
    select h.id, h.book, h.book_order, h.chapter, h.verse, h.text,
           ts_headline(
             'public.pt_simple_unaccent', coalesce(h.text, ''), tsq,
             E'StartSel=\x01, StopSel=\x02, MaxFragments=1, MinWords=12, MaxWords=36, ShortWord=2'
           ),
           h.rank
    from hits h
    order by h.rank desc, h.id;
    return;
  end if;

  if trimmed_query ~ '[&|!]' then
    tsq := public.pt_advanced_tsquery(trimmed_query);
  else
    tsq := websearch_to_tsquery('public.pt_unaccent', trimmed_query);

    if tsq is null or not exists (
      select 1 from public.bible_verses v
      where v.translation_id = 'nwtsty-T' and v.search_vector @@ tsq
    ) then
      tsq := public.pt_or_tsquery(trimmed_query);
    end if;
  end if;

  if tsq is null then
    return;
  end if;

  return query
  with hits as (
    select v.id, v.book, v.book_order, v.chapter, v.verse, v.text,
           ts_rank(v.search_vector, tsq) as rank
    from public.bible_verses v
    where v.translation_id = 'nwtsty-T' and v.search_vector @@ tsq
    order by ts_rank(v.search_vector, tsq) desc, v.id
    limit greatest(max_results, 0) offset greatest(result_offset, 0)
  )
  select h.id, h.book, h.book_order, h.chapter, h.verse, h.text,
         ts_headline(
           'public.pt_unaccent', coalesce(h.text, ''), tsq,
           E'StartSel=\x01, StopSel=\x02, MaxFragments=1, MinWords=12, MaxWords=36, ShortWord=2'
         ),
         h.rank
  from hits h
  order by h.rank desc, h.id;
end;
$$;
