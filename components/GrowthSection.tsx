'use client';

import { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import type { AdminPerson } from '@/lib/admin-analytics';
import { growthChange, GrowthPeriod, growthPeriods, GrowthUnit } from '@/lib/growth';

const UNITS: { id: GrowthUnit; label: string; current: string; last: string; before: string; shown: string }[] = [
  { id: 'day', label: 'Daily', current: 'Today', last: 'Yesterday', before: 'the day before', shown: 'days' },
  { id: 'week', label: 'Weekly', current: 'This week', last: 'Last week', before: 'the week before', shown: 'weeks' },
  { id: 'month', label: 'Monthly', current: 'This month', last: 'Last month', before: 'the month before', shown: 'months' },
];

function periodName(period: GrowthPeriod, unit: GrowthUnit): string {
  const start = parseISO(period.start);
  return unit === 'month' ? format(start, 'MMMM yyyy') : unit === 'week' ? `Week of ${format(start, 'MMM d')}` : format(start, 'EEE, MMM d');
}

/** Such as "+50% from 4 the week before". */
function changeText(period: GrowthPeriod | undefined, before: string): string {
  if (!period || period.joinedBefore === null) return 'Nothing earlier to compare with';
  const change = growthChange(period);
  return change ? `${change} from ${period.joinedBefore} ${before}` : `${period.joinedBefore} ${before}`;
}

/** A round number at or above the highest bar, even so its half is whole too. */
function axisTop(highest: number): number {
  if (highest <= 2) return 2;
  const size = 10 ** Math.floor(Math.log10(highest));
  return [1, 2, 4, 6, 8, 10].map((step) => step * size).find((top) => top >= highest && top % 2 === 0) ?? highest * 2;
}

/** How many people joined, by day, week or month. Not tied to the days chosen at the top of the page. */
export default function GrowthSection({ people, today }: { people: AdminPerson[]; today: string }) {
  const [unit, setUnit] = useState<GrowthUnit>('week');
  const words = UNITS.find((item) => item.id === unit)!;
  const periods = useMemo(() => growthPeriods(people.map((person) => person.signed_up), unit, today), [people, unit, today]);
  const current = periods[periods.length - 1];
  const last = periods[periods.length - 2];
  const top = axisTop(Math.max(0, ...periods.map((period) => period.joined)));
  const labelEvery = Math.ceil(periods.length / 6);

  return (
    <section className="mb-6 rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label="Growth">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Growth</h2>
        <div className="flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="Show growth by">
          {UNITS.map((item) => <button key={item.id} type="button" role="radio" aria-checked={unit === item.id} onClick={() => setUnit(item.id)} className={`rounded-md px-3 py-1 text-xs font-medium ${unit === item.id ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}>{item.label}</button>)}
        </div>
      </div>

      <dl className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[
          { label: `${words.current} so far`, value: current.joined, note: current.joined === 1 ? 'new person' : 'new people' },
          { label: words.last, value: last?.joined ?? 0, note: changeText(last, words.before) },
          { label: 'Everyone', value: people.length, note: 'have an account' },
        ].map((item) => <div key={item.label}>
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="mt-0.5 text-2xl font-semibold text-foreground">{item.value.toLocaleString()}</dd>
          <dd className="text-[11px] text-muted-foreground">{item.note}</dd>
        </div>)}
      </dl>

      <p className="mb-3 text-[11px] text-muted-foreground">New people, {periods.length === 1 ? words.current.toLowerCase() : `last ${periods.length} ${words.shown}`}. The lighter bar is still counting.</p>
      <div className="flex gap-2">
        <div className="relative h-40 w-6 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground" aria-hidden="true">
          {[top, top / 2, 0].map((tick) => <span key={tick} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${(tick / top) * 100}%` }}>{tick}</span>)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-40">
            {[1, 0.5, 0].map((line) => <div key={line} aria-hidden="true" className="absolute inset-x-0 border-t border-border" style={{ bottom: `${line * 100}%` }} />)}
            <ul className="absolute inset-0 flex">
              {periods.map((period, index) => {
                const side = index < periods.length / 3 ? 'left-0' : index >= (periods.length * 2) / 3 ? 'right-0' : 'left-1/2 -translate-x-1/2';
                return <li key={period.start} tabIndex={0} aria-label={`${periodName(period, unit)}: ${period.joined} joined, ${changeText(period, words.before)}, ${period.total} in total`} className="group relative flex h-full min-w-0 flex-1 items-end justify-center px-px outline-none hover:bg-muted/60 focus-visible:bg-muted">
                  <span className={`w-full max-w-[24px] rounded-t bg-[#487BE9] ${period.current ? 'opacity-50' : ''}`} style={{ height: `${(period.joined / top) * 100}%` }} />
                  <span className={`pointer-events-none absolute top-0 z-10 hidden whitespace-nowrap rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow-md group-hover:block group-focus-visible:block ${side}`}>
                    <span className="block text-sm font-semibold text-foreground">{period.joined} joined</span>
                    <span className="block text-foreground">{changeText(period, words.before)}</span>
                    <span className="block">{periodName(period, unit)}{period.current ? ', so far' : ''}</span>
                    <span className="block">{period.total.toLocaleString()} people in total</span>
                  </span>
                </li>;
              })}
            </ul>
          </div>
          <div className="mt-2 flex text-[11px] text-muted-foreground" aria-hidden="true">
            {periods.map((period, index) => <span key={period.start} className="flex min-w-0 flex-1 justify-center">
              {(periods.length - 1 - index) % labelEvery === 0 && <span className="whitespace-nowrap">{format(parseISO(period.start), unit === 'month' ? 'MMM' : 'MMM d')}</span>}
            </span>)}
          </div>
        </div>
      </div>

      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Show the numbers</summary>
        <table className="mt-2 w-full max-w-md text-left text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-muted-foreground"><tr><th className="py-2 pr-3 font-medium">Period</th><th className="py-2 pr-3 text-right font-medium">Joined</th><th className="py-2 pr-3 text-right font-medium">Change</th><th className="py-2 pr-3 text-right font-medium">Total</th></tr></thead>
          <tbody>{[...periods].reverse().map((period) => <tr key={period.start} className="border-t border-border">
            <td className="py-2 pr-3">{periodName(period, unit)}</td><td className="py-2 pr-3 text-right tabular-nums">{period.joined}</td><td className="py-2 pr-3 text-right tabular-nums">{growthChange(period) ?? '—'}</td><td className="py-2 pr-3 text-right tabular-nums">{period.total}</td>
          </tr>)}</tbody>
        </table>
      </details>
      <p className="mt-3 text-[11px] text-muted-foreground">Counted on the day people signed up, in UTC. Deleted accounts are not included.</p>
    </section>
  );
}
