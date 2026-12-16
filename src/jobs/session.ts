import { run } from './index.js';
import { etDate } from '../clock.js';

/** The whole trading session in order, independent of any scheduler. Every job is idempotent, so running this twice, or alongside the
 *  scheduler, cannot double-trade or double-send. It stops starting new jobs once the time budget is used (serverless limits); call it again to continue. */
export const SESSION_ORDER = ['macro_calendar', 'ingest', 'classify', 'risk_gate', 'report_preopen', 'place_entries', 'manage_exits', 'reconcile'] as const;
export async function runSession(trigger: 'schedule' | 'cron' = 'cron', budgetMs = 240_000, tradeDate = etDate()) {
  const t0 = Date.now(); const out: Record<string, string> = {};
  for (const job of SESSION_ORDER) {
    if (Date.now() - t0 > budgetMs) { out[job] = 'not started: time budget used, call again'; continue; }
    try { const r = await run(job, trigger, tradeDate); out[job] = `${r.state ?? 'ok'}${r.detail ? ' — ' + String(r.detail).slice(0, 100) : ''}`; } catch (e: any) { out[job] = 'failed: ' + String(e.message).slice(0, 100); }
  }
  return out;
}
