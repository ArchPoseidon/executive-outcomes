// Vercel entry: the whole app is one serverless function. Jobs are triggered by an external scheduler hitting /api/cron/<job>?secret=...
import { makeApp } from '../src/server.js';
import { bootstrap } from '../src/bootstrap.js';
const app = makeApp();
export default async function handler(req: any, res: any) { await bootstrap(); return app(req, res); }
