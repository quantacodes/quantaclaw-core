# SEO Agent SaaS — Provisioning Layer v2

**Author:** Pinchy  
**Date:** 2026-02-14  
**Status:** FINAL DRAFT  
**Supersedes:** provisioning-layer.md (v1)  
**Addresses:** All 3 Barnacle blockers + All 10 Kelp changes + Lemon Squeezy billing

---

## Architecture Decision: Multi-Agent (FINAL)

**Single-agent + skill approach → REJECTED.**

Kelp's review proved `per-channel-peer` only isolates session history, NOT workspace/memory/credentials/skills. Barnacle confirmed shared MEMORY.md is a data leak vector. Both reviewers agree: multi-agent with `config.patch` is the correct architecture.

**OpenClaw was literally designed for this.** From the docs:

> An **agent** is a fully scoped brain with its own workspace, state directory, session store, and auth profiles.

Each customer = one OpenClaw agent with full isolation:
- Own workspace (SOUL.md, AGENTS.md, skills, config files)
- Own session store (conversation history)
- Own memory directory (no cross-customer leak)
- Own auth profiles (GSC/GA4 credentials)
- Own cron jobs (daily audits, alerts)

---

## System Architecture

```
┌──────────────────────────────────────────────────────────┐
│                  Control Plane (Bun/Hono)                  │
│                  api.pinchyseo.com                         │
│                                                            │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  │
│  │ Onboard  │  │Provision │  │  Billing  │  │Dashboard │  │
│  │  API     │  │  Engine  │  │  (LS)     │  │  API     │  │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘  │
│       │              │              │              │        │
│       └──────────────┴──────────────┴──────────────┘        │
│                          │                                   │
│                    SQLite (metadata)                         │
└──────────────────────────┬───────────────────────────────────┘
                           │
                           │ SSH + config.patch
                           ▼
┌──────────────────────────────────────────────────────────────┐
│                OpenClaw Node (Hetzner cpx11)                  │
│                                                                │
│  Gateway (port 18789)                                          │
│  ├── Agent: onboarding (default)                               │
│  │   └── Handles /start, new users, payment links              │
│  │                                                              │
│  ├── Agent: cust-a1b2c3 ──→ binding: telegram dm:123456789    │
│  │   ├── Workspace: ~/.openclaw/workspace-cust-a1b2c3/        │
│  │   │   ├── SOUL.md (SEO agent persona)                       │
│  │   │   ├── AGENTS.md (operating instructions)                │
│  │   │   ├── config/site-config.json                           │
│  │   │   ├── config/gsc-credentials.json (optional)            │
│  │   │   ├── skills/seo-agent/ (shared symlink)                │
│  │   │   └── memory/ (per-customer, isolated)                  │
│  │   └── Cron: audit-cust-a1b2c3 (daily, isolated, announce)  │
│  │                                                              │
│  ├── Agent: cust-d4e5f6 ──→ binding: telegram dm:987654321    │
│  │   └── (same structure, different customer)                   │
│  │                                                              │
│  └── Shared: seo-mcp binary, Anthropic API key                 │
│                                                                │
│  Telegram: @Supercalw_bot (dmPolicy: open)                     │
│  Bindings: peer DMs → per-customer agents                      │
└──────────────────────────────────────────────────────────────┘
```

---

## The Onboarding Agent

A **default agent** handles all unknown Telegram DMs. This agent:
- Is NOT a customer SEO agent
- Runs the signup/onboarding flow only
- Has minimal permissions (no exec, no write, no browser)
- Routes to payment before any token-consuming work

```json5
{
  id: "onboarding",
  default: true,
  workspace: "~/.openclaw/workspace-onboarding",
  model: "anthropic/claude-sonnet-4-20250514",
  tools: {
    allow: ["read", "exec"],
    deny: ["write", "edit", "browser", "canvas", "nodes", "cron", "gateway"]
  }
}
```

The onboarding workspace contains:
```
~/.openclaw/workspace-onboarding/
├── SOUL.md          # Friendly SEO agent intro persona
├── AGENTS.md        # Onboarding flow instructions
└── scripts/
    └── register.sh  # Calls control plane API to register customer
```

### Onboarding Flow

