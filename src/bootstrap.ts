import { randomBytes } from 'node:crypto';
import { migrate, q, one } from './db.js';
import { ensureSources } from './jobs/util.js';

/** FAMILIES="Name:units,Name:units": adds any family not yet present (and updates units), so more can be added later without touching existing links. */
async function seedFamilies() {
  const seed = (process.env.FAMILIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const s of seed) {
    const [name, units] = s.split(':'); const n = name.trim(); const u = Number(units ?? 1000);
    const ex = await one<any>('SELECT id FROM families WHERE name=$1', [n]);
    if (ex) await q('UPDATE families SET units=$2 WHERE id=$1', [ex.id, u]); else await q('INSERT INTO families(name,units,token) VALUES($1,$2,$3)', [n, u, randomBytes(12).toString('hex')]);
  }
}
let done: Promise<void> | null = null;
/** Idempotent: schema, source priors, family links. Safe on every cold start. */
export const bootstrap = () => (done ??= (async () => { await migrate(); await ensureSources(); await seedFamilies(); })());
