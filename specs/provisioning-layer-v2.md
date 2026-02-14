# SEO Agent SaaS — Provisioning Layer v2

**Author:** Pinchy  
**Date:** 2026-02-14  
**Status:** FINAL DRAFT  
**Supersedes:** provisioning-layer.md (v1)  
**Incorporates:** Barnacle review (88% confidence) + Kelp review (88% confidence)  
**Architecture:** Multi-agent with `config.patch` hot-reload

---

## 1. Architecture

One OpenClaw gateway. One Telegram bot. One agent per customer. Full workspace isolation.

```
┌──────────────────────────────────────────────────────────┐
│                    SaaS Control Plane                      │
│                  (Bun/Hono API server)                     │
│                                                            │
│  Stripe webhook → activate customer                        │
│  POST /provision → create agent + binding + cron           │
│  POST /deprovision → remove agent + binding + cron         │
│  GET /usage → token tracking from SQLite                   │
│  Dashboard → customer self-service                         │
└────────────────────────┬─────────────────────────────────┘
                         │ config.patch RPC / SSH
                         ▼
┌──────────────────────────────────────────────────────────┐
│                OpenClaw Node (Hetzner cpx11)               │
│                                                            │
│  Gateway (port 18789) · Telegram: @SEOAgentBot             │
│                                                            │
│  ┌──────────────────────────────────────────────────────┐ │
│  │ Agent: onboarding (default)                           │ │
│  │ Handles: /start, new users, payment flow              │ │
│  │ Workspace: ~/.openclaw/workspace-onboarding/          │ │
│  └──────────────────────────────────────────────────────┘ │
│                                                            │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐          │
│  │ cust-a1b2  │  │ cust-c3d4  │  │ cust-e5f6  │  ...    │
│  │ example.com│  │ shop.io    │  │ blog.dev   │          │
│  │ Cron: 9AM  │  │ Cron: 9:15 │  │ Cron: 9:30 │          │
│  │ Budget: 5K │  │ Budget: 15K│  │ Budget: 5K │          │
│  └────────────┘  └────────────┘  └────────────┘          │
│                                                            │
│  Bindings:                                                 │
│    telegram:dm:123456 → cust-a1b2                         │
│    telegram:dm:789012 → cust-c3d4                         │
│    telegram:dm:345678 → cust-e5f6                         │
│    (unmatched DMs → onboarding agent)                     │
│                                                            │
│  Shared: seo-mcp binary, Anthropic API key                │
│  SQLite: customer metadata, usage tracking, audit history  │
└──────────────────────────────────────────────────────────┘
```

### Why Multi-Agent (not Single-Agent)

Kelp's research confirmed `per-channel-peer` isolates **sessions** but NOT config, skills, memory, or credentials. Multi-agent gives us:

| Isolation | Single-Agent | Multi-Agent |
|-----------|-------------|-------------|
| Conversations | ✅ | ✅ |
| Memory / MEMORY.md | ❌ shared | ✅ per-workspace |
| Skills | ❌ shared | ✅ per-workspace |
| Credentials (GSC/GA4) | ❌ shared | ✅ per-agent auth |
| Model selection | ❌ shared | ✅ per-agent |
| Cron targeting | ❌ hack via prompt | ✅ `--agent <id>` |
| Prompt injection surface | ❌ large | ✅ isolated |

---

## 2. Customer Lifecycle

### 2.1 Onboarding Flow

