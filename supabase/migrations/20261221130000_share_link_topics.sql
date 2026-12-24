/*
  # A shared link opens on the sharer's Topics

  Someone who opens a link sees the Topics the shared notes are in, and signs
  in to read the notes (it used to show the first three notes in full and the
  titles of the rest).

  - `share_link_notes.topic` holds the name of the Topic a note was in when the
    link was made, frozen like its text. Null for a note in no Topic, and for
    links made before this: naming the Topics of a link already sent would show
    people something its sharer never agreed to. Make a new link for that.
  - `create_share_link` fills it in.
  - `get_shared_link` gives a visitor without an account only how many notes
    each Topic has: no titles, text or dates. Signed in: every note in full.

  Safe to run twice.
*/

alter table public.share_link_notes add column if not exists topic text;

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
           -- "Orphans" is where notes without a Topic wait, not a Topic.
           (select nullif(btrim(domain.name), '')
            from public.note_domains filed
            join public.domains domain on domain.id = filed.domain_id
            where filed.note_id = note.id
              and domain.user_id = auth.uid()
              and lower(btrim(domain.name)) <> 'orphans'
            limit 1) as topic,
           row_number() over (order by note.created_at desc, note.id) - 1 as position
    from public.notes note
    where note.id = any(note_ids)
      and note.user_id = auth.uid()
      and note.vault_id is null
      and note.is_sample = false
      and char_length(btrim(note.raw_text)) > 0
  ), frozen_notes as (
    insert into public.share_link_notes (link_id, position, raw_text, noted_at, topic)
    select new_link.id, picked.position, picked.raw_text, picked.created_at, picked.topic from picked
    returning 1
  )
  select count(*) into frozen from frozen_notes;

  if frozen = 0 then
    raise exception 'None of these notes can be shared';
  end if;

  return new_link.token;
end;
$$;

create or replace function public.get_shared_link(link_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  link public.share_links%rowtype;
  vault public.vaults%rowtype;
  signed_in boolean := auth.uid() is not null;
begin
  select * into link from public.share_links where token = link_token and revoked_at is null;
  if not found then return null; end if;
  if signed_in then
    select * into vault from public.vaults where user_id = auth.uid() and sharer_id = link.user_id;
  end if;

  return jsonb_build_object(
    'sharer_name', public.sharer_display_name(link.user_id),
    'sharer_avatar_url', (select avatar_url from public.user_settings where user_id = link.user_id),
    'created_at', link.created_at,
    'is_owner', coalesce(auth.uid() = link.user_id, false),
    'copied_to_domain', (select domain_name from public.share_link_copies where link_id = link.id and user_id = auth.uid()),
    'vault', case when vault.id is null then null else jsonb_build_object(
      'id', vault.id,
      'name', vault.name,
      'status', case
        when vault.link_id = link.id then 'current'
        when vault.link_created_at is not null and vault.link_created_at > link.created_at then 'older'
        else 'newer'
      end
    ) end,
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'position', note.position,
        'topic', note.topic,
        'title', case when signed_in then left(btrim(split_part(btrim(note.raw_text), E'\n', 1)), 120) end,
        'text', case when signed_in then note.raw_text end,
        'noted_at', case when signed_in then note.noted_at end
      ) order by note.position)
      from public.share_link_notes note where note.link_id = link.id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.create_share_link(uuid[]) from public, anon;
grant execute on function public.create_share_link(uuid[]) to authenticated;
revoke all on function public.get_shared_link(text) from public;
grant execute on function public.get_shared_link(text) to anon, authenticated;
