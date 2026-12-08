-- Where the footnote and marginal-reference letters sit inside each verse's
-- text, as JW Library prints them: [[offset, kind, letter, id], …].
-- Filled by scripts/seed-bible-markers.mjs from the Study Bible's own
-- chapter markup (data/nwt_st.sqlite has no word positions). Null = no
-- markers, or not seeded yet: the reader then falls back to the plain text.
-- Public reference content like the rest of bible_verses — no new policy needed.
alter table public.bible_verses add column if not exists markers jsonb;
