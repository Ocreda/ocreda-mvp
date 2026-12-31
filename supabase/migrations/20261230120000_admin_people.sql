/*
  # Everyone with an account, for the admin Analytics page

  `admin_people()` lists every account with its name, sign-up date, last use
  and where its free trial stands. The Analytics page uses it for names next
  to emails, the Free trial column and the Growth section. It does not depend
  on the days being viewed, so people who went quiet are listed too.

  - `name` is what they typed on their profile, else the name their Google
    account gave. Null when neither exists.
  - `trial` is one of: subscribed, past_due, not_started (billing has not
    launched), active, ended. The dates follow billing_access() in
    20261217120000_admins_pay_like_everyone.sql: change both together. An
    admin's "Test the subscription" choice is left out.
  - Someone who asked for a sign-in code but never used it has an account in
    auth.users too. They never got in, so they are not listed.
  - Deleted accounts are gone, so past growth counts only those who stayed.

  Only accounts in public.app_admins may call it. Changes no data, and is
  safe to run twice.
*/

create or replace function public.admin_people()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  settings public.billing_settings%rowtype;
begin
  if auth.uid() is null or not exists (select 1 from public.app_admins a where a.user_id = auth.uid()) then
    raise exception 'Only admins can see analytics' using errcode = '42501';
  end if;

  select * into settings from public.billing_settings b where b.id;

  return jsonb_build_object(
    'today', (now() at time zone 'utc')::date,
    'billing_launched', settings.launched_at is not null,
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', p.id,
        'email', p.email,
        'name', p.name,
        'signed_up', p.created_at,
        'last_seen', p.last_seen,
        'trial', case
          when p.status in ('active', 'trialing') then 'subscribed'
          when p.status = 'past_due' then 'past_due'
          when p.trial_end is null then 'not_started'
          when now() < p.trial_end then 'active'
          else 'ended'
        end,
        'trial_ends_at', p.trial_end
      ) order by p.created_at desc), '[]'::jsonb)
      from (
        select
          u.id, u.email, u.created_at, c.status, seen.last_seen,
          coalesce(
            nullif(btrim(s.full_name), ''),
            nullif(btrim(coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')), '')
          ) as name,
          -- Null until billing launches: greatest() would skip a missing launch date.
          case when settings.launched_at is not null then
            greatest(u.created_at, settings.launched_at) + make_interval(days => settings.trial_days)
          end as trial_end
        from auth.users u
        left join public.user_settings s on s.user_id = u.id
        left join public.billing_customers c on c.user_id = u.id
        left join (
          select used.user_id, max(used.at) as last_seen
          from (
            select e.user_id, e.occurred_at as at from public.app_events e
            union all
            select h.user_id, h.at from analytics.history_signals h
          ) used
          group by used.user_id
        ) seen on seen.user_id = u.id
        where u.email_confirmed_at is not null or u.last_sign_in_at is not null
      ) p
    )
  );
end;
$$;

revoke all on function public.admin_people() from public, anon;
grant execute on function public.admin_people() to authenticated;