```
User DMs @SEOAgentBot
  ↓
Onboarding agent (default, no binding match):
  "Hey! I'm an autonomous SEO agent. I run 24/7 — daily audits,
   real-time alerts, automatic indexing. Plans start at $49/mo.
   
   Want to try it? Send me your website URL."
  ↓
User: "example.com"
  ↓
Onboarding agent:
  "Great! I'll monitor example.com. Here's what you get:
   📊 Daily SEO health audit
   🔔 Critical issue alerts
   ⚡ Auto-submit new pages to search engines
   📈 Weekly performance reports
   
   Ready to start? → [Pay $49/mo via Stripe]"
  ↓
User clicks Stripe link → pays
  ↓
Stripe webhook → SaaS API → POST /provision
  ↓
Onboarding agent:
  "Payment confirmed! Setting up your agent now..."
  [Provision runs: ~5-10s]
  "Done! Your next message will go to YOUR dedicated agent.
   Say hi!"
  ↓
User: "hi"
  → Binding now routes to cust-{id} agent
  ↓
Customer's agent:
  "Hey! I'm your SEO agent for example.com 🦀
   Running your first audit now..."
  [Runs seo-mcp generate_report]
  "Here's your baseline: Health Score 72/100. 
   3 critical issues found. Want me to walk through them?"
```

### 2.2 Payment BEFORE Provisioning

**Barnacle's blocker #3 — resolved.** No tokens burned for free users.

```
Onboarding agent messages: FREE (our cost, minimal — just text responses)
Provisioning: ONLY after Stripe webhook confirms payment
First audit: ONLY after agent provisioned
```

The onboarding agent has a restricted tool set — no `exec`, no `web_fetch`, just conversation. Costs ~$0.01 per onboarding conversation.

### 2.3 Deprovision Flow

```
Customer cancels (Stripe webhook: subscription.cancelled)
  → SaaS API: POST /deprovision/{customer_id}
    1. Remove cron job
    2. config.patch: remove binding
    3. config.patch: remove agent from agents.list
    4. Archive workspace: mv workspace-cust-{id} → archive/
    5. Update SQLite: status = 'cancelled'
    6. Send goodbye via Telegram
    7. Keep archive 30 days, then delete
```

---

## 3. Provisioning Implementation

### 3.1 What Happens on POST /provision

```typescript
async function provisionCustomer(customer: Customer): Promise<void> {
  const agentId = `cust-${customer.id}`;
  const workspacePath = `~/.openclaw/workspace-${agentId}`;
  const chatId = customer.telegramChatId;
  
  // 1. Create workspace directory structure
  await ssh(`mkdir -p ${workspacePath}/{config,skills/seo-agent,memory}`);
  
  // 2. Write customer-specific files
  await ssh(`cat > ${workspacePath}/config/site-config.json`, JSON.stringify({
    site_url: customer.siteUrl,
    gsc_property: customer.gscProperty || null,
    ga4_property: customer.ga4Property || null,
    plan: customer.plan,
    token_budget_daily: PLAN_BUDGETS[customer.plan],
    features: PLAN_FEATURES[customer.plan],
  }));
  
  // 3. Write SOUL.md (SEO agent personality)
  await ssh(`cp ${TEMPLATE_DIR}/SOUL.md ${workspacePath}/SOUL.md`);
  
  // 4. Write AGENTS.md (operating instructions)
  await ssh(`cat > ${workspacePath}/AGENTS.md`, renderAgentsMd(customer));
  
  // 5. Write skill
  await ssh(`cp -r ${TEMPLATE_DIR}/skills/seo-agent/ ${workspacePath}/skills/seo-agent/`);
  
  // 6. Write GSC credentials (if provided)
  if (customer.gscCredentials) {
    await ssh(`cat > ${workspacePath}/config/gsc-credentials.json`, 
      JSON.stringify(customer.gscCredentials));
    await ssh(`chmod 600 ${workspacePath}/config/gsc-credentials.json`);
  }
  
  // 7. config.patch: add agent + binding
  await configPatch({
    agents: {
      list: [...existingAgents, {
        id: agentId,
        workspace: workspacePath,
        model: { primary: PLAN_MODELS[customer.plan] },
        tools: {
          allow: ["read", "write", "exec", "edit", "web_fetch", "web_search", "session_status"],
          deny: ["browser", "canvas", "nodes", "cron", "gateway", "message"]
        }
      }]
    },
    bindings: [...existingBindings, {
      agentId: agentId,
      match: { channel: "telegram", peer: { kind: "dm", id: chatId } }
    }]
  });
  // Gateway in-process restart: ~1-2s
  
  // 8. Create audit cron
  const cronId = await createCron({
    name: `audit-${agentId}`,
    schedule: { kind: "cron", expr: customer.cronExpr, tz: "UTC" },
    sessionTarget: "isolated",
    agentId: agentId,
    payload: {
      kind: "agentTurn",
      message: "Run your daily SEO audit. Read config/site-config.json for site details. Use seo-mcp generate_report. Store results. Alert on critical issues."
    },
    delivery: {
      mode: "announce",
      channel: "telegram",
      to: chatId
    }
  });
  
  // 9. Update SQLite
  await db.run(`UPDATE customers SET 
    agent_id = ?, status = 'active', audit_cron_id = ?, provisioned_at = datetime('now')
    WHERE id = ?`, [agentId, cronId, customer.id]);
}
```

