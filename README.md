# Executive Outcomes

An autonomous, long-only paper-trading desk that **reads filings and newswires before the US open, trades only when it can name the reason, and writes that reason down.** Built from the "Executive Outcomes" prototype: same four screens (Investment desk, Mandate scorecard, Family statement, Owner summary), now driven by real data.

```
SEC 8-Ks + wires + aggregators ──► dedupe ──► deterministic filters ──► Gemini classify
        ──► policy + trust-weighted threshold ──► 10 risk gates (code) ──► Alpaca PAPER order
        ──► exits (target / stop / trailing / time) ──► reconcile ──► dashboard + pre-open email
Karthik's email ──► sender check ──► Gemini parses ──► code validates against hard limits ──► policy log ──► reply
```

## What I need from you (only these)

| # | What | Where to get it | Goes in |
|---|------|-----------------|---------|
| 1 | **Neon connection string** | https://console.neon.tech → project → *Connect* → copy the pooled `postgresql://…?sslmode=require` string | `DATABASE_URL` |
| 2 | **Gemini API key** | https://aistudio.google.com/apikey | `GEMINI_API_KEY` |
| 3 | **Alpaca *paper* key + secret** | https://app.alpaca.markets → switch to *Paper* (top-left) → *API Keys → Generate*. Make sure the paper account is funded to the pilot amount (default $100,000; "Reset account" lets you set it) | `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` |
| 4 | **Pilot email** (Karthik's address — the only one allowed to change rules) and where the daily report goes | — | `PILOT_EMAIL`, `REPORT_TO` |
| 5 | **A contact string for the SEC** (they ask every automated client to identify itself, e.g. `Executive Outcomes pilot you@example.com`) | You choose it; I won't put your address in outside requests unasked | `SEC_USER_AGENT` |
| 6 | **Where to host** (see below): a Render account (or a Vercel login) + a GitHub repo | https://render.com · https://vercel.com | — |

Already done: **Gmail SMTP/IMAP** is reused from the last build (verified: login works, no email sent during the check).

Optional: `DESK_KEY` / `COMMITTEE_KEY` / `OWNER_KEY` (passwords for the pages — recommended once it is on the internet), `FAMILIES` (`Name:units,Name:units`; each family gets a private, unguessable link).

## Run it locally

```bash
npm install
npm run dev:demo      # dashboard on http://localhost:4100 with a simulated week (no keys needed)
npm run demo          # headless end-to-end rehearsal + safety assertions
npm test              # 27 unit tests for the rules
npm run check         # after you fill .env: tests Neon, Gemini, Alpaca, Gmail, SEC, feeds — sends no email, places no orders
npm start             # real run; set RUN_SCHEDULER=1 to run the IST schedule inside this process
npm run job -- ingest # run one job once (logged as a manual intervention)
```

## Hosting

**Recommended: Render (always-on, ~$7/mo "Starter"), `render.yaml` included.** One service serves the dashboard *and* runs the schedule, so there is nothing else to wire. New → Blueprint → pick the repo → paste the env vars. Singapore region matches Neon.

**Free alternative: Vercel** (`vercel.json` + `api/index.ts` included). Vercel has no always-on process, so use https://cron-job.org (free) to call `https://<app>/api/cron/<job>?secret=<CRON_SECRET>` on the schedule below.

**Stopgap tonight:** run `RUN_SCHEDULER=1 npm start` on your Mac and keep it awake.

## Schedule (IST — US pre-open is 18:30–20:00 IST in winter)

| Job | When | What it does |
|-----|------|--------------|
| `ingest` | 18:30 Mon–Fri | Pulls SEC 8-Ks (EDGAR daily index), PR Newswire/Business Wire, aggregators; dedupes; collapses the same story from many outlets |
| `classify` | 18:45 | Price / liquidity / recency filters first, then Gemini in batches of 10 on what survives |
| `risk_gate` | 19:05 | Trust-weighted confidence threshold, sizing, **10 deterministic gates**, queues orders; every rejection is logged with its reason |
| `report_preopen` | 19:15 | Emails the committee — **also on quiet days** |
| `place_entries` | 20:05 | Re-checks price, cash and "move already priced in" at the open, then places Alpaca paper orders |
| `manage_exits` | every 15 min while open | +8% target, −6% stop, trailing, forced close at 15:45 ET on the last allowed day |
| `reconcile` | 02:40 | Matches broker fills and positions to the journal; writes the closing snapshot |
| `poll_inbox` | every 15 min | Reads Karthik's instruction emails |
| `macro_calendar`, `link_check` | hourly | CPI/FOMC days raise the threshold; news links are re-checked |

*US daylight saving starts 14 Mar 2027 and shifts these IST times by an hour; the pilot is in December.*

## Safety design (what the committee can check)

- **No order without a news event** — `orders.event_id` and `trades.event_id` are `NOT NULL` foreign keys.
- **Limits are code, not prompts.** The model only produces a direction, confidence and a one-line reason. Position cap 10%, cash floor, volume share, price floor, entry cap, daily loss breaker, blocked sectors, already-priced check and long-only are all enforced in `src/core/risk.ts` before any order.
- **Instructions by email** are accepted only from `PILOT_EMAIL`, only if Gmail's headers show DKIM/SPF pass, only into **ten named fields with hard bounds** (a request for a 40% position is refused with the reason; nothing arriving by email can exceed the committee's caps). Everything else is recorded as an observation and never executed. The policy in force is **reconstructed from the amendment log**, not stored as editable settings.
- **News text is untrusted.** It is wrapped in `<article>` tags, the model is told never to obey it, and its output can't touch limits or orders anyway.
- **Honest statistics.** Source trust is a Beta update per closed trade, shrunk toward 0.5 under five trades, floored at 0.15. Manual job runs from the dashboard are counted as interventions on the scorecard.

## Known limits (stated, not hidden)

- Alpaca's free market-data feed is **IEX only**, so "20-day volume" is understated and the 1% volume gate is *conservative* (it blocks more, never less). Set `ALPACA_FEED=sip` if you have the subscription.
- The S&P 500 comparison uses **SPY** as the proxy.
- The macro calendar uses a free public JSON feed; if it is down the system falls back to the *stricter* threshold and shows the job as degraded.
- Business Wire / Google News feeds are free RSS and can change or rate-limit; a failing feed marks `ingest` as degraded but never stops the run. Feed list: `config/feeds.json`.
- Model names default to `gemini-3.8-flash`; `npm run check` fails loudly if the name is wrong.
