import 'dotenv/config';
const g = (k: string, d = '') => (process.env[k] ?? d).trim();
export const env = {
  databaseUrl: g('DATABASE_URL'),
  // Which real adapter to use is decided by whether its credentials are present; override with *_MODE=fake.
  geminiKey: g('GEMINI_API_KEY'), geminiModel: g('GEMINI_MODEL', 'gemini-3.8-flash'), geminiModelStrong: g('GEMINI_MODEL_STRONG', g('GEMINI_MODEL', 'gemini-3.8-flash')),
  geminiPriceIn: Number(g('GEMINI_PRICE_IN_PER_M', '0.30')), geminiPriceOut: Number(g('GEMINI_PRICE_OUT_PER_M', '2.50')),
  alpacaKey: g('ALPACA_KEY_ID'), alpacaSecret: g('ALPACA_SECRET_KEY'), alpacaFeed: g('ALPACA_FEED', 'iex'),
  gmailUser: g('GMAIL_USER'), gmailPass: g('GMAIL_APP_PASSWORD'),
  pilotEmail: g('PILOT_EMAIL').toLowerCase(),          // the only address allowed to amend rules
  reportTo: g('REPORT_TO'),                             // comma list; defaults to PILOT_EMAIL
  pilotStart: g('PILOT_START', '2026-12-14'), pilotEnd: g('PILOT_END', '2026-12-18'), startingCapital: Number(g('STARTING_CAPITAL', '100000')),
  minClosedTrades: Number(g('MIN_CLOSED_TRADES', '20')),
  appUrl: g('APP_URL', 'http://localhost:4100'), port: Number(g('PORT', '4100')),
  deskKey: g('DESK_KEY'), committeeKey: g('COMMITTEE_KEY'), ownerKey: g('OWNER_KEY'), cronSecret: g('CRON_SECRET'),
  requireSenderAuth: g('REQUIRE_SENDER_AUTH', '1') !== '0',   // DKIM/SPF pass needed on instruction emails; set 0 only if the assessors' script fails it
  secUserAgent: g('SEC_USER_AGENT'),
  runScheduler: g('RUN_SCHEDULER', '') === '1',
  modes: { broker: g('BROKER_MODE'), llm: g('LLM_MODE'), mail: g('MAIL_MODE'), news: g('NEWS_MODE') },
  maxClassify: Number(g('MAX_CLASSIFY', '100')), minDollarVolume: Number(g('MIN_DOLLAR_VOLUME', '2000000')),
};
export const useReal = {
  broker: () => env.modes.broker !== 'fake' && !!env.alpacaKey && !!env.alpacaSecret,
  llm: () => env.modes.llm !== 'fake' && !!env.geminiKey,
  mail: () => env.modes.mail !== 'fake' && !!env.gmailUser && !!env.gmailPass,
  news: () => env.modes.news !== 'fake',
};
export const reportRecipients = () => (env.reportTo || env.pilotEmail).split(',').map((s) => s.trim()).filter(Boolean);
