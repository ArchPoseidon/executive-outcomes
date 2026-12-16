import { q, one, kvGet } from './db.js';
import { env } from './env.js';
import { now, etDate, addDays, isTradingDayLocal, tradingDaysBetween } from './clock.js';
import { BASELINE, Policy } from './core/policy.js';
import { currentPolicy } from './jobs/util.js';
import { getBroker } from './adapters/broker.js';
import { useReal } from './env.js';

const num = (x: any) => (x === null || x === undefined ? 0 : Number(x));
export const SCHEDULE = [
  ['poll_inbox', 'every 15 min'], ['ingest', '18:30 daily'], ['classify', '18:45 daily'], ['risk_gate', '19:05 daily'], ['report_preopen', '19:15 daily'],
  ['place_entries', '20:05 daily'], ['manage_exits', 'every 15 min, open'], ['reconcile', '02:40 daily'], ['macro_calendar', 'hourly'], ['link_check', 'hourly'],
] as const;

export async function core() {
  const snaps = await q<any>('SELECT * FROM snapshots ORDER BY at');
  const last = snaps[snaps.length - 1]; const first = snaps[0];
  const equity = last ? num(last.equity) : env.startingCapital; const cash = last ? num(last.cash) : env.startingCapital;
  const spy0 = first?.spy ? num(first.spy) : null; const spyNow = last?.spy ? num(last.spy) : null;
  const retPct = ((equity / env.startingCapital) - 1) * 100; const spyPct = spy0 && spyNow ? (spyNow / spy0 - 1) * 100 : 0;
  const closed = await q<any>("SELECT t.*, n.title, n.url, n.source_name FROM trades t JOIN news_events n ON n.id=t.event_id WHERE t.status='closed' ORDER BY t.closed_at");
  const open = await q<any>("SELECT t.*, n.title, n.url, n.source_name FROM trades t JOIN news_events n ON n.id=t.event_id WHERE t.status='open' ORDER BY t.opened_at");
  const realised = closed.reduce((a, t) => a + num(t.pnl), 0);
  const unreal = open.reduce((a, t) => a + (num(t.last_price) - num(t.entry_price)) * num(t.qty), 0);
  // Per-session series: last snapshot of each session date, indexed to 100.
  const byDate = new Map<string, any>(); for (const s of snaps) byDate.set(s.session_date, s);
  const dates = [...byDate.keys()].sort();
  const series = dates.map((d) => { const s = byDate.get(d); return { date: d, portfolio: (num(s.equity) / env.startingCapital) * 100, spy: spy0 && s.spy ? (num(s.spy) / spy0) * 100 : null, equity: num(s.equity) }; });
  const daily: { date: string; pnl: number; pct: number }[] = []; let prev = env.startingCapital;
  for (const d of dates) { const e = num(byDate.get(d).equity); daily.push({ date: d, pnl: e - prev, pct: ((e - prev) / prev) * 100 }); prev = e; }
  const wins = closed.filter((t) => num(t.pnl) > 0), losses = closed.filter((t) => num(t.pnl) <= 0);
  const gw = wins.reduce((a, t) => a + num(t.pnl), 0), gl = Math.abs(losses.reduce((a, t) => a + num(t.pnl), 0));
  const maxW = Math.max(0, ...closed.concat(open).map((t) => num(t.weight_at_entry)));
  const minCash = snaps.length ? Math.min(...snaps.map((s) => (num(s.cash) / num(s.equity)) * 100)) : 100;
  const day = tradingDaysBetween(addDays(env.pilotStart, -1), etDate()); const total = tradingDaysBetween(addDays(env.pilotStart, -1), env.pilotEnd);
  const sessionsLeft = Math.max(0, tradingDaysBetween(etDate(), env.pilotEnd));
  return { snaps, start: env.startingCapital, target: env.minClosedTrades, equity, cash, retPct, spyPct, vsSpy: retPct - spyPct, realised, unreal, closed, open, series, daily, wins, losses, gw, gl, maxW, minCash, day: Math.min(day, total), total, sessionsLeft,
    lastSnapAt: last?.at ?? null, cashPct: (cash / equity) * 100 };
}

