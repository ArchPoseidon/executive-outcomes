// npm run check  — tests every integration that has credentials and says exactly what to fix. Sends no email and places no orders.
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { env, useReal } from '../src/env.js';

const rows: [string, 'PASS' | 'FAIL' | 'SKIP', string][] = [];
const t = async (name: string, needs: boolean, why: string, fn: () => Promise<string>) => {
  if (!needs) { rows.push([name, 'SKIP', why]); return; }
  try { rows.push([name, 'PASS', await fn()]); } catch (e: any) { rows.push([name, 'FAIL', String(e?.message ?? e).slice(0, 220)]); }
};

await t('Neon / Postgres', !!env.databaseUrl, 'DATABASE_URL not set (local dev uses embedded Postgres)', async () => {
  const { migrate, q, closeDb } = await import('../src/db.js'); await migrate();
  const r = await q('SELECT current_database() db, version() v'); const tables = (await q("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'"))[0].n; await closeDb();
  return `connected to ${r[0].db}; schema applied (${tables} tables)`;
});
await t('Gemini', useReal.llm(), 'GEMINI_API_KEY not set', async () => {
  const { getLLM } = await import('../src/adapters/llm.js'); const llm = getLLM();
  const { results, usage } = await llm.classify([{ id: 1, source: 'sec', title: 'Acme discloses multi-year supply agreement — Form 8-K', text: 'Item 1.01 Entry into a Material Definitive Agreement. Acme signed a three-year supply contract worth $400 million, not included in prior guidance.', candidates: ['ACME'] }]);
  if (!results.length) throw new Error(`model ${env.geminiModel} returned no parsable result — check GEMINI_MODEL`);
  const r = results[0]; const a = await llm.parseAmendment('test', 'Cut the holding period to two days. Also set a single position to forty per cent.');
  return `${usage.model}: classified as ${r.direction} conf ${r.confidence}; amendment parser found ${a.parse.instructions.length} instruction(s)`;
});
await t('Alpaca paper', useReal.broker(), 'ALPACA_KEY_ID / ALPACA_SECRET_KEY not set', async () => {
  const { getBroker } = await import('../src/adapters/broker.js'); const b = getBroker(); const a = await b.account(); const s = await b.snapshots(['SPY', 'AAPL']);
  return `account equity $${a.equity.toLocaleString()} cash $${a.cash.toLocaleString()}; SPY ${s.get('SPY')?.price ?? 'no quote'}; market ${(await b.marketOpen()) ? 'open' : 'closed'}${a.equity !== env.startingCapital ? `  (note: equity differs from STARTING_CAPITAL ${env.startingCapital})` : ''}`;
});
await t('Gmail SMTP', !!env.gmailUser && !!env.gmailPass, 'GMAIL_USER / GMAIL_APP_PASSWORD not set', async () => {
  await nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: env.gmailUser, pass: env.gmailPass } }).verify(); return `logged in as ${env.gmailUser} (no email sent)`;
});
await t('Gmail IMAP', !!env.gmailUser && !!env.gmailPass, 'GMAIL_USER / GMAIL_APP_PASSWORD not set', async () => {
  const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: env.gmailUser, pass: env.gmailPass }, logger: false }); await c.connect(); await c.logout(); return 'inbox readable (IMAP must be enabled in Gmail settings)';
});
await t('Pilot address', true, '', async () => { if (!env.pilotEmail) throw new Error('PILOT_EMAIL is empty — rule-change emails cannot be accepted and reports have no recipient'); return `rule changes accepted only from ${env.pilotEmail}; reports to ${env.reportTo || env.pilotEmail}`; });
await t('SEC EDGAR', true, '', async () => {
  const { loadTickers } = await import('../src/adapters/news.js'); const m = await loadTickers(); return `${m.byCik.size.toLocaleString()} listed companies mapped CIK→ticker`;
});
await t('News feeds', true, '', async () => {
  const { getNews } = await import('../src/adapters/news.js'); const { items, failures } = await getNews().collect(new Date().toISOString().slice(0, 10), new Date(Date.now() - 4 * 86400_000).toISOString().slice(0, 10));
  const by: Record<string, number> = {}; for (const i of items) by[i.sourceKey] = (by[i.sourceKey] ?? 0) + 1;
  if (!items.length) throw new Error(failures.join(' | ') || 'no items');
  return `${items.length} items (${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')})${failures.length ? `; failing feeds: ${failures.join(' | ').slice(0, 200)}` : ''}`;
});
await t('Macro calendar', true, '', async () => { const { macroCalendar } = await import('../src/jobs/macro.js'); const { kvGet } = await import('../src/db.js'); void kvGet; const r = await (await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json')).json(); void macroCalendar; return `${(r as any[]).length} events this week`; });

for (const [n, s, d] of rows) console.log(`${s === 'PASS' ? '✅' : s === 'FAIL' ? '❌' : '⏭ '} ${n.padEnd(16)} ${d}`);
process.exit(rows.some((r) => r[1] === 'FAIL') ? 1 : 0);