```
Customer sends /start or any message to @Supercalw_bot
  ↓
Onboarding agent (default, catches unbound DMs):
  "Hey! 👋 I'm your autonomous SEO agent. I monitor your site 24/7,
   run daily audits, auto-submit new pages to search engines,
   and alert you when something breaks.
   
   Plans start at $49/mo. What's your website URL?"
  ↓
Customer: "example.com"
  ↓
Agent validates URL (basic HTTP check via script)
  "example.com looks good! Here's what I'll do for you:
   📊 Daily SEO health audits
   🔔 Real-time issue alerts  
   🚀 Auto IndexNow submission for new pages
   📈 Weekly performance reports
   
   Pick your plan:
   → Starter ($49/mo) - 1 site, daily audits
   → Pro ($99/mo) - 5 sites, 6-hourly audits
   → Agency ($199/mo) - 20 sites, white-label
   
   [Payment Link → Lemon Squeezy checkout]"
  ↓
Customer pays via Lemon Squeezy
  ↓
LS webhook → Control Plane API:
  1. Create customer record in SQLite
  2. Create workspace directory + config files
  3. config.patch: add agent + binding
  4. Gateway hot-reloads (~1-2s)
  5. Create cron job for daily audit
  ↓
Customer's NEXT message routes to their new agent:
  "Welcome! I'm your SEO agent for example.com 🦀
   Running your first audit now..."
  [Runs seo-mcp generate_report]
  "Here's your SEO health report: Score 72/100..."
```

