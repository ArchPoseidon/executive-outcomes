import { q } from '../db.js';
import { getNews } from '../adapters/news.js';
import { getBroker } from '../adapters/broker.js';
import { sha, cluster } from '../core/text.js';
import { JobFn, ensureSources, funnelSet, prevTradingDay } from './util.js';

const TIER = { sec: 0, wire: 1, aggregator: 2 } as const;
export const ingest: JobFn = async (tradeDate) => {
  if (!(await getBroker().isTradingDay(tradeDate))) return { state: 'skipped', detail: 'not a US trading day' };
  await ensureSources();
  const since = await prevTradingDay(tradeDate);
  const { items, failures } = await getNews().collect(tradeDate, since);
  let inserted = 0; const fresh: { id: number; title: string; source: string; isSec: boolean }[] = [];
  for (const it of items) {
    const hash = sha(`${it.sourceKey}|${it.url || it.title}`);
    const r = await q<{ id: number }>(
      `INSERT INTO news_events(source_key,source_name,url,title,body,published_at,content_hash,trade_date,ticker,company,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'new') ON CONFLICT(content_hash) DO NOTHING RETURNING id`,
      [it.sourceKey, it.sourceName, it.url, it.title, it.body ?? null, it.publishedAt, hash, tradeDate, it.ticker ?? null, it.company ?? null]);
    if (r[0]) { inserted++; fresh.push({ id: r[0].id, title: it.title, source: it.sourceKey, isSec: it.sourceKey === 'sec' }); }
  }
  // Collapse the same story from several outlets into one event; keep the most authoritative source as the representative.
  const wire = fresh.filter((f) => !f.isSec).sort((a, b) => TIER[a.source as keyof typeof TIER] - TIER[b.source as keyof typeof TIER]);
  const rep = cluster(wire.map((w) => w.title));
  for (let i = 0; i < wire.length; i++) {
    const cid = `c${wire[rep[i]].id}`;
    await q('UPDATE news_events SET cluster_id=$2, status=$3 WHERE id=$1', [wire[i].id, cid, rep[i] === i ? 'new' : 'dup']);
  }
  const counts: Record<string, number> = {}; for (const it of items) counts[it.sourceKey] = (counts[it.sourceKey] ?? 0) + 1;
  const dups = wire.filter((_, i) => rep[i] !== i).length;
  await funnelSet(tradeDate, { ingested: inserted, unique_stories: inserted - dups, sources: counts });
  return { items: inserted, state: failures.length ? 'degraded' : 'ok', detail: failures.length ? failures.join(' | ').slice(0, 400) : `${inserted} new, ${dups} duplicates` };
};
