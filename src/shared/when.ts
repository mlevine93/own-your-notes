// Dates in a page (Notion's "@today", "@Dec 24") and reminders ("@remind tomorrow 9am").
// Shared by the browser editor and the server, so live editing, history and Markdown agree.
// `date` is the day as written ("YYYY-MM-DD"), `time` an optional "HH:MM"; with `remind`, `at`
// is the instant (ms) the reminder goes off, worked out in the writer's own time zone, and `by`
// is who set it. `rid` tells one reminder from another on the same page.
export const dateMentionConfig = {
  type: 'datemention',
  propSchema: {
    date: { default: '' },
    time: { default: '' },
    remind: { default: false },
    at: { default: 0 },
    by: { default: '' },
    rid: { default: '' },
  },
  content: 'none',
} as const;

export type When = { date: string; time?: string };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (n: number) => String(n).padStart(2, '0');
export const ymdOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const month = (w: string) => MONTHS.findIndex((m) => w.startsWith(m));
const weekday = (w: string) => (w.length >= 2 ? DAYS.findIndex((d) => w.startsWith(d) || d.startsWith(w)) : -1);
const validDay = (y: number, m: number, d: number) => m >= 0 && m < 12 && d >= 1 && d <= new Date(y, m + 1, 0).getDate();

/** "9am", "9:30 pm", "14:00", "noon" at the end of the words: the time and what's left before it. */
function takeTime(s: string): { rest: string; time?: string } {
  let m = /(?:^|\s)(?:at\s+)?(noon|midnight)$/.exec(s);
  if (m) return { rest: s.slice(0, m.index).trim(), time: m[1] === 'noon' ? '12:00' : '00:00' };
  m = /(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)$/.exec(s);
  if (m) {
    let h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    if (h < 1 || h > 12 || min > 59) return { rest: s };
    if (m[3].startsWith('p') && h < 12) h += 12;
    if (m[3].startsWith('a') && h === 12) h = 0;
    return { rest: s.slice(0, m.index).trim(), time: `${pad(h)}:${pad(min)}` };
  }
  m = /(?:^|\s)(?:at\s+)?(\d{1,2}):(\d{2})$/.exec(s);
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return { rest: s.slice(0, m.index).trim(), time: `${pad(Number(m[1]))}:${m[2]}` };
  m = /(?:^|\s)at\s+(\d{1,2})$/.exec(s);
  if (m && Number(m[1]) < 24) return { rest: s.slice(0, m.index).trim(), time: `${pad(Number(m[1]))}:00` };
  return { rest: s };
}

/**
 * Reads a day (and maybe a time) from words like "tomorrow 9am", "next fri", "dec 24 at 3pm",
 * "12/24", "2027-01-05", "in 3 days", "in 2 hours". Days are in the local calendar of `now`.
 */
export function parseWhen(input: string, now = new Date()): When | null {
  let s = input.toLowerCase().replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // "in 2 hours", "in 30 minutes": a time from now.
  let m = /^in (\d{1,3}) ?(h|hr|hrs|hours?|m|min|mins|minutes?)$/.exec(s);
  if (m) {
    const ms = Number(m[1]) * (m[2].startsWith('h') ? 3600_000 : 60_000);
    const t = new Date(now.getTime() + ms);
    return { date: ymdOf(t), time: `${pad(t.getHours())}:${pad(t.getMinutes())}` };
  }
  const { rest, time } = takeTime(s);
  s = rest;
  const out = (d: Date | null): When | null => (d ? { date: ymdOf(d), ...(time ? { time } : {}) } : null);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!s) return time ? out(today) : null;
  if (s === 'today' || s === 'tonight' || s === 'now') return out(today);
  if (s === 'tomorrow' || s === 'tmrw' || s === 'tmr') return out(addDays(today, 1));
  if (s === 'yesterday') return out(addDays(today, -1));
  if (s === 'next week') return out(addDays(today, ((8 - today.getDay()) % 7) || 7));
  if (s === 'next month') return out(new Date(today.getFullYear(), today.getMonth() + 1, 1));
  m = /^in (\d{1,3}) ?(d|days?|w|wks?|weeks?)$/.exec(s);
  if (m) return out(addDays(today, Number(m[1]) * (m[2].startsWith('w') ? 7 : 1)));
  // "fri", "next friday", "this monday": the next one after today ("next" skips this week's).
  m = /^(next |this )?([a-z]+)$/.exec(s);
  if (m && weekday(m[2]) >= 0 && m[2].length >= 3) {
    // A bare weekday is the next one after today; "this" counts today too.
    let n = (weekday(m[2]) - today.getDay() + 7) % 7 || (m[1] === 'this ' ? 0 : 7);
    if (m[1] === 'next ' && n < 7 && weekday(m[2]) > today.getDay() && today.getDay() !== 0) n += 7;
    return out(addDays(today, n));
  }
  // 2027-01-05
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return validDay(+m[1], +m[2] - 1, +m[3]) ? out(new Date(+m[1], +m[2] - 1, +m[3])) : null;
  // 12/24, 12/24/2027 (month first, as in the US)
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
  if (m) return dayOf(+m[1] - 1, +m[2], m[3]);
  // dec 24, december 24 2027, 24 dec
  m = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(s);
  if (m && month(m[1]) >= 0 && m[1].length >= 3) return dayOf(month(m[1]), +m[2], m[3]);
  m = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?: (\d{4}))?$/.exec(s);
  if (m && month(m[2]) >= 0 && m[2].length >= 3) return dayOf(month(m[2]), +m[1], m[3]);
  return null;

  // A day with no year is the next one to come (Dec 24 typed in January means next December only if it's past).
  function dayOf(mo: number, d: number, y?: string): When | null {
    let year = y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : today.getFullYear();
    if (!validDay(year, mo, d)) return null;
    if (!y && new Date(year, mo, d) < today) {
      year += 1;
      if (!validDay(year, mo, d)) return null;
    }
    return out(new Date(year, mo, d));
  }
}

/** The instant a reminder for this day goes off in the browser's own time zone: its time, else 9:00. */
export function reminderAt(w: When): number {
  const [y, mo, d] = w.date.split('-').map(Number);
  const [h, mi] = (w.time || '09:00').split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi).getTime();
}

/** "Today", "Tomorrow", "Yesterday", else "Thu, Dec 24" (with the year if it isn't this year); then the time. */
export function whenText(w: When, now = new Date()): string {
  const [y, mo, d] = w.date.split('-').map(Number);
  const day = new Date(y, mo - 1, d);
  const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((day.getTime() - t0) / 86400_000);
  const name =
    diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
      : day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(y !== now.getFullYear() ? { year: 'numeric' } : {}) });
  if (!w.time) return name;
  const [h, mi] = w.time.split(':').map(Number);
  return `${name} ${new Date(2000, 0, 1, h, mi).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

/** Plain text for Markdown, search and email: "2026-12-24 09:00", with ⏰ for a reminder. */
export function whenPlain(p: { date: string; time?: string; remind?: boolean }): string {
  return `${p.remind ? '⏰ ' : ''}${p.date}${p.time ? ` ${p.time}` : ''}`;
}
