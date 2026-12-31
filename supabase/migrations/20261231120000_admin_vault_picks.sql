/*
  # Which famous people's vaults people pick, for the admin Analytics page

  `admin_vault_picks()` returns two counts of people per vault:
  - `landing`, by vault slug: picked it on the landing page and signed in.
    Read from the starter_vault_added events marked `from: landing`.
  - `have`, by the vault's fixed id: have it in their account now, however
    they added it. Someone who removed it is no longer counted.

  The app knows the names (lib/starter-vaults.ts) and fills in the zeros.
  Only accounts in public.app_admins may call it. Changes no data, and is
  safe to run twice. Run after 20261229120000_starter_vaults.sql.
*/

create or replace function public.admin_vault_picks()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.app_admins a where a.user_id = auth.uid()) then
    raise exception 'Only admins can see analytics' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'landing', (
      select coalesce(jsonb_object_agg(p.slug, p.people), '{}'::jsonb)
      from (
        select e.props->>'vault' as slug, count(distinct e.user_id) as people
        from public.app_events e
        where e.name = 'starter_vault_added' and e.props->>'from' = 'landing' and e.props->>'vault' is not null
        group by 1
      ) p
    ),
    'have', (
      select coalesce(jsonb_object_agg(h.starter_id, h.people), '{}'::jsonb)
      from (
        select v.sharer_id::text as starter_id, count(distinct v.user_id) as people
        from public.vaults v
        where v.sharer_id::text like '00000000-0000-4000-9000-%'
        group by 1
      ) h
    )
  );
end;
$$;

revoke all on function public.admin_vault_picks() from public, anon;
grant execute on function public.admin_vault_picks() to authenticated;
