// npm run session  — runs the whole trading session once, in order, with no scheduler involved (uses whatever DATABASE_URL/.env points at).
import { runSession } from '../src/jobs/session.js';
import { migrate, closeDb } from '../src/db.js';
import { ensureSources } from '../src/jobs/util.js';
await migrate(); await ensureSources();
console.log(await runSession('schedule', 10 * 60_000)); await closeDb();
