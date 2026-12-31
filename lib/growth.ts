/** Counts sign-ups per day, week (from Monday) or month, in UTC like the rest of the Analytics page. */

export type GrowthUnit = 'day' | 'week' | 'month';

export interface GrowthPeriod {
  /** First day of the period, YYYY-MM-DD. */
  start: string;
  joined: number;
  /** How many joined in the period before. Null for the first period anyone signed up in. */
  joinedBefore: number | null;
  /** Everyone with an account by the end of the period. */
  total: number;
  /** The period today falls in, so its count can still rise. */
  current: boolean;
}

const PERIODS_SHOWN: Record<GrowthUnit, number> = { day: 30, week: 12, month: 12 };

function periodStart(day: string, unit: GrowthUnit): string {
  if (unit === 'day') return day;
  if (unit === 'month') return `${day.slice(0, 7)}-01`;
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function previousPeriod(start: string, unit: GrowthUnit): string {
  const date = new Date(`${start}T00:00:00Z`);
  if (unit === 'month') date.setUTCMonth(date.getUTCMonth() - 1);
  else date.setUTCDate(date.getUTCDate() - (unit === 'week' ? 7 : 1));
  return date.toISOString().slice(0, 10);
}

/** The change from the period before, like "+50%". Null when there is nothing to divide by. */
export function growthChange(period: GrowthPeriod): string | null {
  if (!period.joinedBefore) return null;
  const change = Math.round(((period.joined - period.joinedBefore) / period.joinedBefore) * 100);
  return `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change)}%`;
}

/** Oldest first, ending with the current period. Starts no earlier than the first sign-up. */
export function growthPeriods(signUps: string[], unit: GrowthUnit, today: string): GrowthPeriod[] {
  const joined = new Map<string, number>();
  let first = today;
  for (const signedUp of signUps) {
    const day = new Date(signedUp).toISOString().slice(0, 10);
    if (day < first) first = day;
    const start = periodStart(day, unit);
    joined.set(start, (joined.get(start) ?? 0) + 1);
  }
  const current = periodStart(today, unit);
  const earliest = periodStart(first, unit);
  const periods: GrowthPeriod[] = [];
  let total = signUps.length;
  for (let start = current; start >= earliest && periods.length < PERIODS_SHOWN[unit]; start = previousPeriod(start, unit)) {
    const count = joined.get(start) ?? 0;
    const joinedBefore = start > earliest ? joined.get(previousPeriod(start, unit)) ?? 0 : null;
    periods.push({ start, joined: count, joinedBefore, total, current: start === current });
    total -= count;
  }
  return periods.reverse();
}
