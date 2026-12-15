import { q, one } from '../db.js';
import { getBroker, OrderState } from '../adapters/broker.js';
import { now, etDate, tradingDaysBetween } from '../clock.js';
import { env } from '../env.js';
import { FIXED } from '../core/policy.js';
import { maxAllowedNotional } from '../core/risk.js';
import { exitDecision } from '../core/exits.js';
import { SOURCE_DEFS, trustOf, updateBeta } from '../core/trust.js';
import { JobFn, currentPolicy, mustCloseBy, snapshot } from './util.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFill(id: string, tries = 12): Promise<OrderState> {
  const b = getBroker(); let st = await b.getOrder(id);
  for (let i = 0; i < tries && !['filled', 'canceled', 'rejected', 'expired'].includes(st.status); i++) { await sleep(2500); st = await b.getOrder(id); }
  return st;
}

/** 20:05 IST: turn queued decisions into orders, re-checking price, cash and the exhausted-move gate against live quotes. */
export const placeEntries: JobFn = async (tradeDate) => {
  const broker = getBroker();
  if (!(await broker.isTradingDay(tradeDate))) return { state: 'skipped', detail: 'not a trading day' };
  if (!(await broker.marketOpen())) return { state: 'degraded', detail: 'market is closed; entries not placed' };
  const queue = await q<any>("SELECT * FROM trades WHERE trade_date=$1 AND status='queued' ORDER BY id", [tradeDate]);
  if (!queue.length) return { items: 0, detail: 'quiet session: nothing queued' };
  const policy = await currentPolicy(); const snaps = await broker.snapshots(queue.map((t) => t.ticker));
  let placed = 0, cancelled = 0;
  for (const t of queue) {
    const s = snaps.get(t.ticker); const acct = await broker.account();
    const cancel = async (why: string) => { cancelled++; await q("UPDATE trades SET status='cancelled', exit_reason=$2 WHERE id=$1", [t.id, why]); await q('INSERT INTO risk_exceptions(trade_date,ticker,gate,observed,lim,outcome) VALUES($1,$2,$3,$4,$5,$6)', [tradeDate, t.ticker, 'Re-check at the open', why, '—', 'Order cancelled']); };
    if (!s) { await cancel('no quote at the open'); continue; }
    const move = (s.price / s.prevClose - 1) * 100;
    if (move >= FIXED.expectedMoveExhaustedPct) { await cancel(`move already +${move.toFixed(1)}% at the open`); continue; }
    if (s.price < FIXED.priceFloor) { await cancel('price under the floor'); continue; }
    const notional = Math.min(Number(t.planned_notional), maxAllowedNotional(policy, acct.equity, acct.cash));
    const qty = Math.floor(notional / s.price);
    if (qty < 1) { await cancel('size rounds to zero shares under current limits'); continue; }
    const clientOrderId = `eo-${t.id}-buy`;
    await q("UPDATE trades SET status='submitted', decision_price=$2, qty=$3 WHERE id=$1", [t.id, s.price, qty]);
    try {
      const o = await broker.placeOrder({ symbol: t.ticker, side: 'buy', qty, clientOrderId });
      await q("INSERT INTO orders(trade_id,event_id,side,ticker,qty,client_order_id,broker_order_id,status) VALUES($1,$2,'buy',$3,$4,$5,$6,$7) ON CONFLICT(client_order_id) DO NOTHING", [t.id, t.event_id, t.ticker, qty, clientOrderId, o.id, o.status]);
      await finalizeEntry(t.id, o.id); placed++;
    } catch (e: any) { await q("UPDATE trades SET status='cancelled', exit_reason=$2 WHERE id=$1", [t.id, `broker rejected: ${String(e.message).slice(0, 120)}`]); cancelled++; }
  }
  return { items: placed, detail: `${placed} placed, ${cancelled} cancelled at re-check` };
};

/** Poll an entry order to a fill and open the trade (weights, slippage, exit plan). Safe to call repeatedly. */
export async function finalizeEntry(tradeId: number, brokerOrderId: string) {
  const st = await waitFill(brokerOrderId);
  const t = await one<any>('SELECT * FROM trades WHERE id=$1', [tradeId]); if (!t || t.status === 'open' || t.status === 'closed') return;
  await q('UPDATE orders SET status=$2, filled_qty=$3, filled_avg_price=$4, filled_at=$5 WHERE broker_order_id=$1', [brokerOrderId, st.status, st.filledQty, st.avgPrice, st.filledAt]);
  if (st.status === 'filled' && st.avgPrice) {
    const acct = await getBroker().account(); const policy = await currentPolicy();
    const px = st.avgPrice; const weight = ((px * st.filledQty) / acct.equity) * 100;
    await q(`UPDATE trades SET status='open', qty=$2, entry_price=$3, entry_order_id=$4, opened_at=$5, weight_at_entry=$6, slippage_bps=$7, peak_price=$3, last_price=$3, last_price_at=$5,
      target_pct=$8, stop_pct=$9, must_close_by=$10 WHERE id=$1`,
      [tradeId, st.filledQty, px, brokerOrderId, st.filledAt ?? now(), weight, ((px / Number(t.decision_price) - 1) * 1e4), policy.targetPct, policy.stopPct, await mustCloseBy(t.trade_date, policy.maxHoldDays)]);
  } else if (['canceled', 'rejected', 'expired'].includes(st.status)) await q("UPDATE trades SET status='cancelled', exit_reason=$2 WHERE id=$1", [tradeId, `order ${st.status}`]);
}