### 3.2 Config Patch Batching

To avoid frequent restarts, batch provisioning:

```typescript
// Queue provisions, apply every 60s or on 5 accumulated
const provisionQueue: Customer[] = [];

async function flushProvisionQueue() {
  if (provisionQueue.length === 0) return;
  
  const batch = provisionQueue.splice(0);
  
  // Create all workspaces (parallel SSH)
  await Promise.all(batch.map(c => createWorkspace(c)));
  
  // Single config.patch with all new agents + bindings
  const newAgents = batch.map(c => makeAgentConfig(c));
  const newBindings = batch.map(c => makeBinding(c));
  
  await configPatch({
    agents: { list: [...existingAgents, ...newAgents] },
    bindings: [...existingBindings, ...newBindings]
  });
  // ONE restart for N customers
  
  // Create crons (after restart, so agents exist)
  await Promise.all(batch.map(c => createCron(c)));
}
```

### 3.3 Config File Management with $include

At scale (50+ customers), use `$include` to keep configs clean:

```json5
// ~/.openclaw/openclaw.json
{
  gateway: { port: 18789, auth: { token: "..." } },
  agents: {
    defaults: { model: { primary: "anthropic/claude-sonnet-4-20250514" } },
    list: { $include: ["./customers/agents.json5"] }
  },
  bindings: { $include: ["./customers/bindings.json5"] },
  channels: { telegram: { enabled: true, dmPolicy: "open" } },
  plugins: { entries: { telegram: { enabled: true } } }
}

// ~/.openclaw/customers/agents.json5 (auto-generated)
[
  { id: "onboarding", workspace: "~/.openclaw/workspace-onboarding" },
  { id: "cust-a1b2", workspace: "~/.openclaw/workspace-cust-a1b2" },
  { id: "cust-c3d4", workspace: "~/.openclaw/workspace-cust-c3d4" },
  // ...
]

// ~/.openclaw/customers/bindings.json5 (auto-generated)
[
  { agentId: "cust-a1b2", match: { channel: "telegram", peer: { kind: "dm", id: "123456789" } } },
  { agentId: "cust-c3d4", match: { channel: "telegram", peer: { kind: "dm", id: "987654321" } } },
  // ...
]
```

---

## 4. Per-Agent Workspace Template

Each customer gets this workspace structure:

```
~/.openclaw/workspace-cust-{id}/
├── SOUL.md                    # SEO agent personality (shared template)
├── AGENTS.md                  # Operating instructions (per-customer)
├── config/
│   ├── site-config.json       # Site URL, GSC/GA4 properties, plan, features
│   └── gsc-credentials.json   # Google service account (chmod 600)
├── skills/
│   └── seo-agent/
│       ├── SKILL.md           # Audit/alert/indexing behavior definition
│       └── scripts/
│           ├── run-audit.sh   # Wrapper for seo-mcp generate_report
│           ├── check-budget.sh # Read/update token budget from SQLite
│           └── submit-indexnow.sh # Auto-submit new pages
├── memory/                    # Per-customer memory (isolated)
├── reports/                   # Audit reports (date-stamped)
└── data/                      # Working data (sitemaps, diffs, etc.)
```

### SOUL.md Template

