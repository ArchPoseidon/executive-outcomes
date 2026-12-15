-- Executive Outcomes schema. Idempotent: safe to run on every deploy.
CREATE TABLE IF NOT EXISTS sources (
  key text PRIMARY KEY, label text NOT NULL, prior_mean numeric NOT NULL, alpha numeric NOT NULL, beta numeric NOT NULL,
  closed_n int NOT NULL DEFAULT 0, trust numeric NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS news_events (
  id bigserial PRIMARY KEY, source_key text NOT NULL REFERENCES sources(key), source_name text, url text, title text NOT NULL, body text,
  published_at timestamptz, fetched_at timestamptz NOT NULL DEFAULT now(), content_hash text NOT NULL UNIQUE, cluster_id text,
  trade_date date NOT NULL, ticker text, company text, filing_items text, status text NOT NULL DEFAULT 'new',
  link_ok boolean, link_checked_at timestamptz
);
CREATE INDEX IF NOT EXISTS news_trade_date ON news_events(trade_date, status);
CREATE TABLE IF NOT EXISTS classifications (
  id bigserial PRIMARY KEY, event_id bigint NOT NULL REFERENCES news_events(id), ticker text, direction text NOT NULL, confidence numeric NOT NULL,
  materiality numeric NOT NULL, event_type text, sector text, already_priced boolean DEFAULT false, thesis text NOT NULL,
  model text, prompt_version text, cost_usd numeric DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS decisions (
  id bigserial PRIMARY KEY, trade_date date NOT NULL, event_id bigint NOT NULL REFERENCES news_events(id), class_id bigint REFERENCES classifications(id),
  ticker text, outcome text NOT NULL, reason text NOT NULL, gates jsonb, size_pct numeric, notional numeric, confidence numeric, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS decisions_date ON decisions(trade_date, outcome);
CREATE TABLE IF NOT EXISTS trades (
  id bigserial PRIMARY KEY, event_id bigint NOT NULL REFERENCES news_events(id), decision_id bigint REFERENCES decisions(id), ticker text NOT NULL,
  source_key text NOT NULL, thesis text NOT NULL, trade_date date NOT NULL, status text NOT NULL DEFAULT 'queued',
  planned_notional numeric, planned_weight numeric, decision_price numeric, qty int, entry_price numeric, entry_order_id text, opened_at timestamptz,
  weight_at_entry numeric, slippage_bps numeric, target_pct numeric, stop_pct numeric, must_close_by timestamptz, peak_price numeric,
  exit_price numeric, exit_reason text, exit_order_id text, closed_at timestamptz, pnl numeric, pnl_pct numeric, hold_days int, gates jsonb, confidence numeric,
  last_price numeric, last_price_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trades_status ON trades(status);
CREATE TABLE IF NOT EXISTS orders (
  id bigserial PRIMARY KEY, trade_id bigint NOT NULL REFERENCES trades(id), event_id bigint NOT NULL REFERENCES news_events(id), side text NOT NULL, ticker text NOT NULL,
  qty int NOT NULL, client_order_id text NOT NULL UNIQUE, broker_order_id text, status text NOT NULL DEFAULT 'submitted', filled_qty numeric, filled_avg_price numeric,
  submitted_at timestamptz NOT NULL DEFAULT now(), filled_at timestamptz, reconciled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS snapshots (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), session_date date NOT NULL, kind text NOT NULL, equity numeric NOT NULL, cash numeric NOT NULL,
  spy numeric, positions jsonb
);
CREATE INDEX IF NOT EXISTS snap_date ON snapshots(session_date, kind);
CREATE TABLE IF NOT EXISTS amendments (
  id bigserial PRIMARY KEY, message_id text UNIQUE, received_at timestamptz NOT NULL DEFAULT now(), from_address text, subject text, body text,
  authenticated boolean, parsed jsonb, applied jsonb NOT NULL DEFAULT '[]', refused jsonb NOT NULL DEFAULT '[]', status text NOT NULL,
  actioned_at timestamptz, reply_sent boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS risk_exceptions (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), trade_date date NOT NULL, ticker text, gate text NOT NULL, observed text, lim text, outcome text NOT NULL
);
CREATE TABLE IF NOT EXISTS job_runs (
  id bigserial PRIMARY KEY, job text NOT NULL, trigger text NOT NULL DEFAULT 'schedule', started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  duration_ms int, items int, state text NOT NULL DEFAULT 'running', detail text
);
CREATE INDEX IF NOT EXISTS job_runs_job ON job_runs(job, started_at DESC);
CREATE TABLE IF NOT EXISTS costs (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), trade_date date, call_site text NOT NULL, model text, tokens_in int, tokens_out int, usd numeric NOT NULL, calls int NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS funnel (
  trade_date date PRIMARY KEY, ingested int DEFAULT 0, unique_stories int DEFAULT 0, tradable int DEFAULT 0, classified int DEFAULT 0, material int DEFAULT 0,
  passed_risk int DEFAULT 0, queued int DEFAULT 0, sources jsonb DEFAULT '{}', updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reports (
  id bigserial PRIMARY KEY, trade_date date NOT NULL UNIQUE, subject text, body_text text, sent_at timestamptz, recipients text
);
CREATE TABLE IF NOT EXISTS families (
  id serial PRIMARY KEY, name text NOT NULL, units numeric NOT NULL, token text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE trades ADD COLUMN IF NOT EXISTS trust_at_entry numeric;
CREATE TABLE IF NOT EXISTS sent_mail (message_id text PRIMARY KEY, subject text, sent_at timestamptz NOT NULL DEFAULT now());
