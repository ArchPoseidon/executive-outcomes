import { q, one, db } from '../db.js';
import { now, etDate, addDays, zonedToUtc } from '../clock.js';
import { Policy, reconstruct } from '../core/policy.js';
import { SOURCE_DEFS, initBeta, trustOf } from '../core/trust.js';
import { getBroker } from '../adapters/broker.js';
import type { Usage } from '../adapters/llm.js';

export interface JobResult { items?: number; state?: 'ok' | 'degraded' | 'skipped'; detail?: string }
export type JobFn = (tradeDate: string) => Promise<JobResult | void>;

/** Run a job with an audit row. A thrown error is recorded as failed and re-thrown to the caller (the scheduler logs it, never crashes). */
export async function runJob(job: string, fn: JobFn, trigger: 'schedule' | 'manual' | 'cron' = 'schedule', tradeDate = etDate()): Promise<JobResult> {
  const t0 = Date.now();
  const run = await one<{ id: number }>('INSERT INTO job_runs(job,trigger,started_at) VALUES($1,$2,$3) RETURNING id', [job, trigger, now()]);
  try {
    const r = (await fn(tradeDate)) ?? {};
    await q('UPDATE job_runs SET finished_at=$2, duration_ms=$3, items=$4, state=$5, detail=$6 WHERE id=$1', [run!.id, now(), Date.now() - t0, r.items ?? null, r.state ?? 'ok', r.detail ?? null]);
    return r;
  } catch (e: any) {
    await q('UPDATE job_runs SET finished_at=$2, duration_ms=$3, state=$4, detail=$5 WHERE id=$1', [run!.id, now(), Date.now() - t0, 'failed', String(e?.message ?? e).slice(0, 500)]);
    throw e;
  }
}

export async function ensureSources() {
  for (const s of SOURCE_DEFS) {
    const b = initBeta(s.prior);
    await q('INSERT INTO sources(key,label,prior_mean,alpha,beta,closed_n,trust) VALUES($1,$2,$3,$4,$5,0,$6) ON CONFLICT(key) DO NOTHING', [s.key, s.label, s.prior, b.alpha, b.beta, trustOf(b.alpha, b.beta, 0)]);
  }
}
export async function trustMap(): Promise<Record<string, number>> {
  const rows = await q<{ key: string; trust: number }>('SELECT key, trust FROM sources'); return Object.fromEntries(rows.map((r) => [r.key, r.trust]));
}
export async function currentPolicy(): Promise<Policy> {
  const log = await q<{ applied: any }>("SELECT applied FROM amendments WHERE status IN ('applied','partly_applied') ORDER BY id");
  return reconstruct(log.map((r) => ({ applied: r.applied })));
}
export async function recordCost(callSite: string, u: Usage, tradeDate: string | null, calls = 1) {
  await q('INSERT INTO costs(at,trade_date,call_site,model,tokens_in,tokens_out,usd,calls) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [now(), tradeDate, callSite, u.model, u.tokensIn, u.tokensOut, u.usd, calls]);
}
export async function funnelSet(tradeDate: string, patch: Record<string, number | object>) {
  await q('INSERT INTO funnel(trade_date) VALUES($1) ON CONFLICT DO NOTHING', [tradeDate]);
  const keys = Object.keys(patch);
  await q(`UPDATE funnel SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_at=now() WHERE trade_date=$1`, [tradeDate, ...keys.map((k) => (typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : patch[k]))]);
}
export async function prevTradingDay(date: string): Promise<string> {
  const b = getBroker(); let d = addDays(date, -1);
  for (let i = 0; i < 10; i++) { if (await b.isTradingDay(d)) return d; d = addDays(d, -1); }
  return addDays(date, -1);
}
/** Close of the previous regular session (16:00 ET): news published after this has not yet been priced. */
export async function newsCutoff(tradeDate: string): Promise<Date> { return zonedToUtc(await prevTradingDay(tradeDate), '16:00', 'America/New_York'); }
export const mustCloseBy = async (tradeDate: string, hold: number) => zonedToUtc(await getBroker().tradingDayAfter(tradeDate, hold), '15:45', 'America/New_York');
export async function snapshot(kind: 'open' | 'intraday' | 'close', sessionDate: string) {
  const b = getBroker(); const a = await b.account(); const spy = await b.spy().catch(() => null);
  const pos = await q('SELECT ticker, qty, entry_price, last_price FROM trades WHERE status=\'open\'');
  await q('INSERT INTO snapshots(at,session_date,kind,equity,cash,spy,positions) VALUES($1,$2,$3,$4,$5,$6,$7)', [now(), sessionDate, kind, a.equity, a.cash, spy, JSON.stringify(pos)]);
  return a;
}
/** Equity at the previous close (or the starting capital before any snapshot exists). */
export async function prevCloseEquity(startingCapital: number): Promise<number> {
  const r = await one<{ equity: number }>("SELECT equity FROM snapshots WHERE kind='close' ORDER BY at DESC LIMIT 1"); return r?.equity ?? startingCapital;
}
export { db };

import { getMailer, Outgoing } from '../adapters/mail.js';
/** Send and remember the Message-ID, so our own mail arriving back in the monitored inbox is never read as an instruction. */
export async function sendLogged(m: Outgoing) { const id = await getMailer().send(m); await q('INSERT INTO sent_mail(message_id,subject) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, m.subject.slice(0, 200)]); return id; }
