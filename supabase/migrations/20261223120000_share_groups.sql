/*
  # Share groups

  A share link becomes a group the sharer keeps sending notes to (Friends,
  Family, Coworkers), always under the same address.

  - `share_links.name`: the sharer's own name for the group. Visitors are never
    told it. Null for links made before this, which show as "Shared <date>".
  - What was shared never changes. Sharing more notes adds rows to
    `share_link_notes`; there is no removing. A shared note that was edited
    since can be shared again, which adds its new version and marks the old one
    `replaced_at`, so people who open the link from then on see only the new one.
  - People who added the group's notes keep exactly what they accepted.
    `vault_note_sources` records which shared version each note in their vault
    came from. Anything shared since is offered to them (`list_share_updates`)
    and joins their vault only when they accept (`accept_shared_link`). They can
    say no (`dismiss_share_updates`).
  - Someone in two groups of the same person keeps the notes of both. Until now
    accepting one link replaced the notes of the other.

  Run after 20261221130000_share_link_topics.sql. Safe to run twice.
*/

alter table public.share_links add column if not exists name text;
alter table public.share_links drop constraint if exists share_links_name_length;
alter table public.share_links add constraint share_links_name_length
  check (name is null or char_length(btrim(name)) between 1 and 60);

alter table public.share_link_notes
  -- The sharer's own note, to tell whether it was edited since. Never shown to visitors.
  add column if not exists source_note_id uuid references public.notes(id) on delete set null,
  add column if not exists shared_at timestamptz not null default now(),
  -- Set when a newer version of the same note was shared.
  add column if not exists replaced_at timestamptz,
  -- The position of the note's first version in this link. Null: this is it.
  add column if not exists first_position integer;

create index if not exists share_link_notes_source_idx on public.share_link_notes (source_note_id);

alter table public.share_link_copies add column if not exists dismissed_at timestamptz;
create index if not exists share_link_copies_user_idx on public.share_link_copies (user_id);

/*
  First run only: match what is already shared and already accepted, so nobody
  is offered notes they have.
*/
do $$
begin
  if to_regclass('public.vault_note_sources') is not null then return; end if;

  create table public.vault_note_sources (
    user_id uuid not null references auth.users(id) on delete cascade,
    link_id uuid not null references public.share_links(id) on delete cascade,
    position integer not null,
    note_id uuid not null references public.notes(id) on delete cascade,
    primary key (user_id, link_id, position)
  );
  create index vault_note_sources_note_idx on public.vault_note_sources (note_id);
  create index vault_note_sources_link_idx on public.vault_note_sources (link_id);

  update public.share_link_notes shared set shared_at = link.created_at
  from public.share_links link where link.id = shared.link_id;

  -- A note edited since it was shared has no match, and counts as not shared.
  update public.share_link_notes shared
  set source_note_id = (
    select note.id from public.notes note
    where note.user_id = link.user_id and note.vault_id is null and note.is_sample = false and note.raw_text = shared.raw_text
    order by note.created_at, note.id limit 1
  )
  from public.share_links link where link.id = shared.link_id;

  -- A vault held one link. The links it replaced are no longer joined, or
  -- their old notes would be offered again.
  update public.share_link_copies copies set vault_id = null
  from public.vaults vault
  where vault.id = copies.vault_id and vault.link_id is distinct from copies.link_id;

  insert into public.vault_note_sources (user_id, link_id, position, note_id)
  select distinct on (copies.user_id, copies.link_id, shared.position) copies.user_id, copies.link_id, shared.position, note.id
  from public.share_link_copies copies
  join public.share_link_notes shared on shared.link_id = copies.link_id
  join public.notes note on note.vault_id = copies.vault_id and note.raw_text = shared.raw_text
  order by copies.user_id, copies.link_id, shared.position, note.id;
end;
$$;

-- No policies: only the functions below touch it.
alter table public.vault_note_sources enable row level security;

