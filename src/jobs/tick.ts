import { q } from '../db.js';
import { now, parts, zonedToUtc, istTime } from '../clock.js';
import { run } from './index.js';

// ONE external trigger (every 5 minutes) drives the whole schedule. Each job has a due time (IST) and a catch-up window, or an interval.
// A missed or late tick is caught up on the next one; every job is idempotent, so a duplicate trigger cannot double-trade or double-send.
export const DAILY: { job: string; at: string; windowMin: number }[] = [
  { job: 'ingest', at: '18:30', windowMin: 60 }, { job: 'classify', at: '18:45', windowMin: 60 }, { job: 'risk_gate', at: '19:05', windowMin: 45 },
  { job: 'report_preopen', at: '19:15', windowMin: 40 }, { job: 'place_entries', at: '20:05', windowMin: 120 }, { job: 'reconcile', at: '02:40', windowMin: 180 },
];
export const INTERVAL: { job: string; everyMin: number; fromHm?: string; toHm?: string }[] = [
  { job: 'poll_inbox', everyMin: 15 }, { job: 'manage_exits', everyMin: 15, fromHm: '19:00', toHm: '03:45' }, { job: 'macro_calendar', everyMin: 60 }, { job: 'link_check', everyMin: 60 },
];
const mins = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const inWindow = (cur: number, from: string, to: string) => (mins(from) <= mins(to) ? cur >= mins(from) && cur <= mins(to) : cur >= mins(from) || cur <= mins(to));

/** Pure: which jobs should run now, given the last successful start time of each. */
export function dueJobs(at: Date, lastRun: Record<string, Date | undefined>): string[] {
  const p = parts(at, 'Asia/Kolkata'); const cur = p.h * 60 + p.mi; const out: string[] = [];
  for (const d of DAILY) {
    // The due instant is the most recent occurrence of d.at in IST at or before now.
    let due = zonedToUtc(p.date, d.at, 'Asia/Kolkata'); if (due > at) due = new Date(due.getTime() - 86400_000);
    const late = (at.getTime() - due.getTime()) / 60000;
    const last = lastRun[d.job]; if (late <= d.windowMin && !(last && last >= due)) out.push(d.job);
  }
  for (const i of INTERVAL) {
    if (i.fromHm && !inWindow(cur, i.fromHm, i.toHm!)) continue;
    const last = lastRun[i.job]; if (!last || (at.getTime() - last.getTime()) / 60000 >= i.everyMin - 1) out.push(i.job);
  }
  return out;
}

export async function tick() {
  const rows = await q<{ job: string; t: Date }>("SELECT job, max(started_at) t FROM job_runs WHERE state IN ('ok','degraded','skipped') AND started_at > now() - interval '3 days' GROUP BY job");
  const last: Record<string, Date> = Object.fromEntries(rows.map((r) => [r.job, new Date(r.t)]));
  const due = dueJobs(now(), last); const results: Record<string, string> = {};
  for (const job of due) { try { const r = await run(job, 'cron'); results[job] = r.state ?? 'ok'; } catch (e: any) { results[job] = 'failed: ' + String(e.message).slice(0, 100); } }
  return { istNow: istTime(now()), due, results };
}
