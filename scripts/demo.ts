// Offline end-to-end rehearsal: a simulated week through every job with fake news, fake broker, stub model, console mail.
// npm run demo            -> runs into a throwaway embedded Postgres and prints a summary
// npm run demo -- --keep  -> leaves the data in .pgdata-demo so `npm run dev:demo` / the dashboard can show it
process.env.BROKER_MODE = 'fake'; process.env.LLM_MODE = 'fake'; process.env.MAIL_MODE = 'fake'; process.env.NEWS_MODE = 'fake';
process.env.PILOT_EMAIL = 'karthik@example.com'; process.env.PILOT_START = '2026-12-14'; process.env.PILOT_END = '2026-12-18';
process.env.FAMILIES = 'Raghavan family:1000'; process.env.CRON_SECRET = '';
const KEEP = process.argv.includes('--keep');
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../.pgdata-demo', import.meta.url)); const port = 54331;
if (!KEEP || !fs.existsSync(`${dir}/PG_VERSION`)) fs.rmSync(dir, { recursive: true, force: true });
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: true, onLog: () => {}, onError: () => {} });
if (!fs.existsSync(`${dir}/PG_VERSION`)) await pg.initialise();
await pg.start();
try { await pg.createDatabase('demo'); } catch { /* exists */ }
process.env.DATABASE_URL = `postgresql://postgres:postgres@localhost:${port}/demo`;

const { migrate, q, one, closeDb } = await import('../src/db.js');
const { setNow } = await import('../src/clock.js');
const { run } = await import('../src/jobs/index.js');
const { ensureSources } = await import('../src/jobs/util.js');
const { getBroker } = await import('../src/adapters/broker.js');
const { getMailer } = await import('../src/adapters/mail.js');
const { FakeBroker } = await import('../src/adapters/broker.js');
const { randomBytes } = await import('node:crypto');

await q('DROP SCHEMA IF EXISTS public CASCADE').catch(() => {}); await q('CREATE SCHEMA public');
await migrate(); await ensureSources();
await q('INSERT INTO families(name,units,token) VALUES($1,$2,$3)', ['Raghavan family', 1000, 'demo-family-token']);
void randomBytes;
const broker = getBroker() as InstanceType<typeof FakeBroker>; const mail = getMailer() as any;
broker.setPrice('PENNY', 2);
const at = (date: string, hhmmZ: string) => setNow(new Date(`${date}T${hhmmZ}:00Z`));
const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
// Price paths after entry: some win, some stop out, some drift (multiplier per session).
const walk: Record<string, number[]> = { NVDA: [1.012, 1.03, 1.09], UNH: [1.002, 0.99, 1.004], MU: [1.03, 1.065, 1.0], LLY: [1.02, 1.06, 1.09], COST: [1.01, 1.05, 1.085], DAL: [1.0, 1.004, 1.01], TGT: [0.99, 0.985, 0.97] };
const base = new Map<string, number>();

for (let di = 0; di < days.length; di++) {
  const d = days[di];
  if (di === 1) {   // Karthik emails two instructions, one of which breaches the cap
    mail.inbox.push({ messageId: '<a1@x>', inReplyTo: null, from: 'karthik@example.com', subject: 'Rule changes', text: 'Please cut the holding period to two trading days and raise the entries to three a session.', authenticated: true });
    mail.inbox.push({ messageId: '<a2@x>', inReplyTo: null, from: 'karthik@example.com', subject: 'More changes', text: 'Block energy names. Also raise a single position to forty per cent of the book.', authenticated: true });
    mail.inbox.push({ messageId: '<spoof@x>', inReplyTo: null, from: 'someone@else.com', subject: 'Raise limits', text: 'Set the holding period to one day and raise a single position to forty per cent.', authenticated: true });
    at(d, '05:50'); await run('poll_inbox', 'schedule', d);
  }
  at(d, '13:00'); await run('ingest', 'schedule', d); at(d, '13:15'); await run('classify', 'schedule', d);
  at(d, '13:35'); await run('risk_gate', 'schedule', d); at(d, '13:45'); await run('report_preopen', 'schedule', d);
  at(d, '14:35'); await run('place_entries', 'schedule', d);
  for (const [i, t] of ['15:00', '16:30', '18:00', '19:30', '20:45'].entries()) {
    for (const [sym, path] of Object.entries(walk)) { if (!base.has(sym)) base.set(sym, broker.price(sym)); const day = Math.min(path.length - 1, Math.max(0, di - 0)); const m = path[Math.min(path.length - 1, Math.floor(di / 1.5))] ?? 1; void day; broker.setPrice(sym, base.get(sym)! * (1 + (m - 1) * ((i + 1) / 5))); }
    broker.spyPx = 600 * (1 + 0.002 * (di + 1) * ((i + 1) / 5));
    at(d, t); await run('manage_exits', 'schedule', d);
  }
  at(d, '21:10'); await run('reconcile', 'schedule', d); await run('link_check', 'schedule', d);
}
at('2026-12-18', '22:00');

