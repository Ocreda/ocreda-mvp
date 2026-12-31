/*
  # Starter vaults

  A new person can begin with a ready-made vault, such as Marcus Aurelius. Its
  notes ship with the app (lib/starter-vaults.ts), so nobody has to own an
  account or a share link for it.

  - `add_starter_vault` copies the notes into a vault of the signed-in
    person's own, as `accept_shared_link` does with shared ones. From there
    they are searched, read and removed the same way.
  - `vaults.sharer_id` holds a fixed id kept for starter vaults, which no
    account can have. The app tells them apart from shared notes by it.
  - Adding one they already have changes nothing.

  The app sends the notes, so someone could send others: they would only be
  adding notes to their own account, which they can do anyway.

  Run after 20261223120000_share_groups.sql. Safe to run twice.
*/

create or replace function public.add_starter_vault(starter_id uuid, vault_name text, starter_notes text[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_vault uuid;
  added_at timestamptz := now();
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if starter_id is null or starter_id::text not like '00000000-0000-4000-9000-%' then raise exception 'Not a starter vault'; end if;
  if coalesce(cardinality(starter_notes), 0) not between 1 and 500 then raise exception 'A starter vault holds 1 to 500 notes'; end if;
  if exists (select 1 from unnest(starter_notes) as item(body) where body is null or btrim(body) = '' or char_length(body) > 20000) then
    raise exception 'A starter note is empty or too long';
  end if;

  insert into public.vaults (user_id, sharer_id, name)
  values (auth.uid(), starter_id, left(btrim(vault_name), 80))
  on conflict (user_id, sharer_id) do nothing
  returning id into new_vault;
  if new_vault is null then
    return (select id from public.vaults where user_id = auth.uid() and sharer_id = starter_id);
  end if;

  -- One millisecond apart, so the vault keeps its order.
  insert into public.notes (user_id, raw_text, is_sample, vault_id, created_at)
  select auth.uid(), item.body, false, new_vault, added_at - item.place * interval '1 millisecond'
  from unnest(starter_notes) with ordinality as item(body, place);
  return new_vault;
end;
$$;

revoke all on function public.add_starter_vault(uuid, text, text[]) from public, anon;
grant execute on function public.add_starter_vault(uuid, text, text[]) to authenticated;
