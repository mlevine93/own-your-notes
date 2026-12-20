// When a repeating database template makes its next row. Pure date math with the time zone the
// person picked, so "every Monday at 9:00" stays 9:00 there across daylight-saving changes.
// No Node imports: the server and the browser (to show "next: ...") use the same code.

export type Repeat = {
  every: 'day' | 'week' | 'month';
  /** week: days it runs, 0 = Sunday ... 6 = Saturday. */
  days?: number[];
  /** month: day of the month (1-31). A shorter month uses its last day. */
  monthDay?: number;
  /** "HH:MM", 24-hour, in tz. */
  time: string;
  /** IANA time zone, e.g. "America/New_York". */
  tz: string;
  /** A Date column set to the day each row is made. */
  dateCol?: string | null;
};

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** A cleaned-up Repeat, or an error message. */
export function checkRepeat(v: unknown): Repeat | string {
  if (!v || typeof v !== 'object') return 'Pick how often it repeats';
  const r = v as Record<string, unknown>;
  if (r.every !== 'day' && r.every !== 'week' && r.every !== 'month') return 'Repeat every day, week or month';
  if (typeof r.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return 'Pick a time like 09:00';
  if (typeof r.tz !== 'string' || !validTz(r.tz)) return 'Unknown time zone';
  const out: Repeat = { every: r.every, time: r.time, tz: r.tz };
  if (r.every === 'week') {
    const days = Array.isArray(r.days) ? [...new Set(r.days.filter((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) as number[])].sort() : [];
    if (!days.length) return 'Pick at least one day of the week';
    out.days = days;
  }
  if (r.every === 'month') {
    const d = Number(r.monthDay);
    if (!Number.isInteger(d) || d < 1 || d > 31) return 'Pick a day of the month from 1 to 31';
    out.monthDay = d;
  }
  if (typeof r.dateCol === 'string' && r.dateCol) out.dateCol = r.dateCol;
  return out;
}

type Parts = { y: number; m: number; d: number; hh: number; mm: number; wd: number };

const fmts = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, tz: string): Parts {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', weekday: 'short' });
    fmts.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute, wd: WEEKDAYS.indexOf(p.weekday) };
}

/** The instant (ms) when the clock in tz shows y-m-d hh:mm. In a skipped DST hour it lands just after. */
export function zonedTime(y: number, m: number, d: number, hh: number, mm: number, tz: string): number {
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = parts(t, tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    if (shown === want) return t;
    t += want - shown;
  }
  return t;
}

/** "YYYY-MM-DD" of an instant in tz. */
export function dayIn(ms: number, tz: string): string {
  const p = parts(ms, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The first time after `after` (ms) that the repeat runs. */
export function nextRun(r: Repeat, after: number): number {
  const [hh, mm] = r.time.split(':').map(Number);
  const start = parts(after, r.tz);
  // Walk calendar days in the person's time zone, from the day `after` falls on.
  let day = Date.UTC(start.y, start.m - 1, start.d);
  for (let i = 0; i < 400; i++, day += 86400_000) {
    const dt = new Date(day);
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate(), wd = dt.getUTCDay();
    const ok =
      r.every === 'day' ||
      (r.every === 'week' && (r.days ?? []).includes(wd)) ||
      (r.every === 'month' && d === Math.min(r.monthDay ?? 1, daysInMonth(y, m)));
    if (!ok) continue;
    const t = zonedTime(y, m, d, hh, mm, r.tz);
    if (t > after) return t;
  }
  throw new Error('No next run found');
}

/** "Every Mon, Wed at 09:00", for menus. */
export function repeatText(r: Repeat): string {
  const at = ` at ${r.time}`;
  if (r.every === 'day') return `Every day${at}`;
  if (r.every === 'week') {
    const d = r.days ?? [];
    if (d.join() === '1,2,3,4,5') return `Every weekday${at}`;
    return `Every ${d.map((x) => WEEKDAYS[x]).join(', ')}${at}`;
  }
  return `Monthly on day ${r.monthDay}${at}`;
}
