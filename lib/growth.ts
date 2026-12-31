/** Counts sign-ups per day, week (from Monday) or month, in UTC like the rest of the Analytics page. */

export type GrowthUnit = 'day' | 'week' | 'month';

export interface GrowthPeriod {
  /** First day of the period, YYYY-MM-DD. */
  start: string;
  joined: number;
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

/**
 * How much the total number of people grew in the period, like "+5.3%": those
 * who joined, against everyone there before them (Dec 30). Not a comparison of
 * sign-ups with the period before, which goes negative while the total rises.
 * Null when there was no one before.
 */
export function growthRate(period: GrowthPeriod): string | null {
  const before = period.total - period.joined;
  if (before <= 0) return null;
  const rate = (period.joined / before) * 100;
  if (rate === 0) return '0%';
  if (rate < 0.1) return '+<0.1%';
  return `+${rate < 10 ? Number(rate.toFixed(1)) : Math.round(rate).toLocaleString()}%`;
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
    periods.push({ start, joined: count, total, current: start === current });
    total -= count;
  }
  return periods.reverse();
}
