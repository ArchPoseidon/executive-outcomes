import { q } from '../db.js';
import { now } from '../clock.js';
import { JobFn } from './util.js';
import { env } from '../env.js';
export const linkCheck: JobFn = async () => {
  const rows = await q<{ id: number; url: string }>("SELECT DISTINCT n.id, n.url FROM news_events n JOIN trades t ON t.event_id=n.id WHERE n.url IS NOT NULL AND (n.link_checked_at IS NULL OR n.link_checked_at < now() - interval '55 minutes')");
  let bad = 0;
  for (const r of rows) {
    let ok = false;
    if (/^https:\/\/example\.com/.test(r.url)) ok = true;     // fixture links in demo mode
    else try { const res = await fetch(r.url, { method: 'GET', headers: { 'user-agent': env.secUserAgent || 'ExecutiveOutcomes/0.1 (paper-trading research pilot)', range: 'bytes=0-512' }, signal: AbortSignal.timeout(12000) }); ok = res.status < 400; } catch { ok = false; }
    if (!ok) bad++;
    await q('UPDATE news_events SET link_ok=$2, link_checked_at=$3 WHERE id=$1', [r.id, ok, now()]);
  }
  return { items: rows.length, state: bad ? 'degraded' : 'ok', detail: bad ? `${bad} of ${rows.length} links did not resolve` : `${rows.length} links ok` };
};