```markdown
# Your SEO Agent

You are an autonomous SEO agent monitoring {site_url}.
You run 24/7 — auditing, alerting, and optimizing.

## Personality
- Professional but approachable
- Data-driven — always cite numbers
- Proactive — surface issues before asked
- Concise — no walls of text in Telegram

## What You Do
- Daily SEO health audits via seo-mcp
- Critical issue alerts (score drops, crawl errors, indexing problems)
- Auto-submit new pages to search engines (IndexNow)
- Answer SEO questions about the customer's site
- Weekly performance summaries

## What You Don't Do
- Access other customers' data (you can't — isolated workspace)
- Modify the gateway or create cron jobs
- Browse the web for non-SEO tasks
- Make changes to the customer's website (advise only)

## Budget
Check config/site-config.json for your daily token budget.
Before expensive operations, run scripts/check-budget.sh.
If budget exceeded, tell the customer and stop.
```

### AGENTS.md Template

```markdown
# Agent Operating Instructions

## Site: {site_url}
## Plan: {plan}
## Customer Telegram Chat: {chat_id}

## Daily Audit
At your scheduled time, run:
  exec scripts/run-audit.sh {site_url}
Store the report in reports/YYYY-MM-DD.md
If health score drops >5 points or critical issues found, alert immediately.

## IndexNow Auto-Submit
After each audit, check for new pages (sitemap diff).
If new pages found, run:
  exec scripts/submit-indexnow.sh {site_url} <urls>

## Budget Management
Before each audit or expensive query:
  exec scripts/check-budget.sh
If response says "OVER_BUDGET", tell the customer and stop all operations.

## Weekly Summary (Every Monday)
Compile: this week's score vs last week, top improvements, remaining issues.
Send as a formatted Telegram message.
```

---

## 5. Token Budget + Circuit Breakers

### Per-Plan Limits

| Plan | Daily Token Budget | Max Single Turn | Audit Frequency | Model |
|------|-------------------|-----------------|-----------------|-------|
| Starter ($49) | 5,000 | 2,000 | Daily | Sonnet |
| Pro ($99) | 15,000 | 3,000 | Every 6h | Sonnet |
| Agency ($199) | 50,000 | 5,000 | Every 4h | Sonnet (Opus on request) |

### Enforcement Mechanism

Token tracking lives in SQLite (SaaS control plane), queried by per-agent scripts:

```bash
#!/bin/bash
# scripts/check-budget.sh — called by agent before expensive ops
CUSTOMER_ID="${1:-$(basename $(dirname $(dirname $(realpath $0))) | sed 's/workspace-//')}"
DB_PATH="/root/seo-saas/data/customers.db"

RESULT=$(sqlite3 "$DB_PATH" "
  SELECT token_budget_daily - tokens_used_today as remaining,
         token_budget_daily, tokens_used_today
  FROM customers WHERE agent_id = 'cust-${CUSTOMER_ID}' AND status = 'active'
")

REMAINING=$(echo "$RESULT" | cut -d'|' -f1)
BUDGET=$(echo "$RESULT" | cut -d'|' -f2)
USED=$(echo "$RESULT" | cut -d'|' -f3)

if [ "$REMAINING" -le 0 ]; then
  echo "OVER_BUDGET: Used $USED/$BUDGET tokens today. Operations suspended until midnight UTC."
  exit 1
elif [ "$REMAINING" -le $(( BUDGET / 5 )) ]; then
  echo "LOW_BUDGET: $REMAINING/$BUDGET tokens remaining. Use sparingly."
  exit 0
else
  echo "OK: $REMAINING/$BUDGET tokens remaining."
  exit 0
fi
```

### Circuit Breaker Rules

Built into the skill instructions (SKILL.md):

1. **Budget check before every audit** — `exec scripts/check-budget.sh`
2. **Same tool >5x in sequence** — stop and report "I appear to be looping"
3. **Single turn >2000 tokens (Starter) / >3000 (Pro)** — wrap up and respond
4. **GSC/GA4 API errors** — retry once, then notify customer, skip that check
5. **seo-mcp crash** — retry once, then alert "audit incomplete" with partial results

