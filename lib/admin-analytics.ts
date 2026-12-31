import { supabase } from './supabase';
import { STARTER_VAULTS } from './starter-vaults';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * The admin Analytics page's data, from admin_app_analytics() (migration
 * 20261209130000). Only accounts in public.app_admins can load it; the
 * database refuses everyone else.
 */

export const ANALYTICS_WINDOWS = [1, 7, 30, 90] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];

/** The last few days, or a range of days (YYYY-MM-DD) that the database keeps within the data. */
export type AnalyticsRange = { days: AnalyticsWindow } | { start: string; end: string };

export interface AnalyticsTotals {
  people: number;
  active_people: number;
  value_people: number;
  active_minutes: number;
  /** Days in the window that come from the estimate of earlier use. */
  estimated_days: number;
  sessions: number;
  bounced_sessions: number;
  valuable_sessions: number;
  notes_created: number;
  notes_edited: number;
  notes_opened: number;
  searches: number;
  suggestions_viewed: number;
  cards_opened: number;
  cards_accepted: number;
  cards_dismissed: number;
  cards_undone: number;
  related_opened: number;
}

export interface AnalyticsDay {
  day: string;
  people: number;
  active_people: number;
  value_people: number;
  avg_active_minutes: number | null;
  /** Before tracking started: rebuilt from AI requests, notes and choices. */
  estimated: boolean;
}

export interface AnalyticsPerson {
  user_id: string;
  email: string | null;
  days_active: number;
  days_found_value: number;
  estimated_days: number;
  active_minutes: number;
  sample_minutes: number;
  sessions: number;
  bounced_sessions: number;
  valuable_sessions: number;
  notes_created: number;
  notes_edited: number;
  searches: number;
  suggestions_viewed: number;
  cards_opened: number;
  cards_accepted: number;
  cards_dismissed: number;
  related_opened: number;
  share_links_created: number;
  shared_notes_opened: number;
  first_seen: string;
  last_seen: string;
}

export interface AnalyticsRetention {
  cohort_week: string;
  weeks_later: number;
  users: number;
}

export interface AnalyticsShareLink {
  email: string | null;
  created_at: string;
  revoked: boolean;
  notes: number;
  views: number;
  signed_in_viewers: number;
  last_viewed_at: string | null;
}

export interface AnalyticsSharing {
  /** Links made in the window, read from share_links, so older links count too. */
  links_created: number;
  people_sharing: number;
  links_copied: number;
  /** Times a link was opened by someone other than its owner, signed in or not. */
  link_views: number;
  signed_in_viewers: number;
  shared_notes_added: number;
  vaults_opened: number;
  shared_notes_opened: number;
  /** Shared notes among what searches brought back. */
  shared_in_results: number;
  /** Related notes opened or cards accepted that came from shared notes. */
  shared_used_in_search: number;
  people_using_shared: number;
  /** The 20 newest links, whenever they were made. */
  links: AnalyticsShareLink[];
}

export interface AdminAnalytics {
  days: number;
  since: string;
  until: string;
  /** The first day anyone used the app; a custom range cannot start earlier. */
  first_day: string;
  /** Today in UTC, the latest a custom range can end. */
  today: string;
  /** The first day of real tracking; days before it are estimates. Null before any tracking. */
  tracking_since: string | null;
  totals: AnalyticsTotals;
  daily: AnalyticsDay[];
  users: AnalyticsPerson[];
  retention: AnalyticsRetention[];
  sharing: AnalyticsSharing;
  /** Made-up numbers, shown in local mode, which records nothing. */
  example?: boolean;
}

export async function getAdminAnalytics(range: AnalyticsRange): Promise<AdminAnalytics> {
  if (IS_LOCAL_MODE) return exampleAnalytics(range);  // DEV-LOCAL-MODE
  const { data, error } = await supabase.rpc('admin_app_analytics', 'days' in range
    ? { days: range.days }
    : { days: null, start_day: range.start, end_day: range.end });
  if (error) {
    if (error.code === '42501') throw new Error('This page is only for admins.');
    if (error.code === 'PGRST202' || error.code === '42883') throw new Error('Analytics are not set up yet: run the analytics migrations on Supabase.');
    throw new Error("Couldn't load analytics right now.");
  }
  return data as AdminAnalytics;
}