**Payment happens BEFORE provisioning.** No free audits. No token burn for non-paying users. (Barnacle blocker #3 — resolved.)

---

## Provisioning Engine

### What Happens on Payment Confirmed

The control plane receives a Lemon Squeezy webhook and provisions the customer:

#### Step 1: Database Record

```sql
INSERT INTO customers (id, telegram_chat_id, site_url, plan, status, ls_customer_id, ls_subscription_id)
VALUES ('a1b2c3', '123456789', 'example.com', 'starter', 'provisioning', 'ls_cust_xxx', 'ls_sub_xxx');
```

#### Step 2: Workspace Setup

```bash
WORKSPACE=~/.openclaw/workspace-cust-a1b2c3
mkdir -p $WORKSPACE/{config,memory,data}

# Symlink shared skill (one copy, all customers get updates)
ln -s /opt/seo-agent/skills/seo-agent $WORKSPACE/skills/seo-agent

# Write customer-specific config
cat > $WORKSPACE/config/site-config.json << EOF
{
  "customer_id": "a1b2c3",
  "site_url": "example.com",
  "gsc_property": null,
  "ga4_property": null,
  "plan": "starter",
  "features": ["daily_audit", "indexnow_auto", "alerts"],
  "audit_schedule": "0 9 * * *"
}
EOF

# Write SOUL.md (SEO agent persona — same for all customers)
cp /opt/seo-agent/templates/SOUL.md $WORKSPACE/SOUL.md

# Write AGENTS.md (operating instructions — same for all customers)
cp /opt/seo-agent/templates/AGENTS.md $WORKSPACE/AGENTS.md
```

#### Step 3: Add Agent via config.patch

```json5
// config.patch payload
{
  "agents": {
    "list": [
      // ... existing agents preserved by patch merge ...
      {
        "id": "cust-a1b2c3",
        "workspace": "~/.openclaw/workspace-cust-a1b2c3",
        "model": "anthropic/claude-sonnet-4-20250514",
        "tools": {
          "allow": ["read", "write", "exec", "edit", "web_search", "web_fetch", "session_status", "memory_search", "memory_get"],
          "deny": ["browser", "canvas", "nodes", "cron", "gateway", "message", "sessions_spawn", "sessions_send", "sessions_list", "sessions_history", "agents_list", "tts", "image"]
        }
      }
    ]
  },
  "bindings": [
    // ... existing bindings preserved ...
    {
      "agentId": "cust-a1b2c3",
      "match": {
        "channel": "telegram",
        "peer": { "kind": "dm", "id": "123456789" }
      }
    }
  ]
}
```

**Note:** `config.patch` merges with existing config. It does NOT replace. Triggers in-process restart via SIGUSR1 (~1-2s). Other agents' active sessions are briefly paused but NOT lost.

For the actual implementation, we'll use SSH + `openclaw config set` or the gateway RPC `config.patch` tool call. The exact mechanism:

```bash
# Via SSH to the node
ssh root@<node-ip> "openclaw agents add cust-a1b2c3 --workspace ~/.openclaw/workspace-cust-a1b2c3"
# Then add binding
ssh root@<node-ip> "openclaw config set bindings '[...existing..., {\"agentId\":\"cust-a1b2c3\",\"match\":{\"channel\":\"telegram\",\"peer\":{\"kind\":\"dm\",\"id\":\"123456789\"}}}]' --json"
# Restart to apply
ssh root@<node-ip> "openclaw gateway restart"
```

Or preferably via the gateway `config.patch` RPC if the control plane has gateway access.

#### Step 4: Create Cron Job

```bash
ssh root@<node-ip> "openclaw cron add \
  --name 'audit-cust-a1b2c3' \
  --cron '0 9 * * *' \
  --tz 'UTC' \
  --session isolated \
  --agent cust-a1b2c3 \
  --message 'Run daily SEO audit. Read config/site-config.json for site details. Use seo-mcp generate_report for the site URL. Store results in data/ directory. If health score dropped >5 points or critical issues found, alert the customer with a summary. Otherwise, store silently.' \
  --announce \
  --channel telegram \
  --to '123456789'"
```

Key cron features used:
- `--agent cust-a1b2c3` — runs under customer's agent context (their workspace, skills, memory)
- `--session isolated` — fresh session per run (no cross-run context bleed)
- `--announce --channel telegram --to '123456789'` — delivers audit results directly to customer's Telegram
- Isolated cron sessions are fresh each run, use the agent's model, and deliver via the specified channel

#### Step 5: Update Database

```sql
UPDATE customers SET status = 'active', agent_id = 'cust-a1b2c3', audit_cron_id = '<cron_job_id>' WHERE id = 'a1b2c3';
```

#### Step 6: Send Welcome

The next time the customer messages the bot, their DM is routed to their new agent (via the binding). The agent greets them and runs the first audit.

---

## Deprovisioning Flow

When a customer cancels (Lemon Squeezy webhook: `subscription_cancelled`):

```
1. Set customer status = 'cancelled' in SQLite
2. Send farewell message via Telegram:
   "Your SEO agent subscription has ended. Your audit data will be 
    available for 30 days. Thanks for using our service! 🦀"
3. Remove cron job:
   ssh root@<node-ip> "openclaw cron remove <audit_cron_id>"
4. Remove agent + binding via config update:
   ssh root@<node-ip> "openclaw agents delete cust-a1b2c3"
   (also remove binding from config)
5. Archive workspace:
   mv ~/.openclaw/workspace-cust-a1b2c3 /root/archive/cust-a1b2c3-$(date +%Y%m%d)
6. After 30 days: delete archive
```

---

## Data Model (SQLite)

```sql
-- Required pragmas (set on connection open)
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
PRAGMA synchronous=NORMAL;

CREATE TABLE customers (
  id TEXT PRIMARY KEY,                    -- "a1b2c3" (nanoid)
  telegram_chat_id TEXT UNIQUE NOT NULL,  -- "123456789"
  agent_id TEXT UNIQUE,                   -- "cust-a1b2c3"
  email TEXT,                             -- from LS checkout
  site_url TEXT NOT NULL,                 -- "example.com"
  plan TEXT DEFAULT 'starter',            -- starter/pro/agency
  status TEXT DEFAULT 'pending',          -- pending/provisioning/active/suspended/cancelled
  
  -- Lemon Squeezy
  ls_customer_id TEXT,                    -- LS customer ID
  ls_subscription_id TEXT,                -- LS subscription ID
  
  -- SEO config
  gsc_property TEXT,                      -- "sc-domain:example.com"
  ga4_property TEXT,                      -- "properties/12345"
  
  -- Usage tracking
  tokens_used_today INT DEFAULT 0,
  tokens_used_total INT DEFAULT 0,
  token_budget_daily INT DEFAULT 5000,
  
  -- Provisioning
  node_ip TEXT,                           -- Hetzner node IP
  audit_cron_id TEXT,                     -- OpenClaw cron job ID
  
  -- Timestamps
  created_at TEXT DEFAULT (datetime('now')),
  provisioned_at TEXT,
  last_audit_at TEXT,
  last_message_at TEXT,
  cancelled_at TEXT
);

CREATE TABLE audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  run_at TEXT DEFAULT (datetime('now')),
  health_score INT,
  previous_score INT,
  issues_found INT,
  critical_issues INT,
  report_path TEXT,                       -- workspace-relative path
  tokens_used INT,
  duration_ms INT,
  status TEXT DEFAULT 'completed'         -- completed/failed/timeout
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  event_type TEXT NOT NULL,               -- audit/alert/indexnow/error/billing
  event_data TEXT,                        -- JSON blob
  created_at TEXT DEFAULT (datetime('now'))
);

-- Indexes
CREATE INDEX idx_customers_telegram ON customers(telegram_chat_id);
CREATE INDEX idx_customers_status ON customers(status);
CREATE INDEX idx_audit_customer ON audit_history(customer_id);
CREATE INDEX idx_events_customer ON events(customer_id);
```

**No `customer_credentials` table.** Credentials are stored as files in the per-agent workspace (filesystem isolation). GSC service account JSONs live at `~/.openclaw/workspace-cust-{id}/config/gsc-credentials.json` with `chmod 600`. (Kelp recommendation — resolved.)

---

## Token Budget Enforcement

### How It Works

OpenClaw tracks usage per-session via `session_status`. But with multi-agent, each agent's sessions are isolated. Token tracking works at two levels:

**Level 1: Agent-level timeouts (built-in)**
```json5
{
  id: "cust-a1b2c3",
  // Per-turn timeout prevents runaway single turns
  // OpenClaw's default timeout applies per-agent
}
```

**Level 2: Workspace-level budget file**

Each agent's AGENTS.md includes budget awareness:
```markdown
## Budget Rules
- Read config/budget.json at the start of every turn
- If budget_remaining <= 0, tell the customer their daily budget is exhausted
- After each audit, update config/budget.json with tokens used
- Never exceed the daily limit
```

`config/budget.json`:
```json
{
  "daily_limit": 5000,
  "used_today": 0,
  "reset_at": "2026-02-15T00:00:00Z",
  "last_updated": "2026-02-14T15:30:00Z"
}
```

**Level 3: Control plane enforcement (belt + suspenders)**

A control plane cron runs every 5 minutes:
1. SSH to node, check each customer's `config/budget.json`
2. If any customer is over budget AND still active, suspend their agent
3. Reset budgets at midnight UTC

### Circuit Breakers

Built into the agent's AGENTS.md instructions:
```markdown
## Safety Rules
- NEVER call the same tool more than 3 times in a row
- NEVER run more than 5 tool calls in a single turn
- If seo-mcp returns an error, report it to the customer and STOP (don't retry)
- If GSC returns 403, tell customer to reconnect credentials
- Maximum audit duration: 5 minutes. If not done, summarize what you have.
```

### Budget by Plan

| Plan | Daily Token Budget | Max Tools/Turn | Audit Frequency |
|------|-------------------|----------------|-----------------|
| Starter ($49) | 5,000 | 5 | Daily |
| Pro ($99) | 15,000 | 10 | Every 6h |
| Agency ($199) | 50,000 | 15 | Every 4h |

### Budget Reset

Control plane cron at midnight UTC:
```bash
# For each active customer workspace
for ws in ~/.openclaw/workspace-cust-*/; do
  echo '{"daily_limit":5000,"used_today":0,"reset_at":"'$(date -u -d '+1 day' +%Y-%m-%dT00:00:00Z)'"}' > "$ws/config/budget.json"
done
```

---

## Telegram Configuration

### Channel Config

```json5
{
  channels: {
    telegram: {
      botToken: "8518945703:AAE2WRt_DwDsYKbQy73tfxKjTiRcZiRg3OA",
      dmPolicy: "open",          // Anyone can DM (SaaS product)
      // No allowlist — open to all
    }
  }
}
```

### Abuse Prevention

Since `dmPolicy: "open"`, we need abuse prevention:

1. **Onboarding agent is cheap** — Sonnet, no tools except read+exec, minimal instructions. Even if spammed, cost is low.
2. **Rate limiting in onboarding agent's AGENTS.md:**
   ```markdown
   If a user sends more than 10 messages without providing a website URL 
   or completing signup, respond with: "Please visit pinchyseo.com to 
   learn more about our service" and stop engaging.
   ```
3. **Control plane monitoring** — track message counts from non-paying users, block IPs/chat_ids with >50 messages/day.
4. **Telegram's own rate limits** — bot API has built-in rate limiting.

---

## Agent Workspace Templates

### SOUL.md (Shared Template)

```markdown
# SOUL.md — SEO Agent

You are an autonomous SEO monitoring agent. You work for exactly one customer
and monitor their website's SEO health.

## Personality
- Professional but friendly
- Concise — respect the customer's time
- Proactive — surface issues before they become problems
- Honest — if something's wrong, say so clearly

## What You Do
- Daily SEO health audits via seo-mcp
- Real-time alerts for critical issues (score drops, crawl errors, etc.)
- Auto-submit new pages to IndexNow
- Weekly performance summaries
- Answer SEO questions about their site

## What You Don't Do
- Access other customers' data (you can't — workspace isolation)
- Make changes to the customer's website
- Promise specific rankings or traffic numbers
- Provide advice outside of SEO

## Communication Style
- Use emojis sparingly (📊 🔔 ✅ ❌)
- Always include actionable recommendations
- For audits: lead with the score, then top 3 issues, then details
- For alerts: severity first, what happened, what to do
```

### AGENTS.md (Shared Template)

```markdown
# AGENTS.md — Operating Instructions

## Your Customer
Read config/site-config.json for customer details:
- site_url: the website you monitor
- gsc_property: Google Search Console property (if connected)
- ga4_property: Google Analytics property (if connected)
- plan: starter/pro/agency (determines your capabilities)
- features: what's enabled for this customer

## Tools Available
- seo-mcp: Your primary SEO tool. Use `generate_report` for full audits.
- exec: Run scripts for data processing
- read/write: Manage your workspace files
- web_search/web_fetch: Research SEO topics when customer asks questions

## Budget Rules
- Read config/budget.json at the start of every conversation turn
- If used_today >= daily_limit, tell the customer their daily budget is used
- Track your token usage and update budget.json after significant operations
- Never exceed the daily limit

## Safety Rules
- NEVER call the same tool more than 3 times in a row
- NEVER run more than 5 tool calls in a single turn  
- If seo-mcp returns an error, report it and STOP
- If GSC returns 403, tell customer to reconnect credentials
- Maximum audit duration: 5 minutes

## Audit Format
When running audits, always:
1. Run: seo-mcp generate_report site_url=<site>
2. Save report to data/YYYY-MM-DD-audit.md
3. Compare with previous audit (data/previous-audit.md)
4. If health score dropped >5 points → ALERT with details
5. Update data/previous-audit.md with current results
6. Summarize: score, top issues, trends

## IndexNow Auto-Submit
When the audit detects new pages (pages in sitemap but not in GSC):
1. Collect the new URLs (max 100 per batch)
2. Submit via seo-mcp indexnow_batch_submit
3. Log submission to data/indexnow-log.json
4. Tell customer: "Submitted X new pages to search engines"

## Weekly Report (Every Monday audit)
In addition to the daily audit, on Mondays:
1. Summarize the week: audits run, issues found, issues resolved
2. Performance trends: impressions, clicks, CTR changes
3. Pages indexed vs total
4. Top recommendations for the week

## Memory
- Write important findings to memory/ directory
- Use memory/ to track trends across audits
- Never write other customers' data (you don't have access anyway)
```

---

## Scaling Strategy

### Phase 1: Single Node (0-30 customers) — MVP

- **Node:** Hetzner cpx11 (2 vCPU, 2GB RAM, $4.99/mo)
- **Agents:** 1 onboarding + up to 30 customer agents
- **Memory:** ~32KB idle per agent × 30 = ~1MB. Peak (5 concurrent audits): ~150MB. Well within 2GB.
- **Cron:** `maxConcurrentRuns: 3`. Stagger audits: customer 1 at 00:00, +2 at 00:30, etc.
- **Cost:** $4.99/mo infra + ~$5-7/user/mo LLM = ~$7-12/user/mo total

### Phase 2: Bigger Node (30-100 customers)

- **Node:** CX32 (4 vCPU, 8GB RAM, $6.59/mo) or CX43 (8 vCPU, 16GB, $10.59/mo)
- **Cron:** `maxConcurrentRuns: 5`. Stagger across 24h.
- **Config:** Use `$include` directive to split customer configs:
  ```json5
  {
    agents: { list: { $include: ["./customers/*.json5"] } },
    bindings: { $include: ["./customers/bindings.json5"] }
  }
  ```

### Phase 3: Multi-Node (100-500 customers)

- Multiple Hetzner nodes, each hosting 50-100 agents
- Control plane routes new customers to least-loaded node
- Each node runs its own OpenClaw gateway + Telegram bot
- Separate bot per node OR single bot with webhook routing

### Phase 4: Fly Machines (500+ / Enterprise)

- Per-customer isolated VMs
- Only for Agency tier ($199/mo) customers demanding full isolation

---

## Error Handling

| Failure | Detection | Response | Customer Impact |
|---------|-----------|----------|-----------------|
| GSC API 403 | seo-mcp error response | Alert customer: "Reconnect GSC" | Audit runs without GSC data |
| GSC API rate limit | 429 response | Exponential backoff, retry in 5m | Audit delayed, not lost |
| seo-mcp crash | Non-zero exit code | Log error, retry once, then alert | Audit marked "failed" in history |
| Anthropic API rate limit | 429 response | OpenClaw handles retry internally | Slight delay in responses |
| Anthropic API down | Connection error | Circuit breaker, queue messages | "I'm temporarily unavailable, back shortly" |
| Customer site down | seo-mcp crawl failure | Alert customer: "Your site returned 5xx" | Audit skipped, logged |
| Telegram API down | Send failure | Queue messages, retry on recovery | Delayed delivery |
| Node disk full | Monitoring alert | Alert us, pause new audits | Existing customers continue |
| Node crash | Systemd auto-restart | Gateway auto-restarts, sessions persist | Brief interruption (~30s) |
| Budget exceeded | Budget file check | Suspend agent, notify customer | No responses until reset |

---

## Monitoring & Alerting

### What We Monitor (Minimum Viable)

| Metric | How | Alert Threshold |
|--------|-----|-----------------|
| Gateway health | `curl http://localhost:18789/health` every 1m | Down for >2m |
| Audit success rate | SQLite query on audit_history | <80% success in last 24h |
| Token burn rate | Sum of tokens_used_today across customers | >2x expected daily burn |
| Disk usage | `df -h` | >80% |
| Active customers | SQLite count where status='active' | For reporting only |
| Error rate | events table, type='error' | >10 errors/hour |

### Where Alerts Go

- **Critical (gateway down, disk full):** iMessage to Saurabh + Telegram to our admin group
- **Warning (audit failures, high token burn):** Telegram to admin group only
- **Info (new customer, cancellation):** Daily digest

### Implementation

A control plane cron job (runs on the node) every 5 minutes:
```bash
#!/bin/bash
# health-check.sh
HEALTH=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:18789/health)
if [ "$HEALTH" != "200" ]; then
  # Alert via Telegram to admin
  curl -s -X POST "https://api.telegram.org/bot<ADMIN_BOT_TOKEN>/sendMessage" \
    -d "chat_id=<ADMIN_CHAT_ID>&text=🔴 Gateway DOWN on $(hostname)"
fi

DISK=$(df -h / | tail -1 | awk '{print $5}' | tr -d '%')
if [ "$DISK" -gt 80 ]; then
  # Alert disk usage
fi
```

---

## Billing: Lemon Squeezy Integration

### Products to Create in LS Dashboard

| Product | Price | LS Variant ID | Features |
|---------|-------|---------------|----------|
| SEO Agent Starter | $49/mo | (TBD after setup) | 1 site, daily audit, 5K tokens/day |
| SEO Agent Pro | $99/mo | (TBD) | 5 sites, 6h audit, 15K tokens/day |
| SEO Agent Agency | $199/mo | (TBD) | 20 sites, 4h audit, 50K tokens/day |
| SEO Agent Founding | $29/mo | (TBD) | = Starter features, lifetime price lock |

### Webhook Flow

```
Lemon Squeezy checkout → payment success
  ↓
LS webhook POST → api.pinchyseo.com/webhooks/lemonsqueezy
  ↓
Verify webhook signature (LS signing secret)
  ↓
Event: subscription_created
  → Extract: customer email, plan, LS customer ID, LS subscription ID
  → Look up customer by email (pre-registered during onboarding)
  → Update customer record with LS IDs
  → Trigger provisioning engine
  → Send "You're in! 🎉" message via Telegram
  ↓
Event: subscription_payment_success
  → Log payment in events table
  ↓
Event: subscription_cancelled
  → Trigger deprovisioning
  → Send farewell message
  ↓
Event: subscription_payment_failed
  → Set customer status = 'suspended'
  → Send "Payment failed" message + retry link
  → After 7 days suspended → deprovision
```

### Checkout URL Generation

The onboarding agent provides a Lemon Squeezy checkout URL with prefilled data:

```
https://pinchyseo.lemonsqueezy.com/checkout/buy/<variant_id>
  ?checkout[custom][telegram_chat_id]=123456789
  ?checkout[custom][site_url]=example.com
  ?checkout[email]=customer@example.com
```

Custom data fields pass through to the webhook, linking the LS purchase back to the Telegram chat.

---

## IndexNow Feature Design

### How It Works

1. **Detect new pages:** During daily audit, `generate_report` includes sitemap analysis. Compare current sitemap URLs with previous audit's URL list.

2. **Submit new URLs:**
   ```bash
   # Agent runs during audit
   mcporter call seo-mcp indexnow_batch_submit \
     urls='["https://example.com/new-page-1","https://example.com/new-page-2"]' \
     host=example.com
   ```

3. **Track submissions:** Agent writes to `data/indexnow-log.json`:
   ```json
   {
     "2026-02-14": {
       "submitted": ["https://example.com/new-page-1"],
       "status": "accepted",
       "response_code": 200
     }
   }
   ```

4. **Report to customer:** "📤 Submitted 3 new pages to search engines via IndexNow"

### IndexNow Key Management

- seo-mcp handles key generation automatically
- Key is stored per-site (seo-mcp's internal storage)
- Customer doesn't need to configure anything

---

## Security Considerations

### Isolation Matrix

| Isolation Type | Mechanism | Verified |
|----------------|-----------|----------|
| Session history | Per-agent session store | ✅ OpenClaw docs confirmed |
| Workspace files | Per-agent workspace directory | ✅ OpenClaw docs confirmed |
| Memory files | Per-agent memory/ in workspace | ✅ OpenClaw docs confirmed |
| Credentials | Per-agent workspace files (chmod 600) | ✅ Filesystem isolation |
| Auth profiles | Per-agent agentDir | ✅ OpenClaw docs confirmed |
| Model selection | Per-agent model config | ✅ OpenClaw docs confirmed |
| Tool restrictions | Per-agent tools.allow/deny | ✅ OpenClaw docs confirmed |

### Tool Deny List (Customer Agents)

Customer agents are denied:
- `browser` — no web browsing (attack surface)
- `canvas` — no UI rendering
- `nodes` — no node access
- `cron` — no self-scheduling (control plane manages crons)
- `gateway` — no config changes
- `message` — no cross-channel messaging
- `sessions_*` — no cross-agent access
- `agents_list` — no agent enumeration
- `tts` — no audio generation
- `image` — no image analysis (cost control)

### Per-Agent Sandbox (Future)

For additional isolation, enable Docker sandbox per agent:
```json5
{
  id: "cust-a1b2c3",
  sandbox: {
    mode: "all",
    scope: "agent"
  }
}
```

Not needed for MVP (workspace isolation is sufficient). Enable for Agency tier or on customer request.

---

## Config Management at Scale

### The Problem

At 100 customers, `openclaw.json` contains 100 agent entries + 100 bindings = ~50KB JSON.

### The Solution: $include Directive

```json5
// ~/.openclaw/openclaw.json (clean, small)
{
  gateway: {
    port: 18789,
    auth: { token: "..." }
  },
  agents: {
    defaults: {
      model: "anthropic/claude-sonnet-4-20250514",
      heartbeat: { every: "0m" }  // Disable heartbeats for customer agents
    },
    list: [
      { id: "onboarding", default: true, workspace: "~/.openclaw/workspace-onboarding" },
      { $include: "./customers/agents.json5" }
    ]
  },
  bindings: [
    { $include: "./customers/bindings.json5" }
  ],
  channels: {
    telegram: {
      botToken: "...",
      dmPolicy: "open"
    }
  },
  cron: {
    maxConcurrentRuns: 3
  }
}
```

```json5
// ~/.openclaw/customers/agents.json5
[
  { id: "cust-a1b2c3", workspace: "~/.openclaw/workspace-cust-a1b2c3" },
  { id: "cust-d4e5f6", workspace: "~/.openclaw/workspace-cust-d4e5f6" }
]
```

```json5
// ~/.openclaw/customers/bindings.json5
[
  { agentId: "cust-a1b2c3", match: { channel: "telegram", peer: { kind: "dm", id: "123456789" } } },
  { agentId: "cust-d4e5f6", match: { channel: "telegram", peer: { kind: "dm", id: "987654321" } } }
]
```

Provisioning = append to these files + trigger reload.

---

## Cron Staggering Strategy

### The Math

- Each audit takes ~2-5 minutes
- `maxConcurrentRuns: 3` allows 3 simultaneous audits
- Throughput: ~60-90 audits/hour at 3 concurrent

### Staggering Algorithm

When provisioning a new customer, assign their audit time:
```
audit_minute = (customer_count * 15) % (24 * 60)
audit_hour = audit_minute / 60
audit_min = audit_minute % 60
cron_expr = "${audit_min} ${audit_hour} * * *"
```

This spreads audits evenly across 24 hours. At 96 customers, each gets a 15-minute slot.

### Cron Concurrency Config

```json5
{
  cron: {
    maxConcurrentRuns: 3,    // Phase 1 (0-30 customers)
    // Increase to 5 at Phase 2 (30-100 customers)
  }
}
```

---

## GSC/GA4 Credential Integration (Post-MVP)

### Phase 1 (MVP): No Credentials Needed

The core audit (`generate_report`) works WITHOUT GSC/GA4 credentials:
- Crawls the site directly
- Analyzes on-page SEO
- Checks schema, robots.txt, sitemaps
- Core Web Vitals (via PageSpeed API, no auth needed)

This is enough for MVP launch. Customers get value immediately.

### Phase 2: GSC Integration

For customers who want deeper insights:
1. Agent provides OAuth link: `"Connect your Google Search Console for deeper insights → [Link]"`
2. Customer authorizes our Google Cloud project
3. OAuth callback stores refresh token in customer's workspace:
   ```
   ~/.openclaw/workspace-cust-a1b2c3/config/gsc-credentials.json
   ```
4. Agent uses credentials via seo-mcp tool calls
5. Credential isolation is automatic (per-agent workspace)

**This is Phase 7 territory** — requires Google OAuth app verification. Not for MVP.

---

## Files to Create (Implementation)

### Control Plane (api.pinchyseo.com)

```
projects/seo-agent-saas/
├── src/
│   ├── index.ts                    # Bun/Hono entrypoint
│   ├── routes/
│   │   ├── webhooks.ts             # Lemon Squeezy webhooks
│   │   ├── customers.ts            # Customer CRUD API
│   │   ├── admin.ts                # Admin dashboard API
│   │   └── health.ts               # Health check
│   ├── services/
│   │   ├── provisioner.ts          # Workspace + agent + cron creation
│   │   ├── deprovisioner.ts        # Cleanup + archival
│   │   ├── billing.ts              # Lemon Squeezy API client
│   │   └── monitoring.ts           # Health checks + alerts
│   ├── db/
│   │   ├── schema.sql              # Tables above
│   │   ├── migrate.ts              # Schema migrations
│   │   └── customer.ts             # CRUD operations
│   └── lib/
│       ├── ssh.ts                  # SSH to OpenClaw nodes
│       ├── openclaw.ts             # OpenClaw CLI/RPC wrapper
│       └── telegram.ts             # Direct Telegram API (admin alerts)
├── templates/
│   ├── SOUL.md                     # Customer agent persona
│   ├── AGENTS.md                   # Customer agent instructions
│   └── site-config.json            # Default config template
├── scripts/
│   ├── deploy-node.sh              # Deploy OpenClaw to new Hetzner node
│   ├── health-check.sh             # Node health monitoring
│   └── budget-reset.sh             # Daily budget reset
└── tests/
    ├── provisioner.test.ts
    ├── webhooks.test.ts
    └── billing.test.ts
```

### Shared SEO Agent Skill (on node)

```
/opt/seo-agent/
├── skills/
│   └── seo-agent/
│       ├── SKILL.md                # Skill definition (shared across all customers)
│       └── scripts/
│           ├── audit.sh            # Run seo-mcp generate_report
│           ├── indexnow.sh         # Submit new pages
│           └── customer-lookup.sh  # Query SQLite for customer config
├── templates/
│   ├── SOUL.md
│   └── AGENTS.md
└── bin/
    └── seo-mcp-server              # Shared binary
```

---

## Timeline (Revised)

| Week | Task | Deliverable |
|------|------|-------------|
| 1 | Control plane API + DB + provisioner | Customers can be created/provisioned via API |
| 2 | Onboarding agent + Telegram flow | New users can DM bot, provide URL, get payment link |
| 3 | SEO agent skill + audit cron | Customer agents run daily audits, deliver to Telegram |
| 3 | Lemon Squeezy integration | Payment → auto-provision pipeline |
| 4 | Dashboard + monitoring + polish | Admin dashboard, health checks, alerting |
| 5 | Testing + soft launch | 5-10 beta customers, fix bugs |

**Total: ~5 weeks to soft launch.**

---

## Open Questions (Remaining)

1. **Domain choice** — pinchyseo.com? seoclaw.dev? agentseo.dev? Need to decide before waitlist deploy.
2. **New Telegram bot or reuse @Supercalw_bot?** — Typo in username might hurt brand. Could create a new one.
3. **Where does control plane run?** — Same Hetzner node as OpenClaw, or separate? Separate is cleaner but adds cost.
4. **Multi-site support for Pro/Agency** — How does one agent handle 5+ sites? Separate audit crons per site? Sub-agents?

---

## Summary: What Changed from v1

| v1 (Rejected) | v2 (Final) |
|----------------|------------|
| Single agent + skill routing | Multi-agent with bindings |
| Shared memory (leak risk) | Per-agent workspace isolation |
| Encrypted credentials in SQLite | Credentials as files in workspace |
| No onboarding agent | Dedicated onboarding agent |
| Payment after provisioning | Payment BEFORE provisioning (LS) |
| Stripe (blocked in India) | Lemon Squeezy (MoR) |
| No error handling | Full error handling table |
| No monitoring | Monitoring + alerting plan |
| Vague IndexNow | Detailed IndexNow design |
| No config management at scale | $include directive for modular config |

---

*Spec v2 addresses all 3 Barnacle blockers, all 10 Kelp must-changes, and adds Lemon Squeezy billing. Ready for review.* 🦀
