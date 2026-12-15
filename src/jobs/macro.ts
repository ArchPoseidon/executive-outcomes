import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { kvGet, kvSet } from '../db.js';
import { now } from '../clock.js';
import { useReal } from '../env.js';
import { JobFn } from './util.js';

interface MacroState { ok: boolean; checkedAt: string; strictDates: string[]; source: string; error?: string }
const fallback = () => (JSON.parse(readFileSync(fileURLToPath(new URL('../../config/macro.json', import.meta.url)), 'utf8')).strictDates as string[]);
/** Strict (thresholds +0.05) on CPI / FOMC / jobs-report days, and whenever the calendar is stale or failing: the safe fallback is the stricter setting. */
export async function isMacroStrict(date: string): Promise<boolean> {
  const s = await kvGet<MacroState | null>('macro', null);
  if (!s) return false;
  const stale = now().getTime() - new Date(s.checkedAt).getTime() > 6 * 3600_000;
  return !s.ok || stale ? true : s.strictDates.includes(date);
}
export const macroCalendar: JobFn = async () => {
  if (!useReal.news()) { await kvSet('macro', { ok: true, checkedAt: now().toISOString(), strictDates: [], source: 'demo' }); return { detail: 'demo mode: no macro events' }; }
  try {
    const rows: any[] = await (await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', { signal: AbortSignal.timeout(15000) })).json();
    const hot = rows.filter((r) => r.country === 'USD' && r.impact === 'High' && /CPI|FOMC|Federal Funds|Non-Farm|PPI|Core PCE/i.test(r.title));
    const dates = [...new Set([...hot.map((r) => String(r.date).slice(0, 10)), ...fallback()])];
    await kvSet('macro', { ok: true, checkedAt: now().toISOString(), strictDates: dates, source: 'faireconomy' } satisfies MacroState);
    return { items: hot.length, detail: `${hot.length} high-impact USD events this week` };
  } catch (e: any) {
    const prev = await kvGet<MacroState | null>('macro', null);
    await kvSet('macro', { ok: false, checkedAt: now().toISOString(), strictDates: prev?.strictDates ?? fallback(), source: 'fallback', error: String(e.message).slice(0, 120) } satisfies MacroState);
    return { state: 'degraded', detail: `calendar unreachable (${String(e.message).slice(0, 80)}); stricter thresholds in force` };
  }
};
