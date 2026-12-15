import cron from 'node-cron';
import { run } from './jobs/index.js';

const TZ = 'Asia/Kolkata';
// Times are IST (US pre-open = 18:30-20:00 IST in winter). Market-hours jobs also ask the broker whether the market is open.
export const SCHEDULE_CRON: [string, string][] = [
  ['poll_inbox', '*/15 * * * *'], ['macro_calendar', '5 * * * *'], ['link_check', '20 * * * *'],
  ['ingest', '30 18 * * 1-5'], ['classify', '45 18 * * 1-5'], ['risk_gate', '5 19 * * 1-5'], ['report_preopen', '15 19 * * 1-5'], ['place_entries', '5 20 * * 1-5'],
  ['manage_exits', '*/15 19-23,0-3 * * *'], ['reconcile', '40 2 * * *'],
];
export function startScheduler() {
  for (const [job, expr] of SCHEDULE_CRON) {
    cron.schedule(expr, () => { run(job).catch((e) => console.error(`[job ${job}] failed:`, e?.message ?? e)); }, { timezone: TZ });
  }
  console.log(`[scheduler] ${SCHEDULE_CRON.length} jobs scheduled in ${TZ}`);
}
