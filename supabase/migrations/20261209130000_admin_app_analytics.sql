/*
  # Analytics for admins, in the app

  `admin_app_analytics(days, start_day, end_day)` returns the usage
  analytics (migration 20261209120000) as one JSON object, either for the
  last `days` days or, when `start_day` or `end_day` is given, for that range
  of days. A range is kept to days with data: it starts no earlier than the
  first day anyone used the app (`first_day` in the result) and ends no later
  than today. The result is for the admin
  Analytics page. Only accounts in public.app_admins may call it; it refuses
  everyone else. It runs as the database owner, so it can read the
  `analytics` views, which the API never exposes.

  Returns:
  - totals: people, active people, people who found value, sessions, bounced
    and valuable sessions, active minutes, and counts of each action.
  - daily: one row per day in the window, days with no one included.
  - users: one row per person seen in the window, most active first.
  - retention: weekly retention for people who started in the last 8 weeks.
  - sharing: links made, how often they were opened, shared notes added and
    used, and the most recent links. Links come from share_links itself, so
    links made before analytics existed are counted too.

  Days before tracking started come from the estimate (migration
  20261209125000) and are marked: `tracking_since` is the first tracked day,
  each day says whether it is `estimated`, and each person how many of
  their days are. Estimated visits count as visits; whether one was left
  right away cannot be known, so those are tracked visits only.

  Days are UTC.
*/

drop function if exists public.admin_app_analytics(integer);

