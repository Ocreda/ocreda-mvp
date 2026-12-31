'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { format, formatDistanceToNow, parseISO } from 'date-fns';
import { ArrowDown, ChevronsUpDown, Loader as Loader2, RefreshCw } from 'lucide-react';
import Navigation from '@/components/Navigation';
import SidebarMain from '@/components/SidebarMain';
import { useAuth } from '@/lib/auth-context';
import { isAdmin } from '@/lib/admin-usage';
import { AdminAnalytics, AdminPeople, AdminPerson, AnalyticsPerson, ANALYTICS_WINDOWS, AnalyticsRange, getAdminAnalytics, getAdminPeople, getVaultPicks, VaultPicks } from '@/lib/admin-analytics';
import GrowthSection from '@/components/GrowthSection';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * How people use the app: who comes back, how long they actually use it, and
 * whether they find value. Read from the app_events log through
 * admin_app_analytics(). Visible only to accounts in public.app_admins.
 */

const WINDOW_LABELS: Record<(typeof ANALYTICS_WINDOWS)[number], string> = { 1: 'Today', 7: '7 days', 30: '30 days', 90: '90 days' };

/** A day as YYYY-MM-DD, moved by a number of days. */
function shiftDay(day: string, by: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
}

function clampDay(day: string, min: string, max: string): string {
  return day < min ? min : day > max ? max : day;
}

function count(value: number): string {
  return Math.round(value).toLocaleString();
}

function minutes(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value === 0) return '0 min';
  if (value < 60) return `${Number(value.toFixed(1))} min`;
  const hours = Math.floor(value / 60);
  return `${hours} h ${Math.round(value - hours * 60)} min`;
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
    <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{value}</p>
    {note && <p className="mt-1 text-[11px] text-muted-foreground">{note}</p>}
  </div>;
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <section className="mb-6 rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label={title}>
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h2>
      {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
    </div>
    {children}
  </section>;
}

const DAY_MS = 86_400_000;

/** Trials about to end first, then the ones that ended, latest first, then everyone with no trial to watch. */
function byTrialEnd(a: AdminPerson, b: AdminPerson): number {
  const group = { active: 0, ended: 1, past_due: 2, subscribed: 3, not_started: 4 };
  if (a.trial !== b.trial) return group[a.trial] - group[b.trial];
  const ends = (person: AdminPerson) => Date.parse(person.trial_ends_at ?? person.signed_up);
  return a.trial === 'active' ? ends(a) - ends(b) : ends(b) - ends(a);
}

function TrialCell({ person }: { person: AdminPerson | undefined }) {
  if (!person) return <span className="text-muted-foreground">—</span>;
  if (person.trial === 'subscribed') return <>Subscribed</>;
  if (person.trial === 'past_due') return <>Payment failed</>;
  if (person.trial === 'not_started' || !person.trial_ends_at) return <span className="text-muted-foreground">Not started</span>;
  const ends = parseISO(person.trial_ends_at);
  if (person.trial === 'ended') return <span className="text-muted-foreground">Ended {format(ends, 'MMM d')}</span>;
  const left = Math.ceil((ends.getTime() - Date.now()) / DAY_MS);
  return <><span className={left <= 7 ? 'font-medium text-amber-800 dark:text-amber-300' : ''}>{left <= 1 ? 'Less than a day left' : `${left} days left`}</span><span className="mt-0.5 block text-[11px] text-muted-foreground">Ends {format(ends, 'MMM d')}</span></>;
}

function SortButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} className={`inline-flex items-center gap-1 whitespace-nowrap uppercase tracking-wider hover:text-foreground ${on ? 'font-semibold text-foreground' : 'font-medium'}`}>{children}{on ? <ArrowDown className="h-3 w-3" aria-hidden="true" /> : <ChevronsUpDown className="h-3 w-3" aria-hidden="true" />}</button>;
}

