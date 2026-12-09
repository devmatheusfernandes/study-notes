-- Importing a Bible translation from inside the app (step 8).
--
-- 1. An appendix's MepsDocumentId is only unique within one translation —
--    two editions of the same Bible can share ids — so the unique key gets
--    the translation in front of it, like every other key in 0059.
-- 2. An import is written under a staging id and swapped in by ONE function,
--    so readers never see half a translation and a failed or interrupted
--    import leaves the previous copy untouched.

alter table public.bible_appendices drop constraint if exists bible_appendices_meps_document_id_key;
alter table public.bible_appendices
  add constraint bible_appendices_translation_meps_key unique (translation_id, meps_document_id);

create or replace function public.bible_discard_translation_rows(p_translation text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.bible_footnotes where translation_id = p_translation;
  delete from public.bible_study_notes where translation_id = p_translation;
  delete from public.bible_outline where translation_id = p_translation;
  delete from public.bible_appendices where translation_id = p_translation;
  delete from public.bible_cross_references where translation_id = p_translation and source = 'nwt';
  delete from public.bible_verses where translation_id = p_translation;
end;
$$;

create or replace function public.bible_finish_import(p_staging text, p_final text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_staging = p_final then
    raise exception 'staging and final ids must differ';
  end if;
  if not exists (select 1 from public.bible_verses where translation_id = p_staging) then
    raise exception 'nothing staged under %', p_staging;
  end if;

  perform public.bible_discard_translation_rows(p_final);

  update public.bible_verses set translation_id = p_final where translation_id = p_staging;
  update public.bible_footnotes set translation_id = p_final where translation_id = p_staging;
  update public.bible_study_notes set translation_id = p_final where translation_id = p_staging;
  update public.bible_outline set translation_id = p_final where translation_id = p_staging;
  update public.bible_appendices set translation_id = p_final where translation_id = p_staging;
  update public.bible_cross_references set translation_id = p_final
    where translation_id = p_staging and source = 'nwt';
end;
$$;

revoke all on function public.bible_discard_translation_rows(text) from public, anon, authenticated;
revoke all on function public.bible_finish_import(text, text) from public, anon, authenticated;
grant execute on function public.bible_discard_translation_rows(text) to service_role;
grant execute on function public.bible_finish_import(text, text) to service_role;