export type TrialState = 'not_started' | 'active' | 'ended' | 'subscribed' | 'past_due';

/** Someone with an account, whether or not they used the app lately. */
export interface AdminPerson {
  user_id: string;
  email: string | null;
  /** From their profile or Google account. Null when neither has one. */
  name: string | null;
  signed_up: string;
  last_seen: string | null;
  trial: TrialState;
  /** Null until billing launches. */
  trial_ends_at: string | null;
}

export interface AdminPeople {
  /** Today in UTC. */
  today: string;
  billing_launched: boolean;
  people: AdminPerson[];
}

/** Everyone with an account, from admin_people() (migration 20261230120000). */
export async function getAdminPeople(): Promise<AdminPeople> {
  if (IS_LOCAL_MODE) return examplePeople();  // DEV-LOCAL-MODE
  const { data, error } = await supabase.rpc('admin_people');
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new Error('Names, free trials and growth are not set up yet: run 20261230120000_admin_people.sql on Supabase.');
    throw new Error("Couldn't load names, free trials and growth right now.");
  }
  return data as AdminPeople;
}

export interface VaultPicks {
  id: string;
  name: string;
  /** People who picked it on the landing page and signed in. */
  landing: number;
  /** People who have it now, however they added it. */
  have: number;
}

/** How many people picked and have each famous person's vault, most owned first, from admin_vault_picks() (migration 20261231120000). */
export async function getVaultPicks(): Promise<VaultPicks[]> {
  let counts: { landing: Record<string, number>; have: Record<string, number> };
  if (IS_LOCAL_MODE) counts = { landing: { [STARTER_VAULTS[0].slug]: 8 }, have: { [STARTER_VAULTS[0].id]: 8, [STARTER_VAULTS[1].id]: 3 } };  // DEV-LOCAL-MODE
  else {
    const { data, error } = await supabase.rpc('admin_vault_picks');
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883') throw new Error('Vault picks are not set up yet: run 20261231120000_admin_vault_picks.sql on Supabase.');
      throw new Error("Couldn't load vault picks right now.");
    }
    counts = data;
  }
  return STARTER_VAULTS
    .map((vault) => ({ id: vault.id, name: vault.name, landing: counts.landing[vault.slug] ?? 0, have: counts.have[vault.id] ?? 0 }))
    .sort((a, b) => b.have - a.have || b.landing - a.landing);
}

// DEV-LOCAL-MODE: example people, some of whom are in exampleAnalytics too.
function examplePeople(): AdminPeople {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
  const person = (email: string, name: string | null, joined: number, trial: TrialState = joined < 30 ? 'active' : 'ended'): AdminPerson => (
    { user_id: email, email, name, signed_up: at(-joined), last_seen: at(-joined / 3), trial, trial_ends_at: at(30 - joined) });
  const others = Array.from({ length: 34 }, (_, index) => person(`person${index + 1}@example.com`, index % 3 ? `Example Person ${index + 1}` : null, Math.round((index * index) / 7) + 2.2));
  return { today: new Date(now).toISOString().slice(0, 10), billing_launched: true, people: [
    person('maya@example.com', 'Maya Example', 26.5), person('sam@example.com', 'Sam Example', 70, 'subscribed'), person('lee@example.com', null, 12), person('kim@example.com', 'Kim Example', 29.6), ...others,
  ] };
}

