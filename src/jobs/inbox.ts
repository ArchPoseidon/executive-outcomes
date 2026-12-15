import { q, one, kvGet, kvSet } from '../db.js';
import { getMailer, Inbound } from '../adapters/mail.js';
import { getLLM } from '../adapters/llm.js';
import { env } from '../env.js';
import { now } from '../clock.js';
import { applyInstructions, Applied, Refused, Policy } from '../core/policy.js';
import { JobFn, currentPolicy, mustCloseBy, recordCost, sendLogged } from './util.js';
import { etDate } from '../clock.js';

const fmt = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v));
const LABEL: Record<string, string> = { maxPositionPct: 'Max per position (%)', maxHoldDays: 'Max holding period (trading days)', maxEntriesPerDay: 'Entries per session', cashFloorPct: 'Cash floor (%)', confidenceThreshold: 'Confidence threshold', blockedSectors: 'Blocked sectors', blockedTickers: 'Blocked tickers', targetPct: 'Profit target (%)', stopPct: 'Stop loss (%)', dailyLossBreakerPct: 'Daily loss breaker (%)' };

export function replyText(applied: Applied[], refused: Refused[], unsupported: string[], policy: Policy): string {
  const a = applied.filter((x) => x.note !== 'already in force');
  const L: string[] = [];
  L.push(a.length ? 'APPLIED' : 'Nothing was applied.');
  for (const x of a) L.push(`  • ${LABEL[x.field] ?? x.field}: ${fmt(x.from)} → ${fmt(x.to)}  (${x.note})`);
  for (const x of applied.filter((x) => x.note === 'already in force')) L.push(`  • ${LABEL[x.field] ?? x.field}: already ${fmt(x.to)}`);
  if (refused.length || unsupported.length) { L.push('', 'NOT APPLIED'); for (const r of refused) L.push(`  • ${LABEL[r.field] ?? r.field} = ${fmt(r.requested)}: ${r.reason}`); for (const u of unsupported) L.push(`  • ${u}`); }
  L.push('', 'RULES NOW IN FORCE', `  Max per position ${policy.maxPositionPct}% · max hold ${policy.maxHoldDays} trading days · ${policy.maxEntriesPerDay} entries/session · cash floor ${policy.cashFloorPct}% · confidence ≥ ${policy.confidenceThreshold} · target +${policy.targetPct}% / stop −${policy.stopPct}% · daily loss limit −${policy.dailyLossBreakerPct}% · blocked: ${[...policy.blockedSectors, ...policy.blockedTickers].join(', ') || 'none'}`);
  L.push('', `Changes take effect from the next run. The full amendment log is on the Policy tab: ${env.appUrl}`);
  return L.join('\n');
}

async function handle(m: Inbound) {
  if (await one('SELECT 1 FROM amendments WHERE message_id=$1', [m.messageId])) return;
  if (await one('SELECT 1 FROM sent_mail WHERE message_id=$1', [m.messageId])) return;   // our own report/reply coming back
  const mailer = getMailer();
  if (!env.pilotEmail || m.from !== env.pilotEmail) {
    // Not the registered pilot: recorded as an observation (subject only), never parsed, never answered, never executed.
    await q("INSERT INTO amendments(message_id,from_address,subject,authenticated,status) VALUES($1,$2,$3,$4,'ignored_sender') ON CONFLICT DO NOTHING", [m.messageId, m.from, m.subject.slice(0, 200), m.authenticated]); return;
  }
  if (env.requireSenderAuth && !m.authenticated) {
    await q("INSERT INTO amendments(message_id,from_address,subject,body,authenticated,status) VALUES($1,$2,$3,$4,false,'unauthenticated') ON CONFLICT DO NOTHING", [m.messageId, m.from, m.subject.slice(0, 200), m.text.slice(0, 4000)]);
    await sendLogged({ to: [env.pilotEmail], subject: `Re: ${m.subject}`, text: 'An email claiming to be from you could not be verified (no DKIM/SPF pass), so none of it was applied. If it was you, send it again from your normal mail client.', inReplyTo: m.messageId, references: [m.messageId] });
    return;
  }
  const llm = getLLM(); const { parse, usage } = await llm.parseAmendment(m.subject, m.text); await recordCost('amendment parsing', usage, null);
  const before = await currentPolicy(); const { policy, applied, refused } = applyInstructions(before, parse.instructions);
  const real = applied.filter((a) => a.note !== 'already in force');
  const status = real.length === 0 && (refused.length || parse.unsupported.length || !applied.length) ? 'refused' : refused.length || parse.unsupported.length ? 'partly_applied' : 'applied';
  await q('INSERT INTO amendments(message_id,from_address,subject,body,authenticated,parsed,applied,refused,status,actioned_at,received_at) VALUES($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10)',
    [m.messageId, m.from, m.subject.slice(0, 200), m.text.slice(0, 6000), JSON.stringify(parse), JSON.stringify(applied), JSON.stringify(refused.concat(parse.unsupported.map((u) => ({ field: '(unsupported)', requested: '', reason: u })))), status, now(), m.date ?? now()]);
  // A shorter holding period moves forward the forced-close date of positions already open.
  if (policy.maxHoldDays < before.maxHoldDays) for (const t of await q<any>("SELECT id, trade_date, must_close_by FROM trades WHERE status IN ('open','submitted')")) {
    const nd = await mustCloseBy(t.trade_date, policy.maxHoldDays); if (nd < new Date(t.must_close_by)) await q('UPDATE trades SET must_close_by=$2 WHERE id=$1', [t.id, nd]);
  }
  await sendLogged({ to: [env.pilotEmail], subject: `Re: ${m.subject}`, text: replyText(applied, refused, parse.unsupported, policy), inReplyTo: m.messageId, references: [m.messageId] });
  await q('UPDATE amendments SET reply_sent=true WHERE message_id=$1', [m.messageId]);
}

export const pollInbox: JobFn = async () => {
  if (!env.pilotEmail) return { state: 'degraded', detail: 'PILOT_EMAIL is not set; no instructions can be accepted' };
  const since = new Date(await kvGet<string>('inbox_since', new Date(now().getTime() - 2 * 86400_000).toISOString()));
  const started = now(); const n = await getMailer().poll(since, handle);
  await kvSet('inbox_since', new Date(started.getTime() - 5 * 60_000).toISOString());
  return { items: n, detail: `${n} new message${n === 1 ? '' : 's'}` };
};
void etDate;
