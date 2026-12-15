import { q, one } from '../db.js';
import { getMailer } from '../adapters/mail.js';
import { getLLM } from '../adapters/llm.js';
import { env, reportRecipients } from '../env.js';
import { now } from '../clock.js';
import { JobFn, currentPolicy, recordCost } from './util.js';
import { core } from '../views.js';
import { getBroker } from '../adapters/broker.js';

const num = (x: any) => Number(x ?? 0);
const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

/** 19:15 IST, before the US open, every trading day — including quiet days. Sent once per session (idempotent). */
export const reportPreopen: JobFn = async (tradeDate) => {
  if (!(await getBroker().isTradingDay(tradeDate))) return { state: 'skipped', detail: 'not a US trading day' };
  if (await one('SELECT 1 FROM reports WHERE trade_date=$1 AND sent_at IS NOT NULL', [tradeDate])) return { state: 'skipped', detail: 'already sent for this session' };
  const c = await core();
  const policy = await currentPolicy();
  const funnel = await one<any>('SELECT * FROM funnel WHERE trade_date=$1', [tradeDate]);
  const queued = await q<any>("SELECT t.*, n.title, n.url, n.source_name FROM trades t JOIN news_events n ON n.id=t.event_id WHERE t.trade_date=$1 AND t.status='queued' ORDER BY t.id", [tradeDate]);
  const skipped = await q<any>("SELECT d.ticker, d.outcome, d.reason, d.confidence FROM decisions d WHERE d.trade_date=$1 AND d.outcome<>'queued' AND d.ticker IS NOT NULL ORDER BY d.confidence DESC NULLS LAST LIMIT 8", [tradeDate]);
  const yest = await q<any>("SELECT ticker, pnl, pnl_pct, exit_reason FROM trades WHERE status='closed' AND closed_at > now() - interval '30 hours' ORDER BY closed_at");
  const facts = [
    `Session ${tradeDate}. Portfolio ${usd(c.equity)} (${c.retPct >= 0 ? '+' : ''}${c.retPct.toFixed(2)}% since start; ${c.vsSpy >= 0 ? '+' : ''}${c.vsSpy.toFixed(2)}pp vs S&P 500 proxy). Cash ${c.cashPct.toFixed(1)}%.`,
    `Items read ${funnel?.ingested ?? 0}, unique stories ${funnel?.unique_stories ?? 0}, tradable names ${funnel?.tradable ?? 0}, classified ${funnel?.classified ?? 0}, material ${funnel?.material ?? 0}, passed risk ${funnel?.passed_risk ?? 0}, orders queued ${queued.length}.`,
    queued.length
      ? `Queued for the open: ${queued.map((t) => `${t.ticker} ${usd(num(t.planned_notional))} (${num(t.planned_weight).toFixed(1)}% of portfolio) because: ${t.thesis}`).join(' | ')}`
      : 'No orders are queued: no candidate cleared classification, confidence and the nine risk gates. This is a deliberate quiet session, not an outage.',
    skipped.length ? `Looked at but not traded: ${skipped.map((s) => `${s.ticker} (${s.reason})`).join(' | ')}` : 'Nothing else was close to qualifying.',
    yest.length ? `Closed since the last report: ${yest.map((t) => `${t.ticker} ${usd(num(t.pnl))} (${t.exit_reason})`).join(', ')}.` : 'No positions closed since the last report.',
    `Open positions: ${c.open.length}. Closed trades to date: ${c.closed.length} of the ${env.minClosedTrades} target; ${c.sessionsLeft} sessions remain. Entry cap per session: ${policy.maxEntriesPerDay}.`,
  ].join('\n');
  const llm = getLLM();
  const { text, usage } = await llm.narrative(facts);
  await recordCost('daily narrative', usage, tradeDate);
  const subject = `Executive Outcomes — pre-open report ${tradeDate}: ${queued.length ? `${queued.length} order${queued.length > 1 ? 's' : ''} queued` : 'quiet session, no orders'}`;
  const body = [text, '', '— THE NUMBERS —', facts, '', `Dashboard: ${env.appUrl}`, 'Paper-trading pilot on a simulated account holding no real money. Not investment advice.'].join('\n');
  const to = reportRecipients();
  if (!to.length) return { state: 'degraded', detail: 'no REPORT_TO / PILOT_EMAIL set' };
  await getMailer().send({ to, subject, text: body });
  await q('INSERT INTO reports(trade_date,subject,body_text,sent_at,recipients) VALUES($1,$2,$3,$4,$5) ON CONFLICT(trade_date) DO UPDATE SET sent_at=$4, subject=$2, body_text=$3', [tradeDate, subject, body, now(), to.join(',')]);
  return { items: queued.length, detail: `sent to ${to.length} recipient${to.length > 1 ? 's' : ''}` };
};
