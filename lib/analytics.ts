import { supabase } from './supabase';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * Usage analytics, kept in Supabase (`app_events`, migration 20261209120000).
 *
 * - `track(name, props)` records one thing the person did. Props hold ids,
 *   kinds and counts only, never note text.
 * - While the app is open, a `heartbeat` is recorded every 30 seconds, but
 *   only when the tab is visible and the person typed, clicked or scrolled in
 *   the last minute. Active time is counted from these, so an idle tab counts
 *   as nothing.
 * - A session is renewed after 30 minutes with no activity.
 * - Events are sent in batches, and whatever is waiting is sent when the tab
 *   is hidden or closed. A failure is dropped quietly: analytics must never
 *   get in the way of the app.
 *
 * In local dev mode nothing is sent; the events are kept on
 * `window.__ocredaEvents` so they can be checked by hand.
 */

export type AnalyticsEvent =
  | 'app_opened'
  | 'heartbeat'
  | 'note_created'
  | 'note_edited'
  | 'note_opened'
  | 'notes_imported'
  | 'notes_shared'
  | 'search_run'
  | 'suggestions_viewed'
  | 'card_opened'
  | 'card_chosen'
  | 'card_undone'
  | 'related_note_opened'
  | 'related_note_hidden'
  | 'related_note_unhidden'
  // Sharing: the sharer's side.
  | 'share_link_created'
  | 'share_link_copied'
  | 'share_link_turned_off'
  // Sharing: the receiver's side. Views of a link are counted apart, in
  // share_link_views, since most visitors are not signed in.
  | 'shared_notes_added'
  | 'starter_vault_added'
  | 'vault_opened'
  | 'vault_search_toggled'
  | 'shared_note_opened'
  // Opening the app couldn't load the notes (props: attempt, online, sample).
  | 'notes_load_failed';

type Props = Record<string, string | number | boolean | null>;
type Row = { session_id: string; name: AnalyticsEvent; props: Props; sample: boolean; occurred_at: string };

const HEARTBEAT_MS = 30_000;
const ACTIVE_WINDOW_MS = 60_000;
const SESSION_GAP_MS = 30 * 60_000;
const FLUSH_MS = 15_000;
const MAX_WAITING = 200;

let userId: string | null = null;
let sample = false;
let sessionId: string | null = null;
let lastActivityAt = 0;
let lastInputAt = 0;
let waiting: Row[] = [];
let started = false;
// Keys already recorded with trackOnce, so a repeat in the same visit is not counted again.
const recorded = new Set<string>();
// Set when the table is not there yet (migration not run), so the app stops trying.
let disabled = false;

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function flush(): Promise<void> {
  if (!waiting.length || disabled) return Promise.resolve();
  const batch = waiting;
  const owner = userId;
  waiting = [];
  if (IS_LOCAL_MODE) return Promise.resolve();  // DEV-LOCAL-MODE
  return Promise.resolve(supabase.from('app_events').insert(batch)).then(({ error }) => {
    if (!error) return;
    if (error.code === '42P01' || error.code === 'PGRST205') { disabled = true; return; }
    // Kept for the next try, unless too much is already waiting. Never sent
    // once someone else signs in: the database files rows under whoever is signed in.
    if (userId === owner && waiting.length + batch.length <= MAX_WAITING) waiting = [...batch, ...waiting];
  }).catch(() => undefined);
}

/** Sends whatever is waiting now, as before signing out. Never throws. */
export function flushAnalytics(): Promise<void> {
  return flush();
}

/** Records one thing the person did. Does nothing until someone is signed in. */
export function track(name: AnalyticsEvent, props: Props = {}): void {
  if (!userId || disabled || typeof window === 'undefined') return;
  const now = Date.now();
  if (!sessionId || now - lastActivityAt > SESSION_GAP_MS) sessionId = newId();
  lastActivityAt = now;
  const row: Row = { session_id: sessionId, name, props, sample, occurred_at: new Date(now).toISOString() };
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const log = ((window as unknown as { __ocredaEvents?: Row[] }).__ocredaEvents ??= []);
    log.push(row);
    if (log.length > 500) log.shift();
  }
  waiting.push(row);
  if (waiting.length > MAX_WAITING) waiting.shift();
  if (waiting.length >= 50) void flush();
}

/** Records an event only the first time `key` is seen while the app stays open. */
export function trackOnce(key: string, name: AnalyticsEvent, props: Props = {}): void {
  if (!userId || recorded.has(key)) return;
  recorded.add(key);
  track(name, props);
}

function startTimers(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const markInput = () => { lastInputAt = Date.now(); };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const) {
    window.addEventListener(type, markInput, { passive: true, capture: true });
  }
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastInputAt < ACTIVE_WINDOW_MS) track('heartbeat');
  }, HEARTBEAT_MS);
  window.setInterval(() => void flush(), FLUSH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flush(); });
  window.addEventListener('pagehide', () => void flush());
}

/** Whether what follows happens in the sample vault. */
export function setAnalyticsSample(inSample: boolean): void {
  sample = inSample;
}

/**
 * Who is signed in, called by the auth provider whenever that changes, so
 * every page is covered. The first call for a person records `app_opened`.
 */
export function setAnalyticsUser(id: string | null): void {
  if (typeof window === 'undefined') return;
  if (id === userId) return;
  void flush();
  userId = id;
  sessionId = null;
  recorded.clear();
  if (!id) return;
  startTimers();
  track('app_opened');
}