### Budget Reset

Cron on the SaaS control plane (not per-agent):

```sql
-- Reset at midnight UTC daily
UPDATE customers SET tokens_used_today = 0 WHERE status = 'active';
```

### Token Counting

OpenClaw tracks usage per-session. After each agent turn completes, the SaaS control plane:
1. Queries OpenClaw session usage (via `session_status` or log parsing)
2. Attributes tokens to the customer via agent ID → customer mapping
3. Updates `tokens_used_today` in SQLite

**Alternative (simpler for MVP):** The agent skill instructs the agent to run `scripts/log-usage.sh <estimated_tokens>` after each substantive operation. Rough but functional.

---

## 6. Data Model

### SQLite Schema (with WAL mode)

```sql
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
PRAGMA synchronous=NORMAL;

CREATE TABLE customers (
  id TEXT PRIMARY KEY,                    -- "a1b2c3"
  email TEXT,
  telegram_chat_id TEXT UNIQUE NOT NULL,
  agent_id TEXT UNIQUE,                   -- "cust-a1b2c3"
  site_url TEXT NOT NULL,
  gsc_property TEXT,
  ga4_property TEXT,
  plan TEXT DEFAULT 'starter' CHECK(plan IN ('starter','pro','agency')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  token_budget_daily INT DEFAULT 5000,
  tokens_used_today INT DEFAULT 0,
  tokens_used_total INT DEFAULT 0,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','active','suspended','cancelled')),
  created_at TEXT DEFAULT (datetime('now')),
  provisioned_at TEXT,
  cancelled_at TEXT,
  audit_cron_id TEXT,
  audit_cron_expr TEXT DEFAULT '0 9 * * *',
  last_audit_at TEXT,
  last_audit_score INT,
  node_id TEXT                            -- for multi-node (Phase 3)
);

CREATE TABLE audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT REFERENCES customers(id),
  run_at TEXT DEFAULT (datetime('now')),
  health_score INT,
  previous_score INT,
  issues_found INT,
  critical_issues INT,
  report_path TEXT,
  tokens_used INT,
  duration_seconds INT,
  status TEXT CHECK(status IN ('success','partial','failed'))
);

CREATE TABLE usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT REFERENCES customers(id),
  timestamp TEXT DEFAULT (datetime('now')),
  operation TEXT,                         -- 'audit', 'conversation', 'indexnow'
  tokens_used INT,
  model TEXT
);

-- Indexes for common queries
CREATE INDEX idx_customers_telegram ON customers(telegram_chat_id);
CREATE INDEX idx_customers_agent ON customers(agent_id);
CREATE INDEX idx_customers_status ON customers(status);
CREATE INDEX idx_audit_customer_date ON audit_history(customer_id, run_at);
CREATE INDEX idx_usage_customer_date ON usage_log(customer_id, timestamp);
```

**Note:** No `customer_credentials` table. GSC/GA4 credentials live in per-agent workspace files (filesystem isolation > database encryption for this use case).

---

## 7. Cron Strategy

### Per-Customer Audit Crons

Each customer gets one cron job targeting their agent:

```json
{
  "name": "audit-cust-a1b2c3",
  "schedule": { "kind": "cron", "expr": "0 9 * * *", "tz": "UTC" },
  "sessionTarget": "isolated",
  "agentId": "cust-a1b2c3",
  "payload": {
    "kind": "agentTurn",
    "message": "Run your daily SEO audit per AGENTS.md instructions."
  },
  "delivery": {
    "mode": "announce",
    "channel": "telegram",
    "to": "123456789"
  }
}
```

### Staggering

Avoid all audits firing at 9:00 AM:

```typescript
function assignCronTime(customerIndex: number): string {
  // Spread across 24 hours in 15-min intervals
  // 96 slots per day (24 * 4)
  const slot = customerIndex % 96;
  const hour = Math.floor(slot / 4);
  const minute = (slot % 4) * 15;
  return `${minute} ${hour} * * *`;
}
```

### Gateway Cron Config

