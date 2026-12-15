import { JobFn, runJob, snapshot } from './util.js';
import { ingest as ingestJob } from './ingest.js';
import { classify } from './classify.js';
import { riskGate } from './riskGate.js';
import { placeEntries, manageExits, reconcile } from './trading.js';
import { reportPreopen } from './report.js';
import { pollInbox } from './inbox.js';
import { macroCalendar } from './macro.js';
import { linkCheck } from './linkCheck.js';
import { getBroker } from '../adapters/broker.js';
import { q } from '../db.js';
import { etDate } from '../clock.js';

// The first run of each session also records the opening snapshot (baseline for the S&P comparison and the daily-loss breaker).
const ingest: JobFn = async (d) => {
  if (await getBroker().isTradingDay(d)) {
    const has = await q("SELECT 1 FROM snapshots WHERE session_date=$1 AND kind='open'", [d]);
    if (!has.length) await snapshot('open', d).catch(() => {});
  }
  return ingestJob(d);
};
export const JOBS: Record<string, JobFn> = { poll_inbox: pollInbox, ingest, classify, risk_gate: riskGate, report_preopen: reportPreopen, place_entries: placeEntries, manage_exits: manageExits, reconcile, macro_calendar: macroCalendar, link_check: linkCheck };
export async function run(job: string, trigger: 'schedule' | 'manual' | 'cron' = 'schedule', tradeDate = etDate()) {
  const fn = JOBS[job];
  if (!fn) throw new Error(`unknown job ${job}`);
  return runJob(job, fn, trigger, tradeDate);
}
