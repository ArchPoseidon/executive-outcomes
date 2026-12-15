// Local dev: embedded Postgres (no Docker needed) + the app. Neon replaces the embedded DB when DATABASE_URL is set to a non-local URL.
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import 'dotenv/config';
const DEMO = process.argv.includes('--demo');   // view the data written by `npm run demo -- --keep`, with every adapter simulated
const dir = fileURLToPath(new URL(DEMO ? '../.pgdata-demo' : '../.pgdata', import.meta.url)), port = DEMO ? 54331 : 54330;
let url = DEMO ? '' : process.env.DATABASE_URL;
if (DEMO) Object.assign(process.env, { BROKER_MODE: 'fake', LLM_MODE: 'fake', MAIL_MODE: 'fake', NEWS_MODE: 'fake', PILOT_START: '2026-12-14', PILOT_END: '2026-12-18', DESK_KEY: '', COMMITTEE_KEY: '', OWNER_KEY: '', RUN_SCHEDULER: '' });
let pg;
if (!url || /localhost|127\.0\.0\.1/.test(url)) {
  const fresh = !fs.existsSync(`${dir}/PG_VERSION`);
  pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: true, onLog: () => {}, onError: () => {} });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase(DEMO ? 'demo' : 'exec');
  url = `postgresql://postgres:postgres@localhost:${port}/${DEMO ? 'demo' : 'exec'}`;
  console.log('[dev] embedded Postgres on', port);
}
const child = spawn('npx', ['tsx', 'watch', 'src/server.ts'], { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
const stop = async () => { child.kill(); await pg?.stop(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