// DEV-LOCAL-MODE: example numbers so the page can be seen without Supabase.
function exampleAnalytics(range: AnalyticsRange): AdminAnalytics {
  const now = new Date();
  const isoDay = (date: Date) => date.toISOString().slice(0, 10);
  const firstDay = new Date(now.getTime() - 60 * 86_400_000);
  // A custom range is kept within the example's data, as the database does.
  const clamp = (value: string) => (value < isoDay(firstDay) ? isoDay(firstDay) : value > isoDay(now) ? isoDay(now) : value);
  const end = 'days' in range ? isoDay(now) : clamp(range.end);
  const start = 'days' in range ? null : clamp(range.start < end ? range.start : end);
  const today = new Date(`${end}T12:00:00Z`);
  const days = 'days' in range ? range.days : Math.round((Date.parse(end) - Date.parse(start!)) / 86_400_000) + 1;
  const daily: AnalyticsDay[] = Array.from({ length: days }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (days - 1 - index));
    const people = 3 + ((index * 7) % 5);
    return { day: day.toISOString().slice(0, 10), people, active_people: people - 1, value_people: Math.max(1, people - 3), avg_active_minutes: 6 + ((index * 3) % 9), estimated: index < days - 3 };
  });
  const person = (email: string, days_active: number, active_minutes: number, accepted: number, lastHoursAgo: number): AnalyticsPerson => ({
    user_id: email, email, days_active, days_found_value: days_active, estimated_days: Math.max(0, days_active - 2), active_minutes, sample_minutes: Math.round(active_minutes / 5), sessions: days_active + 2,
    bounced_sessions: 1, valuable_sessions: days_active, notes_created: days_active * 2, notes_edited: days_active, searches: days_active * 3, suggestions_viewed: days_active * 2,
    cards_opened: accepted * 2 + 1, cards_accepted: accepted, cards_dismissed: Math.ceil(accepted / 2), related_opened: accepted + 1,
    share_links_created: accepted > 5 ? 2 : 0, shared_notes_opened: accepted > 1 ? 3 : 0,
    first_seen: new Date(today.getTime() - 20 * 86_400_000).toISOString(), last_seen: new Date(today.getTime() - lastHoursAgo * 3_600_000).toISOString(),
  });
  const users = [person('maya@example.com', Math.min(days, 6), 84, 9, 2), person('sam@example.com', Math.min(days, 3), 31.5, 3, 30), person('lee@example.com', 1, 0.5, 0, 120)];
  const sum = (key: keyof AnalyticsPerson) => users.reduce((total, item) => total + (item[key] as number), 0);
  const weekStart = (weeksAgo: number) => {
    const day = new Date(today);
    day.setDate(today.getDate() - ((today.getDay() + 6) % 7) - weeksAgo * 7);
    return day.toISOString().slice(0, 10);
  };
  const retention: AnalyticsRetention[] = [];
  for (let cohort = 3; cohort >= 0; cohort--) {
    const size = 4 + cohort;
    for (let later = 0; later <= cohort; later++) retention.push({ cohort_week: weekStart(cohort), weeks_later: later, users: Math.max(1, Math.round(size * (later === 0 ? 1 : 0.6 / later))) });
  }
  return {
    days, since: daily[0].day, until: end, first_day: isoDay(firstDay), today: isoDay(now), example: true, daily, users, retention,
    tracking_since: daily[Math.max(0, days - 3)].day,
    sharing: {
      links_created: 2, people_sharing: 1, links_copied: 3, link_views: 11, signed_in_viewers: 2, shared_notes_added: 2, vaults_opened: 4,
      shared_notes_opened: 3, shared_in_results: 9, shared_used_in_search: 2, people_using_shared: 2,
      links: [
        { email: 'maya@example.com', created_at: new Date(today.getTime() - 2 * 86_400_000).toISOString(), revoked: false, notes: 5, views: 8, signed_in_viewers: 2, last_viewed_at: new Date(today.getTime() - 3_600_000).toISOString() },
        { email: 'maya@example.com', created_at: new Date(today.getTime() - 30 * 86_400_000).toISOString(), revoked: true, notes: 2, views: 3, signed_in_viewers: 0, last_viewed_at: new Date(today.getTime() - 25 * 86_400_000).toISOString() },
      ],
    },
    totals: {
      people: 5, active_people: 4, value_people: 2, estimated_days: Math.max(0, days - 3), active_minutes: sum('active_minutes'), sessions: sum('sessions'),
      bounced_sessions: sum('bounced_sessions'), valuable_sessions: sum('valuable_sessions'), notes_created: sum('notes_created'), notes_opened: 41,
      notes_edited: sum('notes_edited'), suggestions_viewed: sum('suggestions_viewed'),
      searches: sum('searches'), cards_opened: sum('cards_opened'), cards_accepted: sum('cards_accepted'), cards_dismissed: sum('cards_dismissed'),
      cards_undone: 2, related_opened: sum('related_opened'),
    },
  };
}
