-- Migration: Initial D1 Schema
-- Converted from SQLite schema for Cloudflare D1

-- Customer records (source of truth for billing + status)
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  telegram_chat_id TEXT UNIQUE NOT NULL,
  agent_id TEXT UNIQUE NOT NULL,
  site_url TEXT DEFAULT '',
  email TEXT,
  plan TEXT NOT NULL DEFAULT 'unknown',
  status TEXT NOT NULL DEFAULT 'pending',
  node_id TEXT DEFAULT 'primary',
  audit_cron_id TEXT,
  platform TEXT DEFAULT 'unknown',

  -- Lemon Squeezy billing
  ls_customer_id TEXT,
  ls_subscription_id TEXT,

  -- SEO config
  gsc_property TEXT,
  ga4_property TEXT,

  -- Timestamps (D1 uses TEXT for timestamps)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  provisioned_at TEXT,
  cancelled_at TEXT
);

-- Audit history (written after cron reports)
CREATE TABLE IF NOT EXISTS audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  run_at TEXT NOT NULL DEFAULT (datetime('now')),
  health_score INTEGER,
  previous_score INTEGER,
  issues_found INTEGER,
  critical_issues INTEGER,
  report_path TEXT,
  tokens_used INTEGER,
  duration_ms INTEGER,
  source TEXT DEFAULT 'cron',
  status TEXT DEFAULT 'completed'
);

-- Token usage log (batch-updated, not per-turn)
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  tokens_input INTEGER DEFAULT 0,
  tokens_output INTEGER DEFAULT 0,
  tokens_total INTEGER DEFAULT 0,
  turns INTEGER DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(customer_id, date)
);

-- Provisioning events (audit trail)
CREATE TABLE IF NOT EXISTS provisioning_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT,
  platform TEXT DEFAULT 'unknown',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Events log (general purpose)
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_data TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Deployment tracking (server lifecycle + reaper)
CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY,
  server_id INTEGER UNIQUE,
  server_name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'creating',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  timeout_at TEXT NOT NULL,
  bot_name TEXT,
  site_url TEXT,
  platform TEXT DEFAULT 'unknown'
);

-- Processed webhooks (idempotency)
CREATE TABLE IF NOT EXISTS processed_events (
  event_id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  result TEXT
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_deployments_state ON deployments(state);
CREATE INDEX IF NOT EXISTS idx_deployments_server ON deployments(server_id);
CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);
CREATE INDEX IF NOT EXISTS idx_customers_plan ON customers(plan);
CREATE INDEX IF NOT EXISTS idx_customers_telegram ON customers(telegram_chat_id);
CREATE INDEX IF NOT EXISTS idx_customers_ls_subscription ON customers(ls_subscription_id);
CREATE INDEX IF NOT EXISTS idx_audit_history_customer ON audit_history(customer_id, run_at);
CREATE INDEX IF NOT EXISTS idx_usage_log_customer_date ON usage_log(customer_id, date);
CREATE INDEX IF NOT EXISTS idx_provisioning_log_customer ON provisioning_log(customer_id);
CREATE INDEX IF NOT EXISTS idx_events_customer ON events(customer_id);
CREATE INDEX IF NOT EXISTS idx_processed_events_name ON processed_events(event_name);