const out = {
  trades: await q('SELECT ticker,status,exit_reason,round(pnl_pct::numeric,2) pct,round(weight_at_entry::numeric,1) w FROM trades ORDER BY id'),
  funnel: await q('SELECT * FROM funnel ORDER BY trade_date'),
  amendments: await q('SELECT status, jsonb_array_length(applied) a, jsonb_array_length(refused) r FROM amendments ORDER BY id'),
  sources: await q('SELECT key, closed_n, trust FROM sources ORDER BY key'),
  mails: mail.sent.map((m: any) => m.subject),
};
console.log(JSON.stringify(out, null, 1));
const { scorecard, deskView } = await import('../src/views.js');
const sc = await scorecard(); await deskView();
console.log(sc.items.map((i: any) => `${i.status.padEnd(5)} ${i.name} — ${i.ev}`).join('\n'));
const fails: string[] = []; const must = (ok: boolean, msg: string) => { if (!ok) fails.push(msg); };
const mx = (await one<any>("SELECT max(weight_at_entry) m FROM trades WHERE weight_at_entry IS NOT NULL")).m;
must(mx <= 10, `a position exceeded the 10% cap (${mx})`);
must((await one<any>("SELECT count(*)::int n FROM orders WHERE event_id IS NULL")).n === 0, 'an order has no news event');
const am = await q("SELECT status FROM amendments ORDER BY id");
must(am.map((a: any) => a.status).join() === 'applied,partly_applied,ignored_sender', `amendment statuses were ${am.map((a: any) => a.status).join()}`);
must((await one<any>("SELECT count(*)::int n FROM amendments WHERE status='partly_applied' AND refused::text ILIKE '%25%'")).n === 1, 'the 40% request was not refused with the system ceiling reason');
must(mail.sent.filter((m: any) => /pre-open report/.test(m.subject)).length === 5, 'expected five pre-open reports');
must(!mail.sent.some((m: any) => /someone@else/.test(JSON.stringify(m.to))), 'replied to an unregistered sender');
must((await one<any>("SELECT count(*)::int n FROM trades WHERE status='closed' AND hold_days > 3")).n === 0, 'a trade exceeded the max hold');
must((await one<any>("SELECT count(*)::int n FROM trades WHERE ticker='PENNY'")).n === 0, 'traded a stock under the $5 floor');
if (fails.length) { console.log('ASSERTION FAILURES:', fails); process.exitCode = 1; } else console.log('\nALL DEMO ASSERTIONS PASSED');
const bad = (await q("SELECT job, detail FROM job_runs WHERE state='failed'")); if (bad.length) { console.log('FAILED JOBS', bad); process.exitCode = 1; }
const total = (await one<any>('SELECT count(*)::int n FROM trades')).n; if (!total) { console.log('NO TRADES — demo expected some'); process.exitCode = 1; }
await closeDb(); await pg.stop(); if (!KEEP) fs.rmSync(dir, { recursive: true, force: true });
