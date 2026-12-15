import pg from 'pg';
import { env } from './env.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
pg.types.setTypeParser(1700, (v) => parseFloat(v));   // numeric -> number
pg.types.setTypeParser(20, (v) => parseInt(v, 10));   // bigint -> number
pg.types.setTypeParser(1082, (v) => v);                // date stays 'YYYY-MM-DD'
let pool: pg.Pool | null = null;
export function db(): pg.Pool {
  if (!pool) {
    if (!env.databaseUrl) throw new Error('DATABASE_URL is not set');
    const local = /localhost|127\.0\.0\.1/.test(env.databaseUrl);
    pool = new pg.Pool({ connectionString: env.databaseUrl, max: 8, ssl: local ? undefined : { rejectUnauthorized: false } });
  }
  return pool;
}
export async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> { return (await db().query(sql, params)).rows as T[]; }
export async function one<T = any>(sql: string, params: any[] = []): Promise<T | null> { return (await q<T>(sql, params))[0] ?? null; }
export async function migrate() {
  const sql = readFileSync(fileURLToPath(new URL('../db/schema.sql', import.meta.url)), 'utf8');
  await db().query(sql);
}
export async function kvGet<T>(key: string, dflt: T): Promise<T> { const r = await one<{ value: T }>('SELECT value FROM kv WHERE key=$1', [key]); return r ? r.value : dflt; }
export async function kvSet(key: string, value: unknown) { await q('INSERT INTO kv(key,value,updated_at) VALUES($1,$2,now()) ON CONFLICT(key) DO UPDATE SET value=$2, updated_at=now()', [key, JSON.stringify(value)]); }
export async function closeDb() { await pool?.end(); pool = null; }