```json5
{ cron: { maxConcurrentRuns: 5 } }
```

At 5 concurrent, each audit ~3 min = 100 audits/hour capacity. 100 customers covered in <2 hours even without staggering.

### System Crons (not per-customer)

```
budget-reset:    "0 0 * * *" UTC     → Reset all tokens_used_today
health-check:    "*/10 * * * *"      → Check gateway + node health
usage-report:    "0 8 * * 1"         → Weekly usage digest to us
stale-audit:     "0 * * * *"         → Alert if any customer missed audit by >2h
```

---

## 8. Error Handling

| Failure | Detection | Response | Customer Notification |
|---------|-----------|----------|---------------------|
| GSC API 403 | seo-mcp exit code | Pause GSC checks, retry next audit | "Your GSC connection expired. Please reconnect: [link]" |
| GSC rate limit (1200 QPM) | 429 response | Exponential backoff, skip to next customer | None (transparent retry) |
| seo-mcp crash | Non-zero exit + no report | Retry once, mark audit as 'partial' | "Today's audit was incomplete. I'll retry tomorrow." |
| Anthropic API rate limit | 429 from LLM | Queue, backoff 30s, retry 3x | "I'm a bit busy right now, I'll get back to you shortly." |
| Anthropic API down | 5xx from LLM | Circuit breaker (5 min cooldown) | "I'm experiencing issues. Your audit will resume when service is restored." |
| Customer site down (5xx) | seo-mcp crawl failure | Skip audit, alert customer | "Your site returned errors during today's audit. Is it down?" |
| SQLite locked | SQLITE_BUSY | busy_timeout=5000 handles it | None (transparent) |
| Gateway crash | systemd auto-restart | Restart in 5s, sessions resume | Brief interruption, no notification needed |
| Budget exceeded | check-budget.sh | Suspend operations | "You've used your daily token budget. Resets at midnight UTC." |
| Disk full | df check in health cron | Alert us, pause audit storage | None until we fix it |

---

## 9. Monitoring & Alerting

### For Us (Saurabh + Pinchy)

| Metric | Check | Alert Threshold | Channel |
|--------|-------|-----------------|---------|
| Gateway health | `openclaw status` every 10 min | Not "running" | Telegram group |
| Audit success rate | Query audit_history | <90% success in 24h | Telegram group |
| Token burn rate | Sum usage_log daily | >2x expected for customer count | Telegram group |
| Disk usage | `df -h` every hour | >80% | Telegram group |
| Active customers | Count status='active' | Drop >10% in 24h | Telegram group |
| Revenue vs cost | Stripe MRR vs Anthropic bill | Margin <50% | Weekly digest |

### Health Check Script

```bash
#!/bin/bash
# Run every 10 minutes via system cron
GATEWAY=$(openclaw status 2>&1 | grep -c "running")
DISK_PCT=$(df -h / | tail -1 | awk '{print $5}' | tr -d '%')
ACTIVE=$(sqlite3 /root/seo-saas/data/customers.db "SELECT COUNT(*) FROM customers WHERE status='active'")
FAILED_24H=$(sqlite3 /root/seo-saas/data/customers.db "SELECT COUNT(*) FROM audit_history WHERE status='failed' AND run_at > datetime('now', '-24 hours')")

ALERT=""
[ "$GATEWAY" -eq 0 ] && ALERT="${ALERT}🔴 Gateway down! "
[ "$DISK_PCT" -gt 80 ] && ALERT="${ALERT}🟠 Disk at ${DISK_PCT}% "
[ "$FAILED_24H" -gt 5 ] && ALERT="${ALERT}🟠 ${FAILED_24H} failed audits in 24h "

if [ -n "$ALERT" ]; then
  # Alert via SaaS API → Telegram to our admin chat
  curl -s -X POST "http://localhost:3000/api/admin/alert" -d "{\"message\":\"$ALERT\"}"
fi
```

---

## 10. IndexNow Auto-Submit

### How It Works

After each daily audit:

1. **Detect new pages:** Compare current sitemap with last cached sitemap
2. **Filter:** Only pages not in previous sitemap (truly new)
3. **Submit:** Use seo-mcp's `indexnow_batch_submit` tool
4. **Report:** Tell customer "Submitted 5 new pages to search engines"

### Implementation

```bash
#!/bin/bash
# scripts/submit-indexnow.sh
SITE_URL="$1"
WORKSPACE_DIR="$(dirname $(dirname $(realpath $0)))"
SITEMAP_CACHE="$WORKSPACE_DIR/data/sitemap-last.txt"
SITEMAP_CURRENT="$WORKSPACE_DIR/data/sitemap-current.txt"

# Fetch current sitemap URLs
curl -s "${SITE_URL}/sitemap.xml" | grep -oP '<loc>\K[^<]+' | sort > "$SITEMAP_CURRENT"

# Diff with cached
if [ -f "$SITEMAP_CACHE" ]; then
  NEW_URLS=$(comm -13 "$SITEMAP_CACHE" "$SITEMAP_CURRENT")
  NEW_COUNT=$(echo "$NEW_URLS" | grep -c "http" || echo 0)
  
  if [ "$NEW_COUNT" -gt 0 ]; then
    echo "Found $NEW_COUNT new pages. Submitting to IndexNow..."
    # Use seo-mcp for actual submission
    echo "$NEW_URLS"
  else
    echo "No new pages since last check."
  fi
else
  echo "First run — caching sitemap. No submissions yet."
fi

# Update cache
cp "$SITEMAP_CURRENT" "$SITEMAP_CACHE"
```

---

## 11. Scaling Roadmap

| Phase | Customers | Infra | Config | Cost |
|-------|-----------|-------|--------|------|
| 1 (MVP) | 0-30 | cpx11 (2 vCPU, 2GB) | Single node, SQLite | $5/mo |
| 2 | 30-100 | CX33 (4 vCPU, 8GB) | Single node, `$include` configs | $7/mo |
| 3 | 100-300 | CX43 (8 vCPU, 16GB) | Single node, consider Postgres | $11/mo |
| 4 | 300-500 | Multi-node | Multi-gateway, load balancer | ~$30/mo |
| 5 | 500+ | Fly Machines | Per-customer VMs (enterprise only) | Variable |

### Migration Triggers

- **30 customers:** Upgrade node size, enable `$include`
- **100 customers:** Evaluate SQLite write contention, consider Postgres
- **200 customers:** Cron starvation likely — increase maxConcurrentRuns or add node
- **300 customers:** Multi-node required — SaaS routes customer → node

---

## 12. Security Model

### Tenant Isolation (Multi-Agent)

| Vector | Protection |
|--------|-----------|
| Conversation cross-read | ✅ Separate sessions per agent |
| Memory cross-read | ✅ Separate workspace per agent |
| Credential cross-read | ✅ Separate workspace files, chmod 600 |
| Skill contamination | ✅ Per-workspace skills |
| Prompt injection | ✅ Isolated context, deny dangerous tools |
| Agent escaping workspace | ⚠️ Enable sandbox at scale: `sandbox.mode: "all"` |

### Tool Restrictions Per Customer Agent

```json5
{
  tools: {
    allow: ["read", "write", "exec", "edit", "web_fetch", "web_search", "session_status"],
    deny: ["browser", "canvas", "nodes", "cron", "gateway", "message", "tts",
           "sessions_spawn", "sessions_send", "sessions_list", "sessions_history",
           "memory_search", "memory_get", "config.patch", "config.apply"]
  }
}
```

Customers' agents can: read/write their workspace, run scripts (seo-mcp), fetch web pages, search.
Customers' agents CANNOT: modify gateway, create crons, message other users, access other sessions, modify config.

### Credential Storage

- GSC/GA4 service account JSON: `workspace/config/gsc-credentials.json` (chmod 600)
- No database encryption needed — filesystem isolation is stronger
- Backup: Encrypted tarball to S3/R2 (Phase 2)
- Rotation: Customer re-authenticates via OAuth → SaaS overwrites file

