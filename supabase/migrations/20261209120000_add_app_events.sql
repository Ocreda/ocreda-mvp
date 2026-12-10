/*
  # Usage analytics

  An event log of how people use the app, so we can see who comes back, how
  long they actually use it, and whether they find value in it.

  - `app_events`: one row per event. The app adds rows for the signed-in
    person only; nobody can read them through the API. Read them in the
    Supabase dashboard (SQL editor), which runs as the database owner.
  - Time on the app comes from `heartbeat` events: the app sends one every 30
    seconds, and only while the tab is visible and the person typed, clicked
    or scrolled in the last minute. So a tab left open counts as nothing.
    Active minutes = heartbeats / 2.
  - A session is the app's own id, renewed after 30 minutes with no activity.
  - `sample` marks events from the sample vault, so people exploring the demo
    can be told apart from people using their own notes.
  - Events never carry note text: only ids, kinds and counts.
  - Someone "found value" on a day, or in a visit, when they wrote or edited
    a note, read what a search brought back (opened the suggestions panel
    with something in it), accepted a card, opened a related note, or used
    shared notes (added them, or opened one).
  - `share_link_views` counts views of share links. Most visitors are not
    signed in, so they cannot add events; `record_share_link_view(token)`
    counts one view for anyone, and leaves out the owner's own views.

  The views live in an `analytics` schema that the API does not expose.
  Days are UTC.
*/

