import { randomBytes } from 'node:crypto';
import { migrate, q, one } from './db.js';
import { ensureSources } from './jobs/util.js';

async function seedFamilies() {
  if ((await one<any>('SELECT count(*)::int n FROM families'))!.n) return;
  const seed = (process.env.FAMILIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const s of seed) { const [name, units] = s.split(':'); await q('INSERT INTO families(name,units,token) VALUES($1,$2,$3)', [name.trim(), Number(units ?? 1000), randomBytes(12).toString('hex')]); }
}
let done: Promise<void> | null = null;
/** Idempotent: schema, source priors, family links. Safe on every cold start. */
export const bootstrap = () => (done ??= (async () => { await migrate(); await ensureSources(); await seedFamilies(); })());
