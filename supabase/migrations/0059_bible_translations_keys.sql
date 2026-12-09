-- Several Bible translations, step (b): the rows of a second translation can now
-- coexist with the first. Primary keys become (translation_id, id) — the ids of
-- footnotes, study notes, outline and appendices come from each .jwpub's own
-- numbering and would collide — and the outline's parent link follows.
-- Nothing changes for the existing rows: they are all 'nwtsty-T'.

alter table public.bible_verses drop constraint bible_verses_pkey;
alter table public.bible_verses add primary key (translation_id, id);

alter table public.bible_footnotes drop constraint bible_footnotes_pkey;
alter table public.bible_footnotes add primary key (translation_id, id);

alter table public.bible_study_notes drop constraint bible_study_notes_pkey;
alter table public.bible_study_notes add primary key (translation_id, id);

alter table public.bible_appendices drop constraint bible_appendices_pkey;
alter table public.bible_appendices add primary key (translation_id, id);

alter table public.bible_outline drop constraint bible_outline_parent_id_fkey;
alter table public.bible_outline drop constraint bible_outline_pkey;
alter table public.bible_outline add primary key (translation_id, id);
alter table public.bible_outline
  add constraint bible_outline_parent_fkey
  foreign key (translation_id, parent_id) references public.bible_outline (translation_id, id)
  on delete cascade deferrable initially deferred;

-- The other per-translation lookups already lead with the verse/chapter; make the
-- translation part of them so a chapter read stays an index scan with several Bibles.
create index if not exists bible_footnotes_translation_chapter_idx
  on public.bible_footnotes (translation_id, book_order, chapter);
create index if not exists bible_study_notes_translation_chapter_idx
  on public.bible_study_notes (translation_id, book_order, chapter);
create index if not exists bible_outline_translation_book_idx
  on public.bible_outline (translation_id, book_order, begin_chapter);
create index if not exists bible_cross_references_translation_idx
  on public.bible_cross_references (translation_id, book_order, chapter, verse, source, rank);

-- The research-guide search labels each hit with its book's name; with several
-- translations it must pick the Portuguese one (the guide itself is Portuguese).
create or replace function public.search_research_guide_extracts(
  query_text text,
  max_results integer default 20,
  result_offset integer default 0
)
returns table(
  extract_id integer,
  caption text,
  ref_title text,
  headline text,
  book text,
  book_order smallint,
  chapter smallint,
  verse smallint,
  rank real
)
language plpgsql
stable
set search_path to 'public'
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
      select e.extract_id, e.caption, e.ref_title, e.content_html,
             ts_rank(e.search_vector_exact, tsq) as rank
      from public.bible_research_guide_extracts e
      where e.search_vector_exact @@ tsq
      order by ts_rank(e.search_vector_exact, tsq) desc, e.extract_id
      limit greatest(max_results, 0) offset greatest(result_offset, 0)
    )
    select h.extract_id,
           btrim(public.strip_html_text(h.caption)),
           h.ref_title,
           ts_headline(
             'public.pt_simple_unaccent', public.strip_html_text(h.content_html), tsq,
             E'StartSel=\x01, StopSel=\x02, MaxFragments=2, FragmentDelimiter=" … ", MinWords=8, MaxWords=26, ShortWord=2'
           ),
           b.book, g.book_order, g.chapter, g.verse,
           h.rank
    from hits h
    left join lateral (
      select rg.book_order, rg.chapter, rg.verse
      from public.bible_research_guide rg
      where rg.content_html ~ ('data-jwpub-extract="([0-9]+,)*' || h.extract_id::text || '(,[0-9]+)*"')
      order by rg.book_order, rg.chapter, rg.verse
      limit 1
    ) g on true
    left join lateral (
      select v.book from public.bible_verses v where v.translation_id = 'nwtsty-T' and v.book_order = g.book_order limit 1
    ) b on true
    order by h.rank desc, h.extract_id;
    return;
  end if;

  if trimmed_query ~ '[&|!]' then
    tsq := public.pt_advanced_tsquery(trimmed_query);
  else
    tsq := websearch_to_tsquery('public.pt_unaccent', trimmed_query);

    if tsq is null or not exists (
      select 1 from public.bible_research_guide_extracts e where e.search_vector @@ tsq
    ) then
      tsq := public.pt_or_tsquery(trimmed_query);
    end if;
  end if;

  if tsq is null then
    return;
  end if;

  return query
  with hits as (
    select e.extract_id, e.caption, e.ref_title, e.content_html,
           ts_rank(e.search_vector, tsq) as rank
    from public.bible_research_guide_extracts e
    where e.search_vector @@ tsq
    order by ts_rank(e.search_vector, tsq) desc, e.extract_id
    limit greatest(max_results, 0) offset greatest(result_offset, 0)
  )
  select h.extract_id,
         btrim(public.strip_html_text(h.caption)),
         h.ref_title,
         ts_headline(
           'public.pt_unaccent', public.strip_html_text(h.content_html), tsq,
           E'StartSel=\x01, StopSel=\x02, MaxFragments=2, FragmentDelimiter=" … ", MinWords=8, MaxWords=26, ShortWord=2'
         ),
         b.book, g.book_order, g.chapter, g.verse,
         h.rank
  from hits h
  left join lateral (
    select rg.book_order, rg.chapter, rg.verse
    from public.bible_research_guide rg
    where rg.content_html ~ ('data-jwpub-extract="([0-9]+,)*' || h.extract_id::text || '(,[0-9]+)*"')
    order by rg.book_order, rg.chapter, rg.verse
    limit 1
  ) g on true
  left join lateral (
    select v.book from public.bible_verses v where v.translation_id = 'nwtsty-T' and v.book_order = g.book_order limit 1
  ) b on true
  order by h.rank desc, h.extract_id;
end;
$$;

grant execute on function public.search_research_guide_extracts(text, integer, integer) to authenticated;
