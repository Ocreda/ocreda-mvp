/*
  # Estimated usage history, from before tracking started

  `app_events` (migration 20261209120000) only knows what happened after it
  was deployed. This rebuilds an estimate of earlier use from what the
  database already holds:

  - AI requests (`ai_usage`): searches, note processing (runs when a note is
    written or filed), questions to the chat, onboarding, and document
    imports. Embedding requests are left out: they can run without the
    person being there.
  - Notes, by when they were made. A note dated before its owner's account
    existed was imported with its original date, so it says nothing about
    when they were here and is left out. Several notes made in the same
    minute are one import. Sample notes and shared notes are left out.
  - Card choices, share links made, and shared notes added.

  These signals are grouped into visits the same way tracking does: a visit
  ends after 30 minutes with nothing. A visit's time is from its first
  signal to its last, plus 2 minutes, so it is low: time spent reading
  between signals leaves no trace, and a visit that only read leaves none at
  all.

  Estimates are used only for days before tracking started (the first day
  in `app_events`). From that day on, the tracked numbers are used. Every
  row from an estimate is marked `estimated`.

  The per-day, per-person, retention views of 20261209120000 are rebuilt on
  `analytics.all_daily_activity`, which joins the two, so they reach back
  past the start of tracking.
*/

/* Everything known to have been done by a person, before or after tracking began. */
create or replace view analytics.history_signals as
with ai as (
  select
    u.user_id,
    u.created_at as at,
    case
      when u.feature in ('find-relevant-notes', 'note-why-experiment') then 'search'
      when u.feature = 'process-note' then 'note_processed'
      when u.feature in ('chat-message', 'handle-message') then 'chat'
      when u.feature in ('guided-chat', 'guided-notes') then 'onboarding'
      when u.feature = 'extract-document' then 'import'
      else 'other'
    end as kind
  from public.ai_usage u
  where u.user_id is not null
    and u.feature not in ('embed-notes', 'semantic-retrieval', 'semantic-retrieval-experiment')
), notes_by_minute as (
  select n.user_id, date_trunc('minute', n.created_at) as minute, count(*) as made, min(n.created_at) as at
  from public.notes n
  join auth.users owner on owner.id = n.user_id
  where n.created_at >= owner.created_at
    and coalesce(n.is_sample, false) = false
    and n.vault_id is null
  group by n.user_id, date_trunc('minute', n.created_at)
), notes as (
  -- One note in a minute was written; several at once were imported.
  select user_id, at, case when made > 3 then 'import' else 'note_written' end as kind
  from notes_by_minute
  union all
  -- The rest of the notes written one by one in that minute.
  select b.user_id, b.at, 'note_written'
  from notes_by_minute b, generate_series(2, b.made) g
  where b.made between 2 and 3
)
select user_id, at, kind from ai where kind <> 'other'
union all
select user_id, at, kind from notes
union all
select d.user_id, d.updated_at,
  case when d.choice in ('rejected', 'downgraded') then 'card_dismissed' else 'card_accepted' end
from public.note_card_decisions d
union all
select l.user_id, l.created_at, 'share_link_created' from public.share_links l
union all
select v.user_id, v.accepted_at, 'shared_notes_added' from public.vaults v
union all
select c.user_id, c.copied_at, 'shared_notes_added' from public.share_link_copies c;

/* The first day of real tracking. Before it, numbers come from the estimate. */
create or replace view analytics.tracking_start as
select coalesce((min(e.occurred_at) at time zone 'utc')::date, 'infinity'::date) as day
from public.app_events e;

