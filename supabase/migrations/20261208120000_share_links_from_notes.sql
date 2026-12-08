/*
  # Links are made straight from the notes you pick

  Sharing used to happen in two steps: notes were copied into a lasting
  `public_notes` list, and a link froze that list. The list was its own thing
  to keep tidy — a note removed privately still sat in it — so it is gone.

  - `create_share_link(note_ids)` takes the notes picked in one go and freezes
    their text into `share_link_notes`, the same frozen copy as before. It
    reads `notes` itself, so the caller cannot share a note that is not theirs.
  - `public_notes` is dropped. Links already made are untouched: each one
    holds its own copy of the text it shares.
  - A link's notes carry the date of the note they came from, not the date it
    was added to a list that no longer exists.

  Sharing a note is still only ever a copy of its text: nothing that reads
  `notes` can reach a private note through a link, and a link already sent
  keeps the text it was made with.
*/

drop function if exists public.create_share_link();

/*
  Makes a link to the given notes as they are now. Returns its token.
  Only the caller's own notes count: shared notes (which live in a vault)
  and sample notes cannot be shared on.
*/
create or replace function public.create_share_link(note_ids uuid[])
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  new_link public.share_links%rowtype;
  frozen integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if note_ids is null or array_length(note_ids, 1) is null then
    raise exception 'Pick the notes you want to share';
  end if;

  insert into public.share_links (user_id) values (auth.uid()) returning * into new_link;

  with picked as (
    select note.raw_text, note.created_at,
           row_number() over (order by note.created_at desc, note.id) - 1 as position
    from public.notes note
    where note.id = any(note_ids)
      and note.user_id = auth.uid()
      and note.vault_id is null
      and note.is_sample = false
      and char_length(btrim(note.raw_text)) > 0
  ), frozen_notes as (
    insert into public.share_link_notes (link_id, position, raw_text, noted_at)
    select new_link.id, picked.position, picked.raw_text, picked.created_at from picked
    returning 1
  )
  select count(*) into frozen from frozen_notes;

  if frozen = 0 then
    raise exception 'None of these notes can be shared';
  end if;

  return new_link.token;
end;
$$;

revoke all on function public.create_share_link(uuid[]) from public, anon;
grant execute on function public.create_share_link(uuid[]) to authenticated;

drop trigger if exists public_notes_set_updated_at on public.public_notes;
drop table if exists public.public_notes;
