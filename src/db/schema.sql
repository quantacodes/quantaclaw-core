-- SEO Agent SaaS — Database Schema
-- SQLite with WAL mode for concurrent read/write

PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;
PRAGMA cache_size = -65536;
PRAGMA foreign_keys = ON;

-- Customer records (source of truth for billing + status)
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,                      -- "abc123" (nanoid)
  telegram_chat_id TEXT UNIQUE NOT NULL,    -- "123456789"
  agent_id TEXT UNIQUE NOT NULL,            -- "cust-abc123"
  site_url TEXT NOT NULL,                   -- "example.com"
  email TEXT,                               -- customer email (from LS checkout)
  plan TEXT NOT NULL DEFAULT 'starter',     -- starter/pro/agency/founding
  status TEXT NOT NULL DEFAULT 'pending',   -- pending/provisioning/active/suspended/cancelled
  node_id TEXT DEFAULT 'primary',           -- for multi-node (Phase 3)
  audit_cron_id TEXT,                       -- OpenClaw cron job ID

  -- Lemon Squeezy billing
  ls_customer_id TEXT,                      -- LS customer ID
  ls_subscription_id TEXT,                  -- LS subscription ID

  -- SEO config
  gsc_property TEXT,                        -- "sc-domain:example.com"
  ga4_property TEXT,                        -- "properties/12345"

  -- Timestamps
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
  report_path TEXT,               -- workspace-relative path to full report
  tokens_used INTEGER,
  duration_ms INTEGER,
  source TEXT DEFAULT 'cron',     -- cron/manual/onboarding
  status TEXT DEFAULT 'completed' -- completed/failed/timeout
);

-- Token usage log (batch-updated, not per-turn)
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,             -- "2026-02-14"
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
  action TEXT NOT NULL,           -- provision/deprovision/suspend/resume/upgrade
  details TEXT,                   -- JSON blob with context
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Events log (general purpose)
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  event_type TEXT NOT NULL,       -- audit/alert/indexnow/error/billing
  event_data TEXT,                -- JSON blob
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Deployment tracking (server lifecycle + reaper)
CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY,              -- deployId (8-char UUID prefix)
  server_id INTEGER UNIQUE,
  server_name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'creating',  -- creating/initializing/deploy_success/deploy_failed/deploy_timeout/destroyed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  timeout_at TEXT NOT NULL,         -- when to auto-cleanup (created_at + 5 min)
  bot_name TEXT,
  site_url TEXT
);
CREATE INDEX IF NOT EXISTS idx_deployments_state ON deployments(state);
CREATE INDEX IF NOT EXISTS idx_deployments_server ON deployments(server_id);

-- Deploy tracking (for Hetzner bot deployments)
CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY,              -- deployId (8-char UUID prefix)
  server_id INTEGER UNIQUE,
  server_name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'creating',  -- creating/initializing/deploy_success/deploy_failed/deploy_timeout/destroyed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  timeout_at TEXT NOT NULL,         -- when to auto-cleanup (created_at + 5 min)
  bot_name TEXT,
  site_url TEXT
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);
CREATE INDEX IF NOT EXISTS idx_customers_plan ON customers(plan);
CREATE INDEX IF NOT EXISTS idx_customers_telegram ON customers(telegram_chat_id);
CREATE INDEX IF NOT EXISTS idx_audit_history_customer ON audit_history(customer_id, run_at);
CREATE INDEX IF NOT EXISTS idx_usage_log_customer_date ON usage_log(customer_id, date);
CREATE INDEX IF NOT EXISTS idx_provisioning_log_customer ON provisioning_log(customer_id);
CREATE INDEX IF NOT EXISTS idx_events_customer ON events(customer_id);
CREATE INDEX IF NOT EXISTS idx_deployments_state ON deployments(state);
CREATE INDEX IF NOT EXISTS idx_deployments_server ON deployments(server_id);
