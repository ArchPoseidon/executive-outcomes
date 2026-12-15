import { q } from '../db.js';
import { getNews } from '../adapters/news.js';
import { getBroker } from '../adapters/broker.js';
import { getLLM } from '../adapters/llm.js';
import { env } from '../env.js';
import { JobFn, funnelSet, newsCutoff, recordCost } from './util.js';

const TIER: Record<string, number> = { sec: 0, wire: 1, aggregator: 2 };
export const MATERIAL = 0.5;
/** Deterministic filters run first (ticker, price, liquidity, recency, duplication); the model only sees what survives. */
export const classify: JobFn = async (tradeDate) => {
  const events = await q<any>("SELECT * FROM news_events WHERE trade_date=$1 AND status='new'", [tradeDate]);
  if (!events.length) return { state: 'ok', items: 0, detail: 'nothing to classify' };
  const broker = getBroker(); const news = getNews(); const cutoff = await newsCutoff(tradeDate);
  const mark = (id: number, status: string) => q('UPDATE news_events SET status=$2 WHERE id=$1', [id, status]);

  const withTicker = events.filter((e) => e.ticker); for (const e of events.filter((x) => !x.ticker)) await mark(e.id, 'no_ticker');
  const snaps = await broker.snapshots([...new Set<string>(withTicker.map((e) => e.ticker))]);
  let tradable: any[] = [];
  for (const e of withTicker) {
    const s = snaps.get(e.ticker);
    if (!s) { await mark(e.id, 'untradable'); continue; }
    if (s.price < 5) { await mark(e.id, 'untradable'); continue; }
    if (s.prevVolume * s.price < env.minDollarVolume) { await mark(e.id, 'illiquid'); continue; }
    tradable.push(e);
  }
  // Recency: full text for SEC filings is fetched only now, for names that are already tradable.
  const fresh: any[] = [];
  for (const e of tradable) {
    let body = e.body ?? '', published: Date | null = e.published_at ? new Date(e.published_at) : null, items: string | null = e.filing_items;
    if (e.source_key === 'sec' && !body) {
      try { const h = await news.hydrate({ url: e.url, sourceKey: e.source_key, title: e.title }); if (h) { body = h.body; published = h.publishedAt ?? published; items = h.items ?? items; } } catch { await mark(e.id, 'error'); continue; }
      await q('UPDATE news_events SET body=$2, published_at=$3, filing_items=$4 WHERE id=$1', [e.id, body, published, items]);
    }
    if (published && published < cutoff) { await mark(e.id, 'stale'); continue; }
    fresh.push({ ...e, body, filing_items: items });
  }
  fresh.sort((a, b) => TIER[a.source_key] - TIER[b.source_key]);
  const chosen = fresh.slice(0, env.maxClassify); for (const e of fresh.slice(env.maxClassify)) await mark(e.id, 'capped');
  await funnelSet(tradeDate, { tradable: fresh.length });
  if (!chosen.length) { await funnelSet(tradeDate, { classified: 0, material: 0 }); return { items: 0, detail: 'no tradable items after filters' }; }

  const llm = getLLM();
  const { results, usage } = await llm.classify(chosen.map((e) => ({ id: e.id, source: e.source_key, title: e.title, text: `${e.filing_items ? `Items: ${e.filing_items}\n` : ''}${e.body ?? ''}`, candidates: [e.ticker] })));
  await recordCost('classification', usage, tradeDate, Math.ceil(chosen.length / 10));
  let material = 0; const seen = new Set<number>();
  for (const r of results) {
    seen.add(r.id);
    await q('INSERT INTO classifications(event_id,ticker,direction,confidence,materiality,event_type,sector,already_priced,thesis,model,prompt_version,cost_usd) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [r.id, r.ticker, r.direction, r.confidence, r.materiality, r.eventType, r.sector, r.alreadyPriced, r.thesis, usage.model, llm.promptVersion, usage.usd / Math.max(1, results.length)]);
    await mark(r.id, 'classified'); if (r.direction !== 'neutral' && r.materiality >= MATERIAL && r.ticker) material++;
  }
  for (const e of chosen.filter((c) => !seen.has(c.id))) await mark(e.id, 'error');
  await funnelSet(tradeDate, { classified: results.length, material });
  return { items: results.length, detail: `${results.length} classified, ${material} material, $${usage.usd.toFixed(3)}` };
};