create table if not exists public.app_events (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id uuid not null,
  name text not null check (name ~ '^[a-z][a-z_]{0,39}$'),
  props jsonb not null default '{}'::jsonb check (jsonb_typeof(props) = 'object' and pg_column_size(props) <= 2048),
  sample boolean not null default false,
  -- When it happened in the browser; events are sent in batches, so created_at is when it arrived.
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists app_events_user_time_idx on public.app_events (user_id, occurred_at);
create index if not exists app_events_name_time_idx on public.app_events (name, occurred_at);
create index if not exists app_events_session_idx on public.app_events (session_id);

alter table public.app_events enable row level security;
revoke all on table public.app_events from public, anon, authenticated;
grant insert (session_id, name, props, sample, occurred_at) on table public.app_events to authenticated;

create policy "Users can add their own events" on public.app_events
  for insert to authenticated
  with check (user_id = auth.uid());

-- A browser's clock can be wrong: a time more than a day old, or ahead of
-- now, is replaced with the time the event arrived.
create or replace function public.app_events_check_time()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.occurred_at is null
    or new.occurred_at < now() - interval '1 day'
    or new.occurred_at > now() + interval '5 minutes' then
    new.occurred_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists app_events_check_time on public.app_events;
create trigger app_events_check_time
  before insert on public.app_events
  for each row execute function public.app_events_check_time();

/*
  Views of share links. Anyone may count a view through the function below;
  nobody reads the table through the API.
*/
create table if not exists public.share_link_views (
  id bigint generated always as identity primary key,
  link_id uuid not null references public.share_links(id) on delete cascade,
  -- Null for a visitor who is not signed in.
  viewer_id uuid references auth.users(id) on delete set null,
  viewed_at timestamptz not null default now()
);

create index if not exists share_link_views_link_idx on public.share_link_views (link_id, viewed_at);

alter table public.share_link_views enable row level security;
revoke all on table public.share_link_views from public, anon, authenticated;

create or replace function public.record_share_link_view(link_token text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.share_link_views (link_id, viewer_id)
  select l.id, auth.uid()
  from public.share_links l
  where l.token = link_token
    and l.revoked_at is null
    and l.user_id is distinct from auth.uid();
$$;

revoke all on function public.record_share_link_view(text) from public;
grant execute on function public.record_share_link_view(text) to anon, authenticated;

create schema if not exists analytics;
revoke all on schema analytics from public, anon, authenticated;

/*
  The events with what they mean, so every view counts value the same way.
  `value`: the person got something from the app (see the top of this file).
*/
create or replace view analytics.events as
select
  e.*,
  (e.name = 'card_chosen' and coalesce(e.props->>'choice', '') not in ('rejected', 'downgraded')) as card_accepted,
  (e.name = 'card_chosen' and e.props->>'choice' in ('rejected', 'downgraded')) as card_dismissed,
  (
    e.name in ('note_created', 'note_edited', 'suggestions_viewed', 'related_note_opened', 'shared_notes_added', 'shared_note_opened')
    or (e.name = 'card_chosen' and coalesce(e.props->>'choice', '') not in ('rejected', 'downgraded'))
  ) as value,
  -- Shared notes used through search: a related note or a card drawn from them.
  ((e.name = 'related_note_opened' or e.name = 'card_chosen') and e.props->>'shared' = 'true') as used_shared
from public.app_events e;

/* One row per session: when, how long, and whether something of value happened in it. */
create or replace view analytics.sessions as
select
  e.session_id,
  e.user_id,
  bool_or(e.sample) as sample,
  min(e.occurred_at) as started_at,
  max(e.occurred_at) as ended_at,
  round(count(*) filter (where e.name = 'heartbeat') / 2.0, 1) as active_minutes,
  count(*) filter (where e.name not in ('heartbeat', 'app_opened')) as actions,
  count(*) filter (where e.name = 'note_created') as notes_created,
  count(*) filter (where e.name = 'note_opened') as notes_opened,
  count(*) filter (where e.name = 'search_run') as searches,
  count(*) filter (where e.card_accepted) as cards_accepted,
  count(*) filter (where e.card_dismissed) as cards_dismissed,
  count(*) filter (where e.name = 'related_note_opened') as related_opened,
  bool_or(e.value) as valuable,
  -- Opened the app and did nothing at all.
  bool_and(e.name = 'app_opened') as bounced
from analytics.events e
group by e.session_id, e.user_id;

/* One row per person per day. */
create or replace view analytics.daily_activity as
select
  (e.occurred_at at time zone 'utc')::date as day,
  e.user_id,
  u.email,
  count(distinct e.session_id) as sessions,
  round(count(*) filter (where e.name = 'heartbeat') / 2.0, 1) as active_minutes,
  round(count(*) filter (where e.name = 'heartbeat' and e.sample) / 2.0, 1) as sample_minutes,
  bool_or(e.value) as found_value,
  count(*) filter (where e.name = 'note_created') as notes_created,
  count(*) filter (where e.name = 'note_edited') as notes_edited,
  count(*) filter (where e.name = 'note_opened') as notes_opened,
  count(*) filter (where e.name = 'search_run') as searches,
  count(*) filter (where e.name = 'suggestions_viewed') as suggestions_viewed,
  count(*) filter (where e.name = 'card_opened') as cards_opened,
  count(*) filter (where e.card_accepted) as cards_accepted,
  count(*) filter (where e.card_dismissed) as cards_dismissed,
  count(*) filter (where e.name = 'card_undone') as cards_undone,
  count(*) filter (where e.name = 'related_note_opened') as related_opened,
  count(*) filter (where e.name = 'share_link_created') as share_links_created,
  count(*) filter (where e.name = 'share_link_copied') as share_links_copied,
  count(*) filter (where e.name = 'shared_notes_added') as shared_notes_added,
  count(*) filter (where e.name = 'vault_opened') as vaults_opened,
  count(*) filter (where e.name = 'shared_note_opened') as shared_notes_opened,
  count(*) filter (where e.used_shared) as shared_used_in_search,
  coalesce(sum((e.props->>'shared_related')::int) filter (where e.name = 'search_run' and e.props->>'shared_related' ~ '^\d+$'), 0) as shared_in_results
from analytics.events e
left join auth.users u on u.id = e.user_id
group by 1, e.user_id, u.email;

/* One row per day: who showed up, who used it, who got value. */
create or replace view analytics.daily_users as
select
  day,
  count(*) as users_opened,
  count(*) filter (where active_minutes > 0) as users_active,
  count(*) filter (where found_value) as users_found_value,
  round(avg(active_minutes) filter (where active_minutes > 0), 1) as avg_active_minutes
from analytics.daily_activity
group by day;

/* One row per person: how often they come back, and how much they use it. */
create or replace view analytics.user_summary as
select
  a.user_id,
  a.email,
  min(a.day) as first_day,
  max(a.day) as last_day,
  count(*) filter (where a.day > current_date - 7) as days_active_last_7,
  count(*) filter (where a.day > current_date - 30) as days_active_last_30,
  count(*) filter (where a.found_value) as days_found_value,
  sum(a.active_minutes) filter (where a.day > current_date - 7) as active_minutes_last_7,
  sum(a.active_minutes) as active_minutes_total,
  sum(a.notes_created) as notes_created,
  sum(a.notes_edited) as notes_edited,
  sum(a.searches) as searches,
  sum(a.suggestions_viewed) as suggestions_viewed,
  sum(a.cards_opened) as cards_opened,
  sum(a.cards_accepted) as cards_accepted,
  sum(a.cards_dismissed) as cards_dismissed,
  sum(a.related_opened) as related_opened,
  sum(a.share_links_created) as share_links_created,
  sum(a.shared_notes_added) as shared_notes_added,
  sum(a.shared_notes_opened) as shared_notes_opened
from analytics.daily_activity a
group by a.user_id, a.email;

/* Weekly retention: of the people who started in a week, how many were active N weeks later. */
create or replace view analytics.weekly_retention as
with weeks as (
  select distinct user_id, date_trunc('week', day)::date as week
  from analytics.daily_activity
  where active_minutes > 0
), cohorts as (
  select user_id, min(week) as cohort_week from weeks group by user_id
)
select
  c.cohort_week,
  (w.week - c.cohort_week) / 7 as weeks_later,
  count(distinct w.user_id) as users
from cohorts c
join weeks w on w.user_id = c.user_id
group by 1, 2;

/* One row per share link: who made it, when, and how often it was opened. */
create or replace view analytics.share_links as
select
  l.id as link_id,
  l.user_id,
  u.email,
  l.created_at,
  l.revoked_at,
  (select count(*) from public.share_link_notes n where n.link_id = l.id) as notes,
  count(v.id) as views,
  count(v.id) filter (where v.viewer_id is not null) as signed_in_views,
  count(distinct v.viewer_id) as signed_in_viewers,
  max(v.viewed_at) as last_viewed_at
from public.share_links l
left join auth.users u on u.id = l.user_id
left join public.share_link_views v on v.link_id = l.id
group by l.id, l.user_id, u.email, l.created_at, l.revoked_at;

revoke all on all tables in schema analytics from public, anon, authenticated;
