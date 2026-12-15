// npm run job -- <name> [YYYY-MM-DD]   (runs one job once; logged as a manual run)
import { run, JOBS } from '../src/jobs/index.js';
import { migrate, closeDb } from '../src/db.js';
import { ensureSources } from '../src/jobs/util.js';
const [name, date] = process.argv.slice(2);
if (!name || !JOBS[name]) { console.log('jobs:', Object.keys(JOBS).join(', ')); process.exit(1); }
await migrate(); await ensureSources();
console.log(await run(name, 'manual', date)); await closeDb();
