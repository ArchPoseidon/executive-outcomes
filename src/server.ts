import express from 'express';
import { fileURLToPath } from 'node:url';
import { env } from './env.js';
import { q } from './db.js';
import { bootstrap } from './bootstrap.js';
import { deskView, familyView, familiesList, ownerView, publicStrip, scorecard } from './views.js';
import { JOBS, run } from './jobs/index.js';
import { tick } from './jobs/tick.js';
import { runSession } from './jobs/session.js';
import { startScheduler } from './scheduler.js';

type Role = 'desk' | 'committee' | 'owner' | 'open' | null;
const keysOn = () => !!(env.deskKey || env.committeeKey || env.ownerKey);
const cookieKey = (h?: string) => /(?:^|;\s*)eo_key=([^;]+)/.exec(h ?? '')?.[1];
function roleOf(req: express.Request): Role {
  if (!keysOn()) return 'open';
  const k = (req.get('x-key') ?? decodeURIComponent(cookieKey(req.headers.cookie) ?? '')).trim();
  if (!k) return null;
  if (env.deskKey && k === env.deskKey) return 'desk';
  if (env.committeeKey && k === env.committeeKey) return 'committee';
  if (env.ownerKey && k === env.ownerKey) return 'owner';
  return null;
}
const views = (r: Role) => (r === 'desk' || r === 'open' ? ['desk', 'mandate', 'owner'] : r === 'committee' ? ['desk', 'mandate', 'owner'] : r === 'owner' ? ['owner'] : []);
const allow = (...roles: Exclude<Role, null>[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const r = roleOf(req);
  if (r && (r === 'open' || roles.includes(r))) return next();
  res.status(r ? 403 : 401).json({ error: r ? 'This key does not open that page' : 'A key is required' });
};
const wrap = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => { console.error(e); res.status(500).json({ error: String(e?.message ?? e).slice(0, 300) }); });

export function makeApp() {
  const app = express();
  if (process.env.VERCEL) app.use((_q, _s, next) => { bootstrap().then(() => next(), next); });   // schema/priors once per cold start
  app.use(express.json({ limit: '100kb' }));
  app.get('/healthz', wrap(async (_req, res) => { await q('SELECT 1'); res.json({ ok: true }); }));
  app.get('/api/public', wrap(async (_req, res) => res.json(await publicStrip())));
  app.post('/api/login', (req, res) => {
    const k = String(req.body?.key ?? '').trim(); req.headers['x-key'] = k;
    const r = roleOf(req); if (!r || r === 'open') return res.status(r ? 200 : 401).json({ role: r, views: views(r) });
    res.setHeader('Set-Cookie', `eo_key=${encodeURIComponent(k)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${env.appUrl.startsWith('https') ? '; Secure' : ''}`);
    res.json({ role: r, views: views(r) });
  });
  app.get('/api/me', (req, res) => { const r = roleOf(req); res.json({ role: r, views: views(r), keysOn: keysOn() }); });
  app.get('/api/desk', allow('desk', 'committee'), wrap(async (_req, res) => res.json(await deskView())));
  app.get('/api/mandate', allow('desk', 'committee'), wrap(async (_req, res) => res.json(await scorecard())));
  app.get('/api/owner', allow('desk', 'committee', 'owner'), wrap(async (_req, res) => res.json(await ownerView())));
  // Family statements are private to one family: the unguessable token in the link is the credential.
  app.get('/api/families', allow('desk', 'committee'), wrap(async (_req, res) => res.json(await familiesList())));
  app.get('/api/family-by-id/:id', allow('desk', 'committee'), wrap(async (req, res) => { const v = await familyView(`id:${Number(req.params.id) || 0}`); v ? res.json(v) : res.status(404).json({ error: 'Family not found' }); }));
  app.get('/api/family', wrap(async (_req, res) => { const v = await familyView('default'); v ? res.json(v) : res.status(404).json({ error: 'No family registered' }); }));
  app.get('/api/family/:token', wrap(async (req, res) => { const v = await familyView(String(req.params.token)); v ? res.json(v) : res.status(404).json({ error: 'Statement not found' }); }));
  app.post('/api/jobs/:job', allow('desk'), wrap(async (req, res) => {
    // With no desk key the dashboard is public; a manual run would then be open to anyone and would count as a human intervention. Refuse it.
    if (!env.deskKey) return res.status(403).json({ error: 'Manual runs are disabled while the dashboard is open (no DESK_KEY set). Jobs run on the schedule.' });
    const job = String(req.params.job); if (!JOBS[job]) return res.status(404).json({ error: 'unknown job' });
    res.json(await run(job, 'manual'));   // counted as a human intervention on the scorecard
  }));
  // For external schedulers (cron-job.org etc.) when the app is hosted somewhere without a long-running process.
  app.all('/api/cron/:job', wrap(async (req, res) => {
    if (!env.cronSecret || (req.query.secret ?? req.get('x-cron-secret')) !== env.cronSecret) return res.status(401).json({ error: 'bad secret' });
    const job = String(req.params.job);
    if (job === 'tick') return res.json(await tick());
    if (job === 'session') return res.json(await runSession('cron'));   // whole session in order, no scheduler needed
   // the single 5-minute trigger: decides which jobs are due
    if (!JOBS[job]) return res.status(404).json({ error: 'unknown job' });
    res.json(await run(job, 'cron'));
  }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { extensions: ['html'] }));
  return app;
}

const app = makeApp();
export default app;

async function main() {
  await bootstrap();
  app.listen(env.port, () => console.log(`[server] http://localhost:${env.port}  (keys ${keysOn() ? 'ON' : 'OFF — open access'})`));
  if (env.runScheduler) startScheduler(); else console.log('[scheduler] off (set RUN_SCHEDULER=1 to run jobs in this process)');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e); process.exit(1); });