async function closeTrade(t: any, o: OrderState, reason: string, session: string) {
  const px = o.avgPrice ?? Number(t.last_price); const qty = Number(t.qty);
  const pnl = (px - Number(t.entry_price)) * qty; const pct = (px / Number(t.entry_price) - 1) * 100;
  await q("UPDATE trades SET status='closed', exit_price=$2, exit_reason=$3, closed_at=$4, pnl=$5, pnl_pct=$6, hold_days=$7, exit_order_id=$8 WHERE id=$1",
    [t.id, px, reason, o.filledAt ?? now(), pnl, pct, tradingDaysBetween(t.trade_date, session), o.id]);
  // Per-closed-trade Beta update of the source's reliability.
  const s = await one<any>('SELECT * FROM sources WHERE key=$1', [t.source_key]);
  if (s) { const b = updateBeta(s.alpha, s.beta, pnl > 0); const n = s.closed_n + 1; await q('UPDATE sources SET alpha=$2,beta=$3,closed_n=$4,trust=$5,updated_at=now() WHERE key=$1', [s.key, b.alpha, b.beta, n, trustOf(b.alpha, b.beta, n)]); }
}

/** Every 15 minutes while the market is open: stops, targets, trailing and forced time exits. */
export const manageExits: JobFn = async (tradeDate) => {
  const broker = getBroker(); if (!(await broker.marketOpen())) return { state: 'skipped', detail: 'market closed' };
  // Finish any entry that was still pending last time.
  for (const t of await q<any>("SELECT t.id, o.broker_order_id FROM trades t JOIN orders o ON o.trade_id=t.id AND o.side='buy' WHERE t.status='submitted'")) await finalizeEntry(t.id, t.broker_order_id);
  const open = await q<any>("SELECT * FROM trades WHERE status='open' ORDER BY id");
  if (!open.length) { await snapshot('intraday', tradeDate); return { items: 0, detail: 'no open positions' }; }
  const snaps = await broker.snapshots(open.map((t) => t.ticker)); let exits = 0;
  for (const t of open) {
    const s = snaps.get(t.ticker); if (!s) continue;
    const d = exitDecision({ entryPrice: Number(t.entry_price), peakPrice: t.peak_price ? Number(t.peak_price) : null, targetPct: Number(t.target_pct), stopPct: Number(t.stop_pct), mustCloseBy: new Date(t.must_close_by) }, s.price, now());
    await q('UPDATE trades SET peak_price=$2, last_price=$3, last_price_at=$4 WHERE id=$1', [t.id, d.newPeak, s.price, now()]);
    if (!d.exit) continue;
    try {
      const clientOrderId = `eo-${t.id}-sell`;
      const o = await broker.placeOrder({ symbol: t.ticker, side: 'sell', qty: Number(t.qty), clientOrderId });
      await q("INSERT INTO orders(trade_id,event_id,side,ticker,qty,client_order_id,broker_order_id,status) VALUES($1,$2,'sell',$3,$4,$5,$6,$7) ON CONFLICT(client_order_id) DO NOTHING", [t.id, t.event_id, t.ticker, t.qty, clientOrderId, o.id, o.status]);
      const st = await waitFill(o.id); await q('UPDATE orders SET status=$2, filled_qty=$3, filled_avg_price=$4, filled_at=$5 WHERE broker_order_id=$1', [o.id, st.status, st.filledQty, st.avgPrice, st.filledAt]);
      if (st.status === 'filled') { await closeTrade(t, st, d.reason!, etDate()); exits++; }
    } catch (e: any) { /* the order stays open and the next run retries; the failure is visible in job detail */ return { items: exits, state: 'degraded', detail: `exit for ${t.ticker} failed: ${String(e.message).slice(0, 160)}` }; }
  }
  await snapshot('intraday', tradeDate);
  return { items: exits, detail: `${open.length} open checked, ${exits} exited` };
};

/** After the close: match the broker's positions and fills to the journal and write the closing snapshot. */
export const reconcile: JobFn = async (tradeDate) => {
  const broker = getBroker(); if (!(await broker.isTradingDay(tradeDate))) return { state: 'skipped', detail: 'not a trading day' };
  let fixed = 0;
  for (const o of await q<any>("SELECT * FROM orders WHERE reconciled=false AND broker_order_id IS NOT NULL")) {
    const st = await broker.getOrder(o.broker_order_id);
    await q('UPDATE orders SET status=$2, filled_qty=$3, filled_avg_price=$4, filled_at=$5, reconciled=$6 WHERE id=$1', [o.id, st.status, st.filledQty, st.avgPrice, st.filledAt, ['filled', 'canceled', 'rejected', 'expired'].includes(st.status)]);
    fixed++;
  }
  for (const t of await q<any>("SELECT t.id, o.broker_order_id FROM trades t JOIN orders o ON o.trade_id=t.id AND o.side='buy' WHERE t.status='submitted'")) await finalizeEntry(t.id, t.broker_order_id);
  const bp = new Map((await broker.positions()).map((p) => [p.symbol, p.qty]));
  const mine = await q<any>("SELECT ticker, sum(qty)::int qty FROM trades WHERE status='open' GROUP BY ticker");
  const diffs: string[] = [];
  for (const m of mine) if ((bp.get(m.ticker) ?? 0) !== m.qty) diffs.push(`${m.ticker}: journal ${m.qty} vs broker ${bp.get(m.ticker) ?? 0}`);
  for (const [s, qty] of bp) if (!mine.find((m: any) => m.ticker === s) && qty !== 0) diffs.push(`${s}: broker holds ${qty}, journal has none`);
  await snapshot('close', tradeDate);
  return { items: fixed, state: diffs.length ? 'degraded' : 'ok', detail: diffs.length ? `MISMATCH ${diffs.join('; ')}` : `${fixed} orders reconciled, positions match` };
};
void env; void SOURCE_DEFS;