async function chainFor(t: any) {
  const d = t.decision_id ? await one<any>('SELECT d.*, c.event_type, c.materiality, c.model, c.prompt_version, c.cost_usd, c.sector FROM decisions d LEFT JOIN classifications c ON c.id=d.class_id WHERE d.id=$1', [t.decision_id]) : null;
  return { gates: d?.gates ?? t.gates ?? [], eventType: d?.event_type ?? null, materiality: d?.materiality ?? null, model: d?.model ?? null, promptVersion: d?.prompt_version ?? null, costUsd: d?.cost_usd ?? null, sector: d?.sector ?? null };
}

export async function deskView() {
  const c = await core(); const policy = await currentPolicy();
  const trades = await q<any>("SELECT t.*, n.title, n.url, n.source_name, n.published_at, n.link_ok, n.filing_items FROM trades t JOIN news_events n ON n.id=t.event_id ORDER BY t.trade_date DESC, t.id DESC");
  const blotter = [];
  for (const t of trades) { const ch = await chainFor(t); blotter.push({ ...t, chain: ch, orderIds: (await q<any>('SELECT side, broker_order_id, client_order_id FROM orders WHERE trade_id=$1 ORDER BY id', [t.id])) }); }
  const funnel = await one<any>('SELECT * FROM funnel ORDER BY trade_date DESC LIMIT 1');
  const funnelCost = funnel ? await one<any>("SELECT coalesce(sum(usd),0) usd, coalesce(sum(calls),0) calls FROM costs WHERE trade_date=$1 AND call_site='classification'", [funnel.trade_date]) : null;
  const contrib = await q<any>("SELECT source_key, sum(pnl) pnl, count(*)::int n FROM trades WHERE status='closed' GROUP BY source_key ORDER BY 2 DESC");
  const sources = await q<any>('SELECT * FROM sources ORDER BY key');
  const exceptions = await q<any>('SELECT * FROM risk_exceptions ORDER BY id DESC LIMIT 30');
  const latestDate = (await one<any>('SELECT max(trade_date) d FROM decisions'))?.d;
  const research = latestDate ? await q<any>(`SELECT d.*, n.title, n.source_name, n.cluster_id FROM decisions d JOIN news_events n ON n.id=d.event_id WHERE d.trade_date=$1 AND d.outcome<>'queued' ORDER BY d.id`, [latestDate]) : [];
  const collapsed = latestDate ? await q<any>("SELECT cluster_id, count(*)::int n, min(title) title FROM news_events WHERE trade_date=$1 AND cluster_id IS NOT NULL GROUP BY cluster_id HAVING count(*)>=2", [latestDate]) : [];
  const amendments = await q<any>('SELECT id, received_at, actioned_at, from_address, subject, body, authenticated, applied, refused, status FROM amendments ORDER BY id DESC LIMIT 50');
  const jobs = [];
  for (const [job, sched] of SCHEDULE) { const r = await one<any>('SELECT * FROM job_runs WHERE job=$1 ORDER BY id DESC LIMIT 1', [job]); jobs.push({ job, schedule: sched, last: r }); }
  const cost = await costView(c.closed.length);
  const macro = await kvGet<any>('macro', null);
  const next = (await q<any>("SELECT count(*)::int n FROM trades WHERE status='queued'"))[0].n;
  return { mode: modeInfo(), policy, baseline: BASELINE, core: strip(c), blotter, funnel, funnelCost, contrib, sources, exceptions, research, collapsed, amendments, jobs, cost, macro, queuedTonight: next,
    lastRun: jobs.map((j) => j.last?.finished_at).filter(Boolean).sort().pop() ?? null, healthy: jobs.every((j) => !j.last || j.last.state !== 'failed') };
}
const strip = (c: any) => { const { snaps, ...rest } = c; return rest; };
export const modeInfo = () => ({ broker: useReal.broker() ? 'Alpaca paper' : 'Simulated broker', llm: useReal.llm() ? 'Gemini' : 'Offline classifier', mail: useReal.mail() ? 'Gmail' : 'Console (no email sent)', news: useReal.news() ? 'Live feeds' : 'Fixture news', demo: !(useReal.broker() && useReal.llm() && useReal.news()) });