create or replace function public.admin_app_analytics(days integer default 7, start_day date default null, end_day date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  first_day date;
  since date;
  until date;
  span integer;
begin
  if auth.uid() is null or not exists (select 1 from public.app_admins a where a.user_id = auth.uid()) then
    raise exception 'Only admins can see analytics' using errcode = '42501';
  end if;

  -- The first day anyone used the app, tracked or estimated.
  select least(min(a.day), today) into first_day from analytics.all_daily_activity a;
  first_day := coalesce(first_day, today);

  if start_day is not null or end_day is not null then
    until := least(greatest(coalesce(end_day, today), first_day), today);
    since := least(greatest(coalesce(start_day, first_day), first_day), until);
  else
    until := today;
    since := today - greatest(least(coalesce(days, 7), 365), 1) + 1;
  end if;
  span := until - since + 1;

  return jsonb_build_object(
    'days', span,
    'since', since,
    'until', until,
    'first_day', first_day,
    'today', today,
    'tracking_since', (select nullif(t.day, 'infinity'::date) from analytics.tracking_start t),
    'totals', (
      select jsonb_build_object(
        'people', count(distinct a.user_id),
        'active_people', count(distinct a.user_id) filter (where a.active_minutes > 0),
        'estimated_days', count(distinct a.day) filter (where a.estimated),
        'value_people', count(distinct a.user_id) filter (where a.found_value),
        'active_minutes', coalesce(sum(a.active_minutes), 0),
        'notes_created', coalesce(sum(a.notes_created), 0),
        'notes_edited', coalesce(sum(a.notes_edited), 0),
        'notes_opened', coalesce(sum(a.notes_opened), 0),
        'searches', coalesce(sum(a.searches), 0),
        'suggestions_viewed', coalesce(sum(a.suggestions_viewed), 0),
        'cards_opened', coalesce(sum(a.cards_opened), 0),
        'cards_accepted', coalesce(sum(a.cards_accepted), 0),
        'cards_dismissed', coalesce(sum(a.cards_dismissed), 0),
        'cards_undone', coalesce(sum(a.cards_undone), 0),
        'related_opened', coalesce(sum(a.related_opened), 0)
      ) || (
        select jsonb_build_object(
          'sessions', count(*),
          'bounced_sessions', count(*) filter (where s.bounced),
          'valuable_sessions', count(*) filter (where s.valuable)
        )
        from (
          select t.bounced, t.valuable, t.started_at
          from analytics.sessions t, analytics.tracking_start ts
          where (t.started_at at time zone 'utc')::date >= ts.day
          union all
          select false, v.valuable, v.started_at
          from analytics.estimated_visits v, analytics.tracking_start ts
          where (v.started_at at time zone 'utc')::date < ts.day
        ) s
        where (s.started_at at time zone 'utc')::date between since and until
      )
      from analytics.all_daily_activity a
      where a.day between since and until
    ),
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'people', coalesce(u.users_opened, 0),
        'active_people', coalesce(u.users_active, 0),
        'value_people', coalesce(u.users_found_value, 0),
        'avg_active_minutes', u.avg_active_minutes,
        'estimated', coalesce(u.estimated, d.day < (select t.day from analytics.tracking_start t))
      ) order by d.day), '[]'::jsonb)
      from (select g::date as day from generate_series(since, until, interval '1 day') g) d
      left join analytics.daily_users u on u.day = d.day
    ),
    'users', (
      select coalesce(jsonb_agg(person order by (person->>'active_minutes')::numeric desc, person->>'last_seen' desc), '[]'::jsonb)
      from (
        select jsonb_build_object(
          'user_id', a.user_id,
          'email', max(a.email),
          'days_active', count(*) filter (where a.active_minutes > 0),
          'days_found_value', count(*) filter (where a.found_value),
          'estimated_days', count(*) filter (where a.estimated),
          'active_minutes', sum(a.active_minutes),
          'sample_minutes', sum(a.sample_minutes),
          'sessions', sum(a.sessions),
          'bounced_sessions', coalesce(max(s.bounced), 0),
          'valuable_sessions', coalesce(max(s.valuable), 0),
          'notes_created', sum(a.notes_created),
          'notes_edited', sum(a.notes_edited),
          'searches', sum(a.searches),
          'suggestions_viewed', sum(a.suggestions_viewed),
          'cards_opened', sum(a.cards_opened),
          'cards_accepted', sum(a.cards_accepted),
          'cards_dismissed', sum(a.cards_dismissed),
          'related_opened', sum(a.related_opened),
          'share_links_created', sum(a.share_links_created),
          'shared_notes_opened', sum(a.shared_notes_opened) + sum(a.shared_used_in_search),
          'first_seen', min(f.first_seen),
          'last_seen', max(f.last_seen)
        ) as person
        from analytics.all_daily_activity a
        left join (
          select s.user_id, count(*) filter (where s.bounced) as bounced, count(*) filter (where s.valuable) as valuable
          from (
            select t.user_id, t.bounced, t.valuable, t.started_at
            from analytics.sessions t, analytics.tracking_start ts
            where (t.started_at at time zone 'utc')::date >= ts.day
            union all
            select v.user_id, false, v.valuable, v.started_at
            from analytics.estimated_visits v, analytics.tracking_start ts
            where (v.started_at at time zone 'utc')::date < ts.day
          ) s
          where (s.started_at at time zone 'utc')::date between since and until
          group by s.user_id
        ) s on s.user_id = a.user_id
        left join (
          select seen.user_id, min(seen.at) as first_seen, max(seen.at) as last_seen
          from (
            select e.user_id, e.occurred_at as at from public.app_events e
            union all
            select h.user_id, h.at from analytics.history_signals h
          ) seen
          group by seen.user_id
        ) f on f.user_id = a.user_id
        where a.day between since and until
        group by a.user_id
      ) people
    ),
    'sharing', (
      select jsonb_build_object(
        'links_created', (select count(*) from analytics.share_links l where (l.created_at at time zone 'utc')::date between since and until),
        'people_sharing', (select count(distinct l.user_id) from analytics.share_links l where (l.created_at at time zone 'utc')::date between since and until),
        'link_views', (select count(*) from public.share_link_views v where (v.viewed_at at time zone 'utc')::date between since and until),
        'signed_in_viewers', (select count(distinct v.viewer_id) from public.share_link_views v where (v.viewed_at at time zone 'utc')::date between since and until),
        'links_copied', coalesce(sum(a.share_links_copied), 0),
        'shared_notes_added', coalesce(sum(a.shared_notes_added), 0),
        'vaults_opened', coalesce(sum(a.vaults_opened), 0),
        'shared_notes_opened', coalesce(sum(a.shared_notes_opened), 0),
        'shared_in_results', coalesce(sum(a.shared_in_results), 0),
        'shared_used_in_search', coalesce(sum(a.shared_used_in_search), 0),
        'people_using_shared', count(distinct a.user_id) filter (where a.shared_notes_added + a.vaults_opened + a.shared_notes_opened + a.shared_used_in_search > 0),
        'links', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'email', l.email, 'created_at', l.created_at, 'revoked', l.revoked_at is not null, 'notes', l.notes,
            'views', l.views, 'signed_in_viewers', l.signed_in_viewers, 'last_viewed_at', l.last_viewed_at
          ) order by l.created_at desc), '[]'::jsonb)
          from (select * from analytics.share_links order by created_at desc limit 20) l
        )
      )
      from analytics.all_daily_activity a
      where a.day between since and until
    ),
    'retention', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'cohort_week', r.cohort_week,
        'weeks_later', r.weeks_later,
        'users', r.users
      ) order by r.cohort_week, r.weeks_later), '[]'::jsonb)
      from analytics.weekly_retention r
      where r.cohort_week >= (date_trunc('week', now() at time zone 'utc') - interval '7 weeks')::date
    )
  );
end;
$$;

revoke all on function public.admin_app_analytics(integer, date, date) from public, anon;
grant execute on function public.admin_app_analytics(integer, date, date) to authenticated;