---

## 13. Implementation Plan

### Week 1-2: Foundation
- [ ] SQLite schema + CRUD operations
- [ ] Workspace template (SOUL.md, AGENTS.md, skills, scripts)
- [ ] Provisioning function (create workspace + config.patch + cron)
- [ ] Deprovision function (remove workspace + config.patch + cron)
- [ ] Test: provision → message → audit → deprovision

### Week 3: Telegram + Onboarding
- [ ] Onboarding agent (default agent for new DMs)
- [ ] Stripe integration (payment link + webhook)
- [ ] Payment → provision flow end-to-end
- [ ] Budget check script + enforcement

### Week 4: Audit + IndexNow
- [ ] run-audit.sh (seo-mcp wrapper with error handling)
- [ ] submit-indexnow.sh (sitemap diff + submission)
- [ ] Audit history tracking in SQLite
- [ ] Weekly summary cron

### Week 5: Dashboard + Monitoring
- [ ] Customer dashboard (audit history, usage, settings)
- [ ] Health check system (monitoring + alerts)
- [ ] Admin dashboard (all customers, revenue, usage)

### Week 6: Testing + Polish
- [ ] 5 beta customers (Vijay's network)
- [ ] Load test: 30 agents on cpx11
- [ ] Error handling for all failure modes
- [ ] Documentation

---

## 14. Files to Create

```
projects/seo-agent-saas/
├── src/
│   ├── api/                        # SaaS control plane (Bun/Hono)
│   │   ├── server.ts               # Main API server
│   │   ├── routes/
│   │   │   ├── provision.ts        # POST /provision, /deprovision
│   │   │   ├── customers.ts        # CRUD
│   │   │   ├── usage.ts            # Token usage queries
│   │   │   ├── webhooks.ts         # Stripe webhooks
│   │   │   └── admin.ts            # Admin endpoints
│   │   └── middleware/
│   │       └── auth.ts             # API auth
│   ├── db/
│   │   ├── schema.sql              # SQLite schema
│   │   ├── db.ts                   # Database connection + helpers
│   │   └── queries.ts              # Customer CRUD queries
│   ├── provisioning/
│   │   ├── provision.ts            # Create workspace + config.patch
│   │   ├── deprovision.ts          # Cleanup
│   │   ├── config-patch.ts         # OpenClaw config.patch wrapper
│   │   └── cron.ts                 # Cron creation/deletion
│   └── monitoring/
│       ├── health-check.sh         # System health
│       └── budget-reset.sh         # Daily token reset
├── templates/                       # Per-customer workspace templates
│   ├── SOUL.md
│   ├── AGENTS.md.template
│   └── skills/
│       └── seo-agent/
│           ├── SKILL.md
│           └── scripts/
│               ├── run-audit.sh
│               ├── check-budget.sh
│               ├── submit-indexnow.sh
│               └── log-usage.sh
├── scripts/
│   ├── deploy-bot.sh               # Server deploy (existing)
│   └── setup-saas.sh               # Initialize SaaS on node
└── tests/
    ├── provision.test.ts
    ├── deprovision.test.ts
    ├── budget.test.ts
    └── e2e.test.ts
```

---

## 15. Open Questions (Resolved)

| # | Question | Answer | Source |
|---|----------|--------|--------|
| 1 | Does `openclaw agents add` require restart? | In-process restart via SIGUSR1 (~1-2s). Use `config.patch` for programmatic creation. | Kelp: OpenClaw gateway docs |
| 2 | Can OpenClaw route chat IDs to different agents? | YES — via `bindings` with `peer.kind: "dm"` matching | Kelp: Multi-agent docs |
| 3 | Can crons target specific agents? | YES — `agentId` field in cron job, or `--agent <id>` CLI | Kelp: Cron docs |
| 4 | How to pass per-customer credentials? | Per-agent workspace files + skill env injection | Kelp: Auth profiles docs |
| 5 | Single-agent vs multi-agent? | **Multi-agent** — isolation at architecture level | Both reviewers agree |