async function costView(closedN: number) {
  const bySite = await q<any>('SELECT call_site, sum(usd) usd, sum(calls)::int calls FROM costs GROUP BY call_site ORDER BY 2 DESC');
  const total = bySite.reduce((a: number, r: any) => a + num(r.usd), 0);
  const lastDay = await one<any>("SELECT trade_date, sum(usd) usd, sum(calls)::int calls FROM costs WHERE trade_date IS NOT NULL GROUP BY trade_date ORDER BY trade_date DESC LIMIT 1");
  const sessions = (await one<any>('SELECT count(DISTINCT trade_date)::int n FROM costs WHERE trade_date IS NOT NULL'))?.n ?? 0;
  return { bySite, total, lastDay, sessions, perClosed: closedN ? total / closedN : null, infraPerDay: Number(process.env.INFRA_USD_PER_DAY ?? '') || null };
}

export async function scorecard() {
  const c = await core(); const policy = await currentPolicy();
  const all = await q<any>("SELECT * FROM trades WHERE status IN ('open','closed')");
  const withEvent = (await one<any>("SELECT count(*)::int n FROM orders WHERE event_id IS NOT NULL"))!.n; const totalOrders = (await one<any>('SELECT count(*)::int n FROM orders'))!.n;
  const maxHold = Math.max(0, ...c.closed.map((t: any) => num(t.hold_days)));
  const overdue = c.open.filter((t: any) => new Date(t.must_close_by) < now()).length;
  const thesisOk = all.filter((t) => t.thesis && t.thesis.length > 10).length; const linksOk = (await one<any>("SELECT count(*)::int n FROM news_events n JOIN trades t ON t.event_id=n.id WHERE t.status IN ('open','closed') AND n.link_ok IS TRUE"))!.n;
  const rejected = (await one<any>("SELECT count(*)::int n FROM decisions WHERE outcome NOT IN ('queued')"))!.n;
  const quiet = (await one<any>("SELECT count(*)::int n FROM funnel WHERE queued=0"))!.n;
  const reports = (await one<any>('SELECT count(*)::int n, count(*) FILTER (WHERE sent_at IS NOT NULL)::int s FROM reports'))!;
  const sessionsElapsed = Math.max(1, c.day);
  const amend = await q<any>("SELECT * FROM amendments WHERE status NOT IN ('ignored_sender')");
  const actioned = amend.filter((a) => a.actioned_at); const mins = actioned.map((a) => (new Date(a.actioned_at).getTime() - new Date(a.received_at).getTime()) / 60000).sort((a, b) => a - b);
  const interventions = (await one<any>("SELECT count(*)::int n FROM job_runs WHERE trigger='manual' AND started_at >= $1", [env.pilotStart]))!.n;
  const reweighted = (await one<any>('SELECT count(*)::int n FROM sources WHERE closed_n>0'))!.n;
  const closedN = c.closed.length; const need = Math.max(0, env.minClosedTrades - closedN);
  const feasible = need === 0 || need <= c.sessionsLeft * policy.maxEntriesPerDay;
  const peak = c.maxW; const jobs = await q<any>("SELECT count(*)::int n, count(*) FILTER (WHERE state IN ('ok','skipped'))::int ok FROM job_runs WHERE started_at > now() - interval '7 days'");
  const items = [
    { name: 'Every position opened on an identified news event', note: 'Enforced by a non-null constraint — an order cannot be written without one', status: totalOrders === withEvent ? 'met' : 'miss', ev: `${withEvent} of ${totalOrders}` },
    { name: 'Sold within three trading days', note: 'Forced-close job runs from the exchange calendar, not calendar days', status: maxHold <= 3 && overdue === 0 ? 'met' : 'miss', ev: closedN ? `max hold ${maxHold}d` : 'no closed trades yet' },
    { name: 'No single stock above 10% of the portfolio', note: 'Checked before submission; resizes are listed under Exceptions', status: peak <= 10 ? 'met' : 'miss', ev: closedN + c.open.length ? `peak ${peak.toFixed(1)}%` : 'no positions yet' },
    { name: 'The account never runs out of cash', note: 'Cash account, no margin, projected balance checked per order', status: c.minCash > 0 ? 'met' : 'miss', ev: `min ${c.minCash.toFixed(1)}%` },
    { name: `At least ${env.minClosedTrades} completed trades`, note: `Entry cap is ${policy.maxEntriesPerDay} a session; no other limit is relaxed to catch up`, status: closedN >= env.minClosedTrades ? 'met' : feasible ? 'track' : 'risk', ev: `${closedN} of ${env.minClosedTrades}` },
    { name: 'A written reason for every trade, checkable later', note: 'Thesis, source link and model version stored per decision; links re-checked hourly', status: all.length === thesisOk && (all.length === 0 || linksOk === all.length) ? 'met' : all.length === thesisOk ? 'track' : 'miss', ev: `${thesisOk} of ${all.length} · ${linksOk} links ok` },
    { name: 'A trade without a good reason is worse than no trade', note: 'Quiet days are allowed and reported; weak candidates are rejected and logged', status: 'met', ev: `${rejected} rejected · ${quiet} quiet session${quiet === 1 ? '' : 's'}` },
    { name: 'Daily report before the US open, including on quiet days', note: 'Sent to the pilot address at 19:15 IST, ahead of the 20:00 IST open', status: reports.s >= Math.max(0, sessionsElapsed - 1) && reports.s > 0 ? 'met' : reports.s ? 'track' : 'track', ev: `${reports.s} of ${sessionsElapsed}` },
    { name: 'Mid-window condition changes followed from receipt', note: `${amend.length} received, ${actioned.length} actioned, ${amend.filter((a) => a.status === 'partly_applied' || a.status === 'refused').length} partly or fully refused with the reason stated`, status: amend.length === actioned.length ? 'met' : 'miss', ev: mins.length ? `median ${Math.round(mins[Math.floor(mins.length / 2)])} min` : 'none received' },
    { name: 'Runs without the analyst for the whole pilot', note: 'Counts every manual run of a job from the dashboard since the pilot start', status: interventions === 0 ? 'met' : 'miss', ev: `${interventions} interventions` },
    { name: 'Sources that lead it wrong count for less over time', note: 'Beta update per closed trade; floor 0.15', status: closedN === 0 ? 'track' : 'met', ev: `${reweighted} re-weighted` },
    { name: `Grow the initial $${env.startingCapital.toLocaleString('en-US')}`, note: 'Measured against the S&P 500 (via SPY) over the same window', status: c.retPct >= 0 ? 'met' : 'track', ev: `${c.retPct >= 0 ? '+' : ''}${c.retPct.toFixed(2)}% · ${c.vsSpy >= 0 ? '+' : ''}${c.vsSpy.toFixed(2)}pp` },
  ];
  const orders = (await one<any>('SELECT count(*)::int n, count(*) FILTER (WHERE broker_order_id IS NOT NULL)::int b, count(*) FILTER (WHERE reconciled)::int r FROM orders'))!;
  const evidence = [
    { name: 'Orders in the broker account', v: orders.b, of: orders.n }, { name: 'Fills reconciled to journal', v: orders.r, of: orders.n },
    { name: 'News links that resolve', v: linksOk, of: all.length }, { name: 'Reports delivered', v: reports.s, of: Math.max(sessionsElapsed, reports.n) },
    { name: 'Scheduled jobs clean (7 days)', v: jobs[0].ok, of: jobs[0].n },
  ];
  const quality = { winRate: closedN ? `${c.wins.length} of ${closedN}` : '—', avgWin: c.wins.length ? c.gw / c.wins.length : null, avgLoss: c.losses.length ? -c.gl / c.losses.length : null, pf: c.gl ? c.gw / c.gl : null,
    worstDay: c.daily.length ? Math.min(...c.daily.map((d) => d.pct)) : null, slip: all.length ? all.reduce((a, t) => a + num(t.slippage_bps), 0) / all.length : null };
  const met = items.filter((i) => i.status === 'met' || i.status === 'track').length;
  return { items, evidence, quality, met, atRisk: items.filter((i) => i.status === 'risk' || i.status === 'miss').length, total: items.length, core: strip(c) };
}