/*
  Shares the caller's notes with one of their groups. A note already in it is
  left alone, or shared again as a new version when its text changed.
  Returns { added, updated, unchanged }.
*/
create or replace function public.add_notes_to_share_link(target_link_id uuid, note_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  link public.share_links%rowtype;
  picked record;
  earlier public.share_link_notes%rowtype;
  next_position integer;
  added integer := 0;
  updated integer := 0;
  unchanged integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  -- Locked, so two devices sharing at once cannot take the same positions.
  select * into link from public.share_links where id = target_link_id and user_id = auth.uid() for update;
  if not found then raise exception 'This group no longer exists'; end if;
  if link.revoked_at is not null then raise exception 'This group is turned off'; end if;

  select coalesce(max(position), -1) + 1 into next_position from public.share_link_notes where link_id = link.id;

  for picked in
    select note.id, note.raw_text, note.created_at,
           -- "Orphans" is where notes without a Topic wait, not a Topic.
           (select nullif(btrim(domain.name), '')
            from public.note_domains filed
            join public.domains domain on domain.id = filed.domain_id
            where filed.note_id = note.id
              and domain.user_id = auth.uid()
              and lower(btrim(domain.name)) <> 'orphans'
            limit 1) as topic
    from public.notes note
    where note.id = any(note_ids)
      and note.user_id = auth.uid()
      and note.vault_id is null
      and note.is_sample = false
      and char_length(btrim(note.raw_text)) > 0
    order by note.created_at desc, note.id
  loop
    select * into earlier from public.share_link_notes
    where link_id = link.id and source_note_id = picked.id and replaced_at is null
    order by position desc limit 1;

    if found and earlier.raw_text = picked.raw_text then
      unchanged := unchanged + 1;
      continue;
    end if;

    if found then
      update public.share_link_notes set replaced_at = now() where link_id = link.id and position = earlier.position;
      updated := updated + 1;
    else
      added := added + 1;
    end if;

    insert into public.share_link_notes (link_id, position, raw_text, noted_at, topic, source_note_id, first_position)
    values (link.id, next_position, picked.raw_text, picked.created_at, picked.topic, picked.id,
            coalesce(earlier.first_position, earlier.position));
    next_position := next_position + 1;
  end loop;

  if added + updated + unchanged = 0 then raise exception 'None of these notes can be shared'; end if;
  return jsonb_build_object('added', added, 'updated', updated, 'unchanged', unchanged);
end;
$$;

/* Makes a group with these notes. Returns its link's token. Older app versions call it without a name. */
drop function if exists public.create_share_link(uuid[]);
create or replace function public.create_share_link(note_ids uuid[], group_name text default null)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  new_link public.share_links%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if note_ids is null or array_length(note_ids, 1) is null then
    raise exception 'Pick the notes you want to share';
  end if;
  insert into public.share_links (user_id, name)
  values (auth.uid(), nullif(btrim(group_name), '')) returning * into new_link;
  perform public.add_notes_to_share_link(new_link.id, note_ids);
  return new_link.token;
end;
$$;

/* The caller's groups, newest first, with what each shares now and how many of those notes were edited since. */
create or replace function public.list_share_groups()
returns table (
  id uuid, token text, name text, created_at timestamptz, revoked_at timestamptz,
  note_count integer, changed_count integer, topics text[]
)
language sql
stable
security invoker
set search_path = public
as $$
  select link.id, link.token, link.name, link.created_at, link.revoked_at,
         count(shared.position)::integer,
         (count(*) filter (where note.id is not null and note.raw_text <> shared.raw_text))::integer,
         coalesce(array_agg(distinct shared.topic) filter (where shared.topic is not null), '{}')
  from public.share_links link
  left join public.share_link_notes shared on shared.link_id = link.id and shared.replaced_at is null
  left join public.notes note on note.id = shared.source_note_id and note.user_id = link.user_id
  where link.user_id = auth.uid()
  group by link.id
  order by link.created_at desc;
$$;

/*
  Adds what the caller has not accepted yet from a group to the sharer's vault,
  made on first use. A new version takes the place of the one they had; every
  other note stays. Returns { vault_id, vault_name, status, notes, added,
  updated }, where status is "added" (the vault is new), "updated" or "already".
*/
create or replace function public.accept_shared_link(link_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  link public.share_links%rowtype;
  vault public.vaults%rowtype;
  sharer text;
  existed boolean;
  shared record;
  kept_note uuid;
  old_notes uuid[];
  added integer := 0;
  updated integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  -- Shared lock: the sharer cannot replace a version halfway through.
  select * into link from public.share_links where token = link_token and revoked_at is null for share;
  if not found then raise exception 'This link is no longer shared'; end if;
  if link.user_id = auth.uid() then raise exception 'These are your own notes'; end if;

  sharer := left(public.sharer_display_name(link.user_id), 80);
  select * into vault from public.vaults where user_id = auth.uid() and sharer_id = link.user_id for update;
  existed := found;
  if not existed then
    insert into public.vaults (user_id, sharer_id, name, link_id, link_created_at)
    values (auth.uid(), link.user_id, sharer, link.id, link.created_at)
    returning * into vault;
  end if;

  for shared in
    select item.* from public.share_link_notes item
    where item.link_id = link.id and item.replaced_at is null
      and not exists (
        select 1 from public.vault_note_sources source
        where source.user_id = auth.uid() and source.link_id = link.id and source.position = item.position)
    order by item.position
  loop
    -- The same words may already be here, from another group of theirs.
    select note.id into kept_note from public.notes note
    where note.vault_id = vault.id and note.raw_text = shared.raw_text limit 1;
    if kept_note is null then
      -- Dated when the sharer wrote it, so the vault reads in their order.
      insert into public.notes (user_id, raw_text, is_sample, vault_id, created_at)
      values (auth.uid(), shared.raw_text, false, vault.id, shared.noted_at)
      returning id into kept_note;
    end if;

    -- The versions of this note they had before.
    with gone as (
      delete from public.vault_note_sources source
      using public.share_link_notes earlier
      where source.user_id = auth.uid() and source.link_id = link.id
        and earlier.link_id = source.link_id and earlier.position = source.position
        and coalesce(earlier.first_position, earlier.position) = coalesce(shared.first_position, shared.position)
      returning source.note_id
    )
    select array_agg(gone.note_id) into old_notes from gone;

    insert into public.vault_note_sources (user_id, link_id, position, note_id)
    values (auth.uid(), link.id, shared.position, kept_note);

    if old_notes is null then
      added := added + 1;
    else
      updated := updated + 1;
      -- Unless another group still shares that version with them.
      delete from public.notes note
      where note.id = any(old_notes) and note.vault_id = vault.id
        and not exists (select 1 from public.vault_note_sources source where source.note_id = note.id);
    end if;
  end loop;

  insert into public.share_link_copies (link_id, user_id, domain_name, vault_id)
  values (link.id, auth.uid(), sharer, vault.id)
  on conflict (link_id, user_id) do update set domain_name = excluded.domain_name, vault_id = excluded.vault_id;

  if added + updated > 0 then
    update public.vaults
    set name = sharer, link_id = link.id, link_created_at = link.created_at, accepted_at = now()
    where id = vault.id;
  end if;

  return jsonb_build_object(
    'vault_id', vault.id, 'vault_name', sharer,
    'status', case when not existed then 'added' when added + updated > 0 then 'updated' else 'already' end,
    'notes', added + updated, 'added', added, 'updated', updated
  );
end;
$$;

/* What people shared since, in the groups the caller joined and has not said no to. */
create or replace function public.list_share_updates()
returns table (token text, vault_id uuid, sharer_name text, added integer, updated integer)
language sql
stable
security definer
set search_path = public
as $$
  select pending.token, pending.vault_id, public.sharer_display_name(pending.sharer_id),
         (count(*) filter (where not pending.had_earlier))::integer,
         (count(*) filter (where pending.had_earlier))::integer
  from (
    select link.id, link.token, copies.vault_id, link.user_id as sharer_id,
           exists (
             select 1 from public.vault_note_sources source
             join public.share_link_notes earlier on earlier.link_id = source.link_id and earlier.position = source.position
             where source.user_id = auth.uid() and source.link_id = link.id
               and coalesce(earlier.first_position, earlier.position) = coalesce(shared.first_position, shared.position)
           ) as had_earlier
    from public.share_link_copies copies
    join public.share_links link on link.id = copies.link_id and link.revoked_at is null
    join public.share_link_notes shared on shared.link_id = link.id and shared.replaced_at is null
    where copies.user_id = auth.uid()
      and copies.vault_id is not null
      and (copies.dismissed_at is null or shared.shared_at > copies.dismissed_at)
      and not exists (
        select 1 from public.vault_note_sources source
        where source.user_id = auth.uid() and source.link_id = link.id and source.position = shared.position)
  ) pending
  group by pending.id, pending.token, pending.vault_id, pending.sharer_id;
$$;

/* Stops offering what was shared so far. Anything shared later is offered again. */
create or replace function public.dismiss_share_updates(link_token text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.share_link_copies copies set dismissed_at = now()
  from public.share_links link
  where link.token = link_token and copies.link_id = link.id and copies.user_id = auth.uid();
$$;

/*
  What a visitor may see of a link: as before, only the latest version of each
  note. Signed in, each note also says whether they have it: `change` is "new"
  or "updated" for one they have not accepted, once they joined the group.
  `vault.status` is "current" when they have everything, else "newer".
*/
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
  joined boolean := false;
  shared_notes jsonb;
begin
  select * into link from public.share_links where token = link_token and revoked_at is null;
  if not found then return null; end if;
  if signed_in then
    select * into vault from public.vaults where user_id = auth.uid() and sharer_id = link.user_id;
    joined := vault.id is not null and exists (
      select 1 from public.share_link_copies copies
      where copies.link_id = link.id and copies.user_id = auth.uid() and copies.vault_id = vault.id);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'position', note.position,
    'topic', note.topic,
    'title', case when signed_in then left(btrim(split_part(btrim(note.raw_text), E'\n', 1)), 120) end,
    'text', case when signed_in then note.raw_text end,
    'noted_at', case when signed_in then note.noted_at end,
    'change', case
      when not joined or exists (
        select 1 from public.vault_note_sources source
        where source.user_id = auth.uid() and source.link_id = link.id and source.position = note.position) then null
      when exists (
        select 1 from public.vault_note_sources source
        join public.share_link_notes earlier on earlier.link_id = source.link_id and earlier.position = source.position
        where source.user_id = auth.uid() and source.link_id = link.id
          and coalesce(earlier.first_position, earlier.position) = coalesce(note.first_position, note.position)) then 'updated'
      else 'new'
    end
  ) order by note.noted_at desc, note.position), '[]'::jsonb)
  into shared_notes
  from public.share_link_notes note
  where note.link_id = link.id and note.replaced_at is null;

  return jsonb_build_object(
    'sharer_name', public.sharer_display_name(link.user_id),
    'sharer_avatar_url', (select avatar_url from public.user_settings where user_id = link.user_id),
    'created_at', link.created_at,
    'is_owner', coalesce(auth.uid() = link.user_id, false),
    'copied_to_domain', (select domain_name from public.share_link_copies where link_id = link.id and user_id = auth.uid()),
    'vault', case when vault.id is null then null else jsonb_build_object(
      'id', vault.id,
      'name', vault.name,
      'joined', joined,
      'status', case
        when joined and not jsonb_path_exists(shared_notes, '$[*] ? (@.change != null)') then 'current'
        else 'newer'
      end
    ) end,
    'notes', shared_notes
  );
end;
$$;

revoke all on function public.add_notes_to_share_link(uuid, uuid[]) from public, anon;
revoke all on function public.create_share_link(uuid[], text) from public, anon;
revoke all on function public.list_share_groups() from public, anon;
revoke all on function public.accept_shared_link(text) from public, anon;
revoke all on function public.list_share_updates() from public, anon;
revoke all on function public.dismiss_share_updates(text) from public, anon;
revoke all on function public.get_shared_link(text) from public;
grant execute on function public.add_notes_to_share_link(uuid, uuid[]) to authenticated;
grant execute on function public.create_share_link(uuid[], text) to authenticated;
grant execute on function public.list_share_groups() to authenticated;
grant execute on function public.accept_shared_link(text) to authenticated;
grant execute on function public.list_share_updates() to authenticated;
grant execute on function public.dismiss_share_updates(text) to authenticated;
grant execute on function public.get_shared_link(text) to anon, authenticated;
