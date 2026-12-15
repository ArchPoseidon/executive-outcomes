import { q, one } from '../db.js';
import { getBroker } from '../adapters/broker.js';
import { env } from '../env.js';
import { evaluateGates, failures, maxAllowedNotional, sizeWeightPct } from '../core/risk.js';
import { requiredConfidence } from '../core/trust.js';
import { JobFn, currentPolicy, funnelSet, prevCloseEquity, trustMap, mustCloseBy } from './util.js';
import { MATERIAL } from './classify.js';
import { isMacroStrict } from './macro.js';

/** Decide which classified events become orders. Every outcome (traded or not) is written down with its reason. */
export const riskGate: JobFn = async (tradeDate) => {
  const policy = await currentPolicy(); const trust = await trustMap(); const broker = getBroker();
  const strict = await isMacroStrict(tradeDate); const threshold = policy.confidenceThreshold + (strict ? 0.05 : 0);
  const rows = await q<any>(`SELECT c.*, n.source_key, n.title, n.url FROM classifications c JOIN news_events n ON n.id=c.event_id
    WHERE n.trade_date=$1 AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.class_id=c.id) ORDER BY c.id`, [tradeDate]);
  const log = (r: any, outcome: string, reason: string, extra: any = {}) => q('INSERT INTO decisions(trade_date,event_id,class_id,ticker,outcome,reason,confidence,gates,size_pct,notional) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
    [tradeDate, r.event_id, r.id, r.ticker, outcome, reason, r.confidence, extra.gates ? JSON.stringify(extra.gates) : null, extra.sizePct ?? null, extra.notional ?? null]).then((x) => x[0].id as number);

  const contenders: any[] = [];
  for (const r of rows) {
    const t = trust[r.source_key] ?? 0.5; const need = requiredConfidence(threshold, t);
    if (!r.ticker) await log(r, 'no_ticker', 'The text did not clearly name a single tradable company, so there was nothing to act on.');
    else if (r.direction === 'down') await log(r, 'short_not_possible', `Direction was negative and the mandate is long-only, so there was no way to express it.`);
    else if (r.direction === 'neutral' || r.materiality < MATERIAL) await log(r, 'not_material', `Routine or low-impact (materiality ${Number(r.materiality).toFixed(2)} against ${MATERIAL.toFixed(2)}), so no position was warranted.`);
    else if (r.already_priced) await log(r, 'already_priced', 'The text itself says the news was widely anticipated, so entering would pay for news the market has priced.');
    else if (r.confidence < need) await log(r, 'below_threshold', `Confidence ${Number(r.confidence).toFixed(2)} against ${need.toFixed(2)} required for this source (trust ${t.toFixed(2)}${strict ? ', macro-day tightening on' : ''}). Below the line, so nothing was done.`);
    else contenders.push({ ...r, trust: t, score: r.confidence * r.materiality * t });
  }
  contenders.sort((a, b) => b.score - a.score);
  // De-duplicate: at most one order per name per session.
  const seenTicker = new Set<string>();

  const acct = await broker.account(); const equity = acct.equity; let cash = acct.cash;
  const prevEq = await prevCloseEquity(env.startingCapital); const dailyPnlPct = ((equity - prevEq) / prevEq) * 100;
  const snaps = await broker.snapshots([...new Set<string>(contenders.map((c) => c.ticker))]);
  const vols = await broker.avgVolume20([...new Set<string>(contenders.map((c) => c.ticker))]);
  const held = new Set((await q<{ ticker: string }>("SELECT ticker FROM trades WHERE status IN ('open','queued','submitted')")).map((r) => r.ticker));
  const already = await one<{ n: number }>("SELECT count(*)::int n FROM trades WHERE trade_date=$1 AND status IN ('queued','submitted','open','closed')", [tradeDate]);
  let queued = already?.n ?? 0, passed = 0;

  for (const c of contenders) {
    if (seenTicker.has(c.ticker)) { await log(c, 'duplicate', 'Another event for the same name was already considered this session.'); continue; }
    seenTicker.add(c.ticker);
    const s = snaps.get(c.ticker);
    if (!s) { await log(c, 'blocked', 'No usable quote was available for this name.'); continue; }
    const weight = sizeWeightPct(policy, c.confidence, c.trust);
    let notional = (weight / 100) * equity; const cap = maxAllowedNotional(policy, equity, cash);
    let resized = false; if (notional > cap) { notional = cap; resized = true; }
    const move = (s.price / s.prevClose - 1) * 100;
    const gates = evaluateGates({ ticker: c.ticker, sector: c.sector, direction: c.direction, price: s.price, notional, equity, cash, avgVolume20: vols.get(c.ticker) ?? null, premarketMovePct: move, entriesToday: queued, dailyPnlPct, alreadyHeld: held.has(c.ticker), policy });
    const fails = failures(gates);
    for (const f of fails) await q('INSERT INTO risk_exceptions(trade_date,ticker,gate,observed,lim,outcome) VALUES($1,$2,$3,$4,$5,$6)', [tradeDate, c.ticker, f.gate, f.observed, f.limit, 'Order blocked']);
    if (resized) await q('INSERT INTO risk_exceptions(trade_date,ticker,gate,observed,lim,outcome) VALUES($1,$2,$3,$4,$5,$6)', [tradeDate, c.ticker, 'Position size / cash floor', `${weight.toFixed(1)}% requested`, `${((cap / equity) * 100).toFixed(1)}% allowed`, `Resized to ${((notional / equity) * 100).toFixed(1)}%`]);
    const onlyEntries = fails.length > 0 && fails.every((f) => f.gate === 'Entries today');
    if (!fails.length || onlyEntries) passed++;
    if (onlyEntries) { await log(c, 'over_entry_cap', `Passed every gate but the session entry cap (${policy.maxEntriesPerDay}) was already used by higher-ranked ideas.`, { gates }); continue; }
    if (fails.length) { await log(c, 'blocked', fails.map((f) => `${f.gate}: ${f.observed} vs ${f.limit}`).join('; '), { gates }); continue; }
    const decisionId = await log(c, 'queued', c.thesis, { gates, sizePct: (notional / equity) * 100, notional });
    await q(`INSERT INTO trades(event_id,decision_id,ticker,source_key,thesis,trade_date,status,planned_notional,planned_weight,decision_price,gates,confidence,target_pct,stop_pct,must_close_by,trust_at_entry)
      VALUES($1,$2,$3,$4,$5,$6,'queued',$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [c.event_id, decisionId, c.ticker, c.source_key, c.thesis, tradeDate, notional, (notional / equity) * 100, s.price, JSON.stringify(gates), c.confidence, policy.targetPct, policy.stopPct, await mustCloseBy(tradeDate, policy.maxHoldDays), c.trust]);
    cash -= notional; queued++;
  }
  await funnelSet(tradeDate, { passed_risk: passed, queued: (await one<{ n: number }>("SELECT count(*)::int n FROM trades WHERE trade_date=$1", [tradeDate]))!.n });
  return { items: contenders.length, detail: `${contenders.length} contenders, ${passed} passed gates, ${queued} queued${strict ? ' (macro-strict day)' : ''}` };
};