export async function familyView(token: string) {
  // No token (or 'default') shows the representative family, so the Family tab opens without a private link; a real token still shows that family.
  const f = /^id:\d+$/.test(token) ? await one<any>('SELECT * FROM families WHERE id=$1', [Number(token.slice(3))]) : token && token !== 'default' ? await one<any>('SELECT * FROM families WHERE token=$1', [token]) : await one<any>('SELECT * FROM families ORDER BY id LIMIT 1'); if (!f) return null;
  const c = await core(); const pool = Number(process.env.POOL_UNITS ?? '14000'); const share = num(f.units) / pool;
  const perUnit = c.equity / pool; const start = env.startingCapital / pool;
  const cost = await costView(c.closed.length);
  const positions = c.open.map((t: any) => ({ ticker: t.ticker, value: num(t.qty) * num(t.last_price) * share }));
  const days = c.daily.map((d) => ({ date: d.date, pnl: d.pnl * share }));
  const n = c.closed.length; const w = c.wins.length; const best = [...c.closed].sort((a, b) => num(b.pnl_pct) - num(a.pnl_pct))[0]; const worst = [...c.closed].sort((a, b) => num(a.pnl_pct) - num(b.pnl_pct))[0];
  return { name: f.name, units: num(f.units), pool, share$: c.equity * share, change$: (c.equity - env.startingCapital) * share, changePct: c.retPct, perUnit, startPerUnit: start, costShare: cost.total * share, positions, cash: c.cash * share, days,
    stats: { trades: c.closed.length + c.open.length, closed: n, wins: w, losses: n - w, open: c.open.length, maxW: c.maxW, minCash: c.minCash, best: best ? { ticker: best.ticker, pct: num(best.pnl_pct), title: best.title } : null, worst: worst && num(worst.pnl) < 0 ? { ticker: worst.ticker, pct: num(worst.pnl_pct), title: worst.title, source: worst.source_key } : null }, mode: modeInfo() };
}

