-- A marginal reference belongs to the verse that PRINTS its letter.
--
-- The Portuguese Study Bible was seeded from data/nwt_st.sqlite, whose
-- `source_verse_id` is often a neighbouring verse: of 34.939 printed letters,
-- 18.550 had their references stored under another verse (Gênesis 1: the
-- references of "g h i", printed in verses 6-7, sat under verse 8). Tapping a
-- verse then showed no references, and a list whose letters didn't match the
-- text. `marker` is right, so `bible_verses.markers` says where each row goes.
-- Translations imported inside the app are already anchored this way, and are
-- left as they are.
--
-- A function so the seed scripts can re-apply it after rewriting either table.

create or replace function public.bible_anchor_cross_references()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  moved integer;
begin
  with printed as (
    select distinct on (v.translation_id, v.book_order, v.chapter, (m ->> 3)::int)
      v.translation_id, v.book_order, v.chapter, v.verse, (m ->> 3)::int as marker
    from public.bible_verses v
    cross join lateral jsonb_array_elements(v.markers) m
    where v.markers is not null and m ->> 1 = 'm'
    order by v.translation_id, v.book_order, v.chapter, (m ->> 3)::int, v.id
  )
  update public.bible_cross_references r
  set verse = p.verse
  from printed p
  where r.source = 'nwt'
    and r.translation_id = p.translation_id
    and r.book_order = p.book_order
    and r.chapter = p.chapter
    and r.marker = p.marker
    and r.verse is distinct from p.verse;
  get diagnostics moved = row_count;

  -- `rank` is the order within a verse: rows that changed verse need it redone, in letter order.
  with ordered as (
    select id, row_number() over (
      partition by translation_id, book_order, chapter, verse
      order by marker, rank, id
    ) as position
    from public.bible_cross_references
    where source = 'nwt'
  )
  update public.bible_cross_references r
  set rank = o.position
  from ordered o
  where r.id = o.id and r.rank is distinct from o.position;

  return moved;
end;
$$;

revoke all on function public.bible_anchor_cross_references() from public, anon, authenticated;
grant execute on function public.bible_anchor_cross_references() to service_role;

select public.bible_anchor_cross_references();