/* Estimated visits: signals grouped with the same 30-minute rule as tracking. */
create or replace view analytics.estimated_visits as
with ordered as (
  select s.*, lag(s.at) over (partition by s.user_id order by s.at) as previous_at
  from analytics.history_signals s
), marked as (
  select o.*, case when o.previous_at is null or o.at - o.previous_at > interval '30 minutes' then 1 else 0 end as starts_visit
  from ordered o
), numbered as (
  select m.*, sum(m.starts_visit) over (partition by m.user_id order by m.at rows unbounded preceding) as visit
  from marked m
)
select
  n.user_id,
  n.visit,
  min(n.at) as started_at,
  max(n.at) as ended_at,
  round((extract(epoch from max(n.at) - min(n.at)) / 60 + 2)::numeric, 1) as estimated_minutes,
  count(*) filter (where n.kind = 'search') as searches,
  count(*) filter (where n.kind = 'note_written') as notes_written,
  count(*) filter (where n.kind = 'note_processed') as notes_processed,
  count(*) filter (where n.kind = 'chat') as chats,
  count(*) filter (where n.kind = 'onboarding') as onboarding,
  count(*) filter (where n.kind = 'import') as imports,
  count(*) filter (where n.kind = 'card_accepted') as cards_accepted,
  count(*) filter (where n.kind = 'card_dismissed') as cards_dismissed,
  count(*) filter (where n.kind = 'share_link_created') as share_links_created,
  count(*) filter (where n.kind = 'shared_notes_added') as shared_notes_added,
  -- Value as tracking counts it: writing, searching, a card, a question, shared notes.
  bool_or(n.kind in ('search', 'note_written', 'note_processed', 'chat', 'card_accepted', 'shared_notes_added')) as valuable
from numbered n
group by n.user_id, n.visit;

/* Estimated activity per person per day, by the day each visit started. */
create or replace view analytics.estimated_daily_activity as
select
  (v.started_at at time zone 'utc')::date as day,
  v.user_id,
  u.email,
  count(*) as visits,
  sum(v.estimated_minutes) as estimated_minutes,
  bool_or(v.valuable) as found_value,
  -- A note written shows as a note made or as note processing; not both.
  sum(greatest(v.notes_written, v.notes_processed)) as notes_created,
  sum(v.searches) as searches,
  sum(v.chats) as chats,
  sum(v.imports) as imports,
  sum(v.cards_accepted) as cards_accepted,
  sum(v.cards_dismissed) as cards_dismissed,
  sum(v.share_links_created) as share_links_created,
  sum(v.shared_notes_added) as shared_notes_added
from analytics.estimated_visits v
left join auth.users u on u.id = v.user_id
group by 1, v.user_id, u.email;

/*
  One row per person per day: tracked from the day tracking started, the
  estimate before it. Columns the estimate cannot know are 0.
*/
create or replace view analytics.all_daily_activity as
select
  a.day, a.user_id, a.email, a.sessions, a.active_minutes, a.sample_minutes, a.found_value,
  a.notes_created, a.notes_edited, a.notes_opened, a.searches, a.suggestions_viewed,
  a.cards_opened, a.cards_accepted, a.cards_dismissed, a.cards_undone, a.related_opened,
  a.share_links_created, a.share_links_copied, a.shared_notes_added, a.vaults_opened,
  a.shared_notes_opened, a.shared_used_in_search, a.shared_in_results,
  false as estimated
from analytics.daily_activity a, analytics.tracking_start t
where a.day >= t.day
union all
select
  e.day, e.user_id, e.email, e.visits, e.estimated_minutes, 0, e.found_value,
  e.notes_created, 0, 0, e.searches, 0,
  0, e.cards_accepted, e.cards_dismissed, 0, 0,
  e.share_links_created, 0, e.shared_notes_added, 0,
  0, 0, 0,
  true
from analytics.estimated_daily_activity e, analytics.tracking_start t
where e.day < t.day;

/* One row per day: who showed up, who used it, who got value. Now reaches back with estimates. */
create or replace view analytics.daily_users as
select
  day,
  count(*) as users_opened,
  count(*) filter (where active_minutes > 0) as users_active,
  count(*) filter (where found_value) as users_found_value,
  round(avg(active_minutes) filter (where active_minutes > 0), 1) as avg_active_minutes,
  bool_or(estimated) as estimated
from analytics.all_daily_activity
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
  sum(a.shared_notes_opened) as shared_notes_opened,
  count(*) filter (where a.estimated) as estimated_days
from analytics.all_daily_activity a
group by a.user_id, a.email;

/* Weekly retention, reaching back with estimates. */
create or replace view analytics.weekly_retention as
with weeks as (
  select distinct user_id, date_trunc('week', day)::date as week
  from analytics.all_daily_activity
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

revoke all on all tables in schema analytics from public, anon, authenticated;
