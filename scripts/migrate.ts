import { migrate, closeDb } from '../src/db.js';
await migrate(); console.log('schema ok'); await closeDb();
