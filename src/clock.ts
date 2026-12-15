// Injectable clock + time-zone helpers. Everything schedule-related goes through here so demo/tests can fake time.
let override: Date | null = null;
export const now = (): Date => override ? new Date(override.getTime()) : new Date();
export const setNow = (d: Date | null) => { override = d; };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); fmtCache.set(tz, f); }
  return f;
}
export function parts(d: Date, tz: string) {
  const o: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(d)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, date: `${o.year}-${o.month}-${o.day}`, hm: `${o.hour}:${o.minute}` };
}
export const etDate = (d: Date = now()) => parts(d, 'America/New_York').date;
export const istTime = (d: Date) => parts(d, 'Asia/Kolkata').hm;
/** UTC instant for a wall-clock time (YYYY-MM-DD, HH:mm) in the given zone. */
export function zonedToUtc(date: string, hm: string, tz: string): Date {
  const [y, mo, da] = date.split('-').map(Number); const [h, mi] = hm.split(':').map(Number);
  let guess = Date.UTC(y, mo - 1, da, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
    guess += Date.UTC(y, mo - 1, da, h, mi) - asUtc;
  }
  return new Date(guess);
}
export const addDays = (date: string, n: number) => { const [y, m, d] = date.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
export const dow = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay();

// NYSE full-day closures (fallback when the broker calendar is unavailable). Verify yearly.
export const US_HOLIDAYS = new Set(['2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25','2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24']);
export const isTradingDayLocal = (date: string) => { const w = dow(date); return w !== 0 && w !== 6 && !US_HOLIDAYS.has(date); };
export function addTradingDays(date: string, n: number, isTD: (d: string) => boolean = isTradingDayLocal): string {
  let d = date, left = n;
  while (left > 0) { d = addDays(d, 1); if (isTD(d)) left--; }
  return d;
}
export function tradingDaysBetween(from: string, to: string, isTD: (d: string) => boolean = isTradingDayLocal): number {
  let n = 0; for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isTD(d)) n++; return n;
}