export default function AdminAnalyticsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [range, setRange] = useState<AnalyticsRange>({ days: 7 });
  // The days a custom range may cover: from the first day anyone used the app to today.
  const [limits, setLimits] = useState<{ first: string; today: string } | null>(null);
  const custom = 'start' in range;
  const rangeKey = 'days' in range ? String(range.days) : `${range.start}:${range.end}`;
  const [data, setData] = useState<AdminAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloads, setReloads] = useState(0);
  // Everyone with an account. Loads apart, so the rest of the page works without it.
  const [everyone, setEveryone] = useState<AdminPeople | null>(null);
  const [everyoneError, setEveryoneError] = useState('');
  const [vaultPicks, setVaultPicks] = useState<VaultPicks[] | null>(null);
  const [vaultPicksError, setVaultPicksError] = useState('');
  const [sortBy, setSortBy] = useState<'active' | 'trial'>('active');

  useEffect(() => {
    if (!user) { router.replace('/auth'); return; }
    if (IS_LOCAL_MODE) { setAllowed(true); return; }  // DEV-LOCAL-MODE
    let active = true;
    isAdmin().then((admin) => { if (active) setAllowed(admin); });
    return () => { active = false; };
  }, [user, router]);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setLoading(true);
    setError('');
    getAdminAnalytics(range)
      .then((loaded) => {
        if (!active) return;
        setData(loaded);
        setLimits({ first: loaded.first_day, today: loaded.today });
      })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Couldn't load analytics right now."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // rangeKey stands for range, which is a new object on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, rangeKey, reloads]);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    getAdminPeople()
      .then((loaded) => { if (active) { setEveryone(loaded); setEveryoneError(''); } })
      .catch((err) => { if (active) setEveryoneError(err instanceof Error ? err.message : "Couldn't load names, free trials and growth right now."); });
    getVaultPicks()
      .then((loaded) => { if (active) { setVaultPicks(loaded); setVaultPicksError(''); } })
      .catch((err) => { if (active) setVaultPicksError(err instanceof Error ? err.message : "Couldn't load vault picks right now."); });
    return () => { active = false; };
  }, [allowed, reloads]);

  const accounts = useMemo(() => new Map((everyone?.people ?? []).map((person) => [person.user_id, person])), [everyone]);
  const nameByEmail = useMemo(() => new Map((everyone?.people ?? []).map((person) => [person.email, person.name])), [everyone]);
  /** By activity: people who used the app in these days. By trial: everyone, as a trial also runs out for people who went quiet. */
  const rows = useMemo((): { id: string; account?: AdminPerson; use?: AnalyticsPerson }[] => {
    const used = data?.users ?? [];
    if (sortBy === 'active' || !everyone) return used.map((use) => ({ id: use.user_id, account: accounts.get(use.user_id), use }));
    const useById = new Map(used.map((use) => [use.user_id, use]));
    return [...everyone.people].sort(byTrialEnd).map((account) => ({ id: account.user_id, account, use: useById.get(account.user_id) }));
  }, [accounts, data, everyone, sortBy]);

  /** Custom starts on the last 7 days, kept within the data. */
  const chooseCustom = () => {
    if (!limits || custom) return;
    setRange({ start: clampDay(shiftDay(limits.today, -6), limits.first, limits.today), end: limits.today });
  };
  const setStart = (value: string) => {
    if (!limits || !('start' in range) || !value) return;
    setRange({ start: clampDay(value, limits.first, range.end), end: range.end });
  };
  const setEnd = (value: string) => {
    if (!limits || !('start' in range) || !value) return;
    setRange({ start: range.start, end: clampDay(value, range.start, limits.today) });
  };

  // Retention as a grid: one row per starting week, one column per week after.
  const retention = useMemo(() => {
    const rows = new Map<string, Map<number, number>>();
    for (const cell of data?.retention ?? []) {
      if (!rows.has(cell.cohort_week)) rows.set(cell.cohort_week, new Map());
      rows.get(cell.cohort_week)!.set(cell.weeks_later, cell.users);
    }
    const weeks = Math.max(0, ...(data?.retention ?? []).map((cell) => cell.weeks_later));
    return { rows: Array.from(rows.entries()).sort((a, b) => b[0].localeCompare(a[0])), weeks };
  }, [data]);

  const totals = data?.totals;
  const days_shown = [...(data?.daily ?? [])].reverse();

  return (
    <div className="min-h-screen bg-background">
      <Navigation />
      <SidebarMain>
        <div data-clarity-mask="True" className="mx-auto max-w-6xl px-4 pb-24 pt-4 sm:px-6 sm:pt-10">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">Analytics</h1>
              <p className="mt-1 text-sm text-muted-foreground">Who comes back, how long they use the app, and whether they find value. Only admins see this page. <Link href="/admin" className="text-[#487BE9] hover:underline">AI usage →</Link></p>
              {data && <p className="mt-1 text-xs text-muted-foreground">Showing {data.since === data.until ? format(parseISO(data.since), 'MMM d, yyyy') : `${format(parseISO(data.since), 'MMM d, yyyy')} – ${format(parseISO(data.until), 'MMM d, yyyy')}`} ({count(data.days)} {data.days === 1 ? 'day' : 'days'}, UTC)</p>}
            </div>
            {allowed && <div className="flex flex-wrap items-center justify-end gap-2">
              {custom && limits && <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <label className="sr-only" htmlFor="analytics-start">From</label>
                <input id="analytics-start" type="date" value={range.start} min={limits.first} max={range.end} onChange={(event) => setStart(event.target.value)} className="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground" />
                <span aria-hidden="true">–</span>
                <label className="sr-only" htmlFor="analytics-end">To</label>
                <input id="analytics-end" type="date" value={range.end} min={range.start} max={limits.today} onChange={(event) => setEnd(event.target.value)} className="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground" />
              </div>}
              <div className="flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="Time window">
                {ANALYTICS_WINDOWS.map((window) => <button
                  key={window}
                  role="radio"
                  aria-checked={'days' in range && range.days === window}
                  onClick={() => setRange({ days: window })}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${'days' in range && range.days === window ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}
                >{WINDOW_LABELS[window]}</button>)}
                <button
                  role="radio"
                  aria-checked={custom}
                  aria-label="Custom range"
                  onClick={chooseCustom}
                  disabled={!limits}
                  title={limits ? `Any days from ${format(parseISO(limits.first), 'MMM d, yyyy')} to today` : undefined}
                  className={`rounded-md px-3 py-1 text-xs font-medium disabled:opacity-50 ${custom ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}
                >Custom</button>
              </div>
              <button onClick={() => setReloads((value) => value + 1)} disabled={loading} aria-label="Reload" title="Reload" className="rounded-lg border border-border bg-card p-2 text-muted-foreground hover:text-foreground disabled:opacity-50">
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>}
          </div>

          {allowed === null ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Checking access…</div>
            : !allowed ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">This page is only for admins.</p>
              : error ? <p className="rounded-xl border border-red-500/30 bg-red-500/5 p-6 text-sm text-red-600">{error}</p>
                : !data || !totals ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading analytics…</div>
                  : <>
                    {totals.estimated_days > 0 && <p className="mb-4 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
                      <span className="font-medium text-foreground">{count(totals.estimated_days)} of these days are estimates</span>
                      {data.tracking_since ? `, from before tracking started on ${format(parseISO(data.tracking_since), 'MMM d, yyyy')}` : ': tracking has not recorded anything yet'}.
                      {' '}They are rebuilt from AI requests, notes written, card choices and sharing, so they show who came back and on which days, but time in the app is low (reading leaves no trace) and nothing is known about cards opened, suggestions read or visits left right away.
                    </p>}
                    {data.example && <p className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-700">Example numbers: local mode records nothing, so this shows made-up data to preview the page.</p>}

                    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                      <Tile label="People" value={count(totals.people)} note="Opened the app in this window" />
                      <Tile label="Actually used it" value={count(totals.active_people)} note={`${percent(totals.active_people, totals.people)} of them · typed, clicked or scrolled`} />
                      <Tile label="Found value" value={count(totals.value_people)} note={`${percent(totals.value_people, totals.people)} of people · wrote, read suggestions, used a card or shared notes`} />
                      <Tile label="Active time" value={minutes(totals.active_minutes)} note={totals.active_people ? `${minutes(totals.active_minutes / totals.active_people)} per active person` : undefined} />
                    </div>
                    <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
                      <Tile label="Visits" value={count(totals.sessions)} note="A visit ends after 30 min of no activity" />
                      <Tile label="Left right away" value={percent(totals.bounced_sessions, totals.sessions)} note={`${count(totals.bounced_sessions)} visits with nothing done`} />
                      <Tile label="Valuable visits" value={percent(totals.valuable_sessions, totals.sessions)} note={`${count(totals.valuable_sessions)} visits where they got something from it`} />
                      <Tile label="Cards accepted" value={percent(totals.cards_accepted, totals.cards_opened)} note={`${count(totals.cards_accepted)} of ${count(totals.cards_opened)} cards opened`} />
                    </div>

                    <Section title="What people did">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {([
                          ['Notes written', totals.notes_created], ['Notes edited', totals.notes_edited], ['Notes opened', totals.notes_opened], ['Searches', totals.searches],
                          ['Suggestions read', totals.suggestions_viewed], ['Cards opened', totals.cards_opened], ['Cards accepted', totals.cards_accepted], ['Cards dismissed', totals.cards_dismissed],
                          ['Cards undone', totals.cards_undone], ['Related notes opened', totals.related_opened],
                        ] as const).map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 rounded-lg border border-border px-3 py-2">
                          <span className="text-sm text-foreground">{label}</span>
                          <span className="text-sm font-medium tabular-nums text-foreground">{count(value)}</span>
                        </div>)}
                      </div>
                    </Section>

                    {everyoneError && <p className="mb-6 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{everyoneError}</p>}
                    {everyone && everyone.people.length > 0 && <GrowthSection people={everyone.people} today={everyone.today} />}

                    <Section title="Per person" note={sortBy === 'trial' ? 'Everyone with an account, free trial ending soonest first' : 'People who used the app in these days, most active first'}>
                      {everyone && !everyone.billing_launched && <p className="mb-2 text-[11px] text-muted-foreground">Free trials start once billing launches. Everyone who joined before that gets the full trial from the launch day.</p>}
                      {rows.length === 0 && sortBy === 'active' && !everyone ? <p className="text-sm text-muted-foreground">No one used the app in this window.</p> : <div className="overflow-x-auto">
                        <table className="w-full min-w-[960px] text-left text-sm">
                          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            <tr>
                              <th className="py-2 pr-3 font-medium">Person</th>
                              {everyone && <th className="py-2 pr-3 font-medium" aria-sort={sortBy === 'trial' ? 'ascending' : undefined}><SortButton on={sortBy === 'trial'} onClick={() => setSortBy('trial')}>Free trial</SortButton></th>}
                              <th className="py-2 pr-3 text-right font-medium">Days active</th>
                              <th className="py-2 pr-3 text-right font-medium" aria-sort={sortBy === 'active' ? 'descending' : undefined}><SortButton on={sortBy === 'active'} onClick={() => setSortBy('active')}>Active time</SortButton></th>
                              <th className="py-2 pr-3 text-right font-medium">Visits</th>
                              <th className="py-2 pr-3 text-right font-medium">Notes written · edited · searches</th>
                              <th className="py-2 pr-3 text-right font-medium">Cards opened / accepted / dismissed</th>
                              <th className="py-2 pr-3 text-right font-medium">Related opened</th>
                              <th className="py-2 pr-3 font-medium">Last seen</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.length === 0 && <tr className="border-t border-border"><td colSpan={9} className="py-3 text-muted-foreground">No one used the app in this window.</td></tr>}
                            {rows.map(({ id, account, use: person }) => <tr key={id} className="border-t border-border align-top">
                              <td className="py-2 pr-3">
                                <span className="font-medium text-foreground">{account?.name ?? account?.email ?? person?.email ?? id.slice(0, 8)}</span>
                                {account?.name && account.email && <span className="block text-[11px] text-muted-foreground">{account.email}</span>}
                                <span className="block text-[11px] text-muted-foreground">{account ? `Joined ${format(parseISO(account.signed_up), 'MMM d, yyyy')}` : person && `First seen ${format(parseISO(person.first_seen), 'MMM d, yyyy')}`}</span>
                              </td>
                              {everyone && <td className="whitespace-nowrap py-2 pr-3"><TrialCell person={account} /></td>}
                              {person ? <>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(person.days_active)} <span className="text-[11px] text-muted-foreground">of {data.days}</span><span className="block whitespace-nowrap text-[11px] text-muted-foreground">{count(person.days_found_value)} found value</span>{person.estimated_days > 0 && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">{count(person.estimated_days)} estimated</span>}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{minutes(person.active_minutes)}{person.sample_minutes > 0 && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">{minutes(person.sample_minutes)} in samples</span>}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(person.sessions)}<span className="block whitespace-nowrap text-[11px] text-muted-foreground">{count(person.valuable_sessions)} valuable · {count(person.bounced_sessions)} left at once</span></td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(person.notes_created)} · {count(person.notes_edited)} · {count(person.searches)}<span className="block whitespace-nowrap text-[11px] text-muted-foreground">{count(person.suggestions_viewed)} times read suggestions</span></td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(person.cards_opened)} / {count(person.cards_accepted)} / {count(person.cards_dismissed)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(person.related_opened)}{(person.share_links_created > 0 || person.shared_notes_opened > 0) && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">{count(person.share_links_created)} links shared · {count(person.shared_notes_opened)} shared notes used</span>}</td>
                              <td className="py-2 pr-3 text-[12px] text-muted-foreground">{formatDistanceToNow(parseISO(person.last_seen), { addSuffix: true })}</td>
                              </> : <>
                                <td colSpan={6} className="py-2 pr-3 text-muted-foreground">Didn’t use the app in these days</td>
                                <td className="py-2 pr-3 text-[12px] text-muted-foreground">{account?.last_seen ? formatDistanceToNow(parseISO(account.last_seen), { addSuffix: true }) : 'Never'}</td>
                              </>}
                            </tr>)}
                          </tbody>
                        </table>
                      </div>}
                    </Section>

                    {(vaultPicks || vaultPicksError) && <Section title="Famous people’s vaults" note="Number of people, since the start">
                      {vaultPicksError || !vaultPicks ? <p className="text-sm text-muted-foreground">{vaultPicksError}</p> : <table className="w-full text-left text-sm">
                        <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                          <tr><th className="py-2 pr-3 font-medium">Vault</th><th className="py-2 pr-3 text-right font-medium">Picked on landing page</th><th className="py-2 pr-3 text-right font-medium">Have it now</th></tr>
                        </thead>
                        <tbody>
                          {vaultPicks.map((vault) => <tr key={vault.id} className="border-t border-border">
                            <td className="py-2 pr-3">{vault.name}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{count(vault.landing)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{count(vault.have)}</td>
                          </tr>)}
                        </tbody>
                      </table>}
                    </Section>}

                    <Section title="Sharing" note="Is sharing used, and do shared notes help?">
                      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <Tile label="Links made" value={count(data.sharing.links_created)} note={`by ${count(data.sharing.people_sharing)} ${data.sharing.people_sharing === 1 ? 'person' : 'people'} · ${count(data.sharing.links_copied)} copies`} />
                        <Tile label="Link opens" value={count(data.sharing.link_views)} note={`by others · ${count(data.sharing.signed_in_viewers)} signed in`} />
                        <Tile label="Shared notes added" value={count(data.sharing.shared_notes_added)} note="Times someone added a link's notes to their account" />
                        <Tile label="Using shared notes" value={count(data.sharing.people_using_shared)} note="People who opened, added or used shared notes" />
                      </div>
                      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {([
                          ['Shared vaults opened', data.sharing.vaults_opened], ['Shared notes opened', data.sharing.shared_notes_opened],
                          ['Shared notes in search results', data.sharing.shared_in_results], ['Used from search', data.sharing.shared_used_in_search],
                        ] as const).map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 rounded-lg border border-border px-3 py-2">
                          <span className="text-sm text-foreground">{label}</span>
                          <span className="text-sm font-medium tabular-nums text-foreground">{count(value)}</span>
                        </div>)}
                      </div>
                      {data.sharing.links.length === 0 ? <p className="text-sm text-muted-foreground">No one has made a share link yet.</p> : <div className="overflow-x-auto">
                        <p className="mb-1 text-[11px] text-muted-foreground">Newest links, whenever they were made. Opens are counted from today on.</p>
                        <table className="w-full min-w-[640px] text-left text-sm">
                          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            <tr><th className="py-2 pr-3 font-medium">Shared by</th><th className="py-2 pr-3 font-medium">Made</th><th className="py-2 pr-3 text-right font-medium">Notes</th><th className="py-2 pr-3 text-right font-medium">Opens</th><th className="py-2 pr-3 text-right font-medium">Signed-in viewers</th><th className="py-2 pr-3 font-medium">Last opened</th></tr>
                          </thead>
                          <tbody>
                            {data.sharing.links.map((link) => <tr key={`${link.email}-${link.created_at}`} className="border-t border-border">
                              <td className="py-2 pr-3">{nameByEmail.get(link.email) ?? link.email ?? '—'}{link.revoked && <span className="ml-1.5 rounded bg-muted px-1 text-[10px] text-muted-foreground">turned off</span>}</td>
                              <td className="py-2 pr-3 text-[12px] text-muted-foreground">{format(parseISO(link.created_at), 'MMM d, yyyy')}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(link.notes)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(link.views)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(link.signed_in_viewers)}</td>
                              <td className="py-2 pr-3 text-[12px] text-muted-foreground">{link.last_viewed_at ? formatDistanceToNow(parseISO(link.last_viewed_at), { addSuffix: true }) : '—'}</td>
                            </tr>)}
                          </tbody>
                        </table>
                      </div>}
                    </Section>

                    <Section title="Day by day" note="Days are UTC">
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[560px] text-left text-sm">
                          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            <tr><th className="py-2 pr-3 font-medium">Day</th><th className="py-2 pr-3 text-right font-medium">Opened the app</th><th className="py-2 pr-3 text-right font-medium">Actually used it</th><th className="py-2 pr-3 text-right font-medium">Found value</th><th className="py-2 pr-3 text-right font-medium">Avg active time</th></tr>
                          </thead>
                          <tbody>
                            {days_shown.map((day) => <tr key={day.day} className={`border-t border-border ${day.people === 0 ? 'text-muted-foreground' : ''}`}>
                              <td className="py-2 pr-3">{format(parseISO(day.day), 'EEE, MMM d')}{day.estimated && <span className="ml-1.5 rounded bg-muted px-1 text-[10px] text-muted-foreground" title="Rebuilt from AI requests, notes and choices, from before tracking started">estimated</span>}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(day.people)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(day.active_people)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{count(day.value_people)}</td>
                              <td className="py-2 pr-3 text-right tabular-nums">{minutes(day.avg_active_minutes)}</td>
                            </tr>)}
                          </tbody>
                        </table>
                      </div>
                    </Section>

                    <Section title="Do people come back?" note="People who started each week, and how many were active in the weeks after">
                      {retention.rows.length === 0 ? <p className="text-sm text-muted-foreground">Not enough data yet.</p> : <div className="overflow-x-auto">
                        <table className="w-full min-w-[560px] text-left text-sm">
                          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            <tr>
                              <th className="py-2 pr-3 font-medium">Started the week of</th>
                              {Array.from({ length: retention.weeks + 1 }, (_, week) => <th key={week} className="py-2 pr-3 text-right font-medium">{week === 0 ? 'Started' : `Week ${week}`}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {retention.rows.map(([cohort, cells]) => {
                              const size = cells.get(0) ?? 0;
                              return <tr key={cohort} className="border-t border-border">
                                <td className="py-2 pr-3">{format(parseISO(cohort), 'MMM d')}</td>
                                {Array.from({ length: retention.weeks + 1 }, (_, week) => {
                                  const users = cells.get(week);
                                  return <td key={week} className="py-2 pr-3 text-right tabular-nums">
                                    {users === undefined ? <span className="text-muted-foreground">—</span>
                                      : week === 0 ? count(users)
                                        : <>{percent(users, size)}<span className="block text-[11px] text-muted-foreground">{count(users)} people</span></>}
                                  </td>;
                                })}
                              </tr>;
                            })}
                          </tbody>
                        </table>
                      </div>}
                    </Section>

                    <p className="text-[11px] text-muted-foreground">Active time counts only while the tab is visible and the person typed, clicked or scrolled in the last minute. Sample-vault use is included and shown under each person. Found value means they wrote or edited a note, read what a search brought back, accepted a card, opened a related note, or used shared notes.</p>
                  </>}
        </div>
      </SidebarMain>
    </div>
  );
}