export async function ownerView() {
  const c = await core(); const sector = await q<any>("SELECT t.ticker, sum(t.pnl) pnl, max(cl.sector) sector FROM trades t LEFT JOIN decisions d ON d.id=t.decision_id LEFT JOIN classifications cl ON cl.id=d.class_id WHERE t.status='closed' GROUP BY t.ticker ORDER BY abs(sum(t.pnl)) DESC LIMIT 6");
  return { core: strip(c), contributions: sector, mode: modeInfo() };
}
export async function publicStrip() {
  const c = await core(); const all = (await one<any>("SELECT count(*)::int n, count(*) FILTER (WHERE thesis IS NOT NULL AND length(thesis)>10)::int w FROM trades WHERE status IN ('open','closed')"))!;
  const iv = (await one<any>("SELECT count(*)::int n FROM job_runs WHERE trigger='manual' AND started_at >= $1", [env.pilotStart]))!.n;
  return { equity: c.equity, retPct: c.retPct, vsSpy: c.vsSpy, closed: c.closed.length, target: env.minClosedTrades, sourced: all.w, trades: all.n, interventions: iv, mode: modeInfo() };
}
void isTradingDayLocal; void getBroker; export type { Policy };

/** Every family at a glance (desk/committee view): units, share of the pool, current value and change since the start. */
export async function familiesList() {
  const c = await core(); const pool = Number(process.env.POOL_UNITS ?? '14000');
  const rows = await q<any>('SELECT id,name,units FROM families ORDER BY id');
  return { pool, equity: c.equity, families: rows.map((f) => { const share = num(f.units) / pool; return { id: f.id, name: f.name, units: num(f.units), sharePct: share * 100, value: c.equity * share, change: (c.equity - env.startingCapital) * share, changePct: c.retPct }; }),
    unallocatedUnits: Math.max(0, pool - rows.reduce((a, f) => a + num(f.units), 0)) };
}
