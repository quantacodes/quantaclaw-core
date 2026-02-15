# SEO Agent SaaS — Provisioning Layer Design

**Author:** Pinchy  
**Date:** 2026-02-14  
**Status:** DRAFT — Awaiting Kelp + Barnacle review  
**Addresses:** Barnacle's blocking issues B1, B2, B4, B5 from architecture review

---

## Problem Statement

We need to dynamically provision SEO agents for paying customers. Each customer gets:
- Their own Telegram bot conversation (isolated)
- Their own site config (domains, GSC/GA4 credentials)
- Their own scheduled audits (crons)
- Their own token budget + circuit breakers
- Their own memory/history (isolated from other customers)

OpenClaw supports static agent creation via `openclaw agents add`, but has no runtime API for dynamic provisioning. We need a **provisioning layer** that sits between our SaaS backend and OpenClaw.

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    SaaS Backend                      │
│  (Bun/Hono API — api.seomcp.dev or new domain)     │
│                                                      │
│  POST /api/customers → create customer record        │
│  POST /api/customers/:id/provision → provision agent │
│  DELETE /api/customers/:id → deprovision agent       │
│  GET /api/customers/:id/usage → token usage          │
└──────────────────────┬──────────────────────────────┘
                       │
                       │ SSH / API
                       ▼
┌─────────────────────────────────────────────────────┐
│              OpenClaw Node (Hetzner cpx11)           │
│                                                      │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐ │
│  │  Agent: c1   │  │  Agent: c2   │  │  Agent: c3   │ │
│  │  Site: x.com │  │  Site: y.io  │  │  Site: z.dev │ │
│  │  Cron: daily │  │  Cron: 6h    │  │  Cron: daily │ │
│  │  Budget: 5k  │  │  Budget: 10k │  │  Budget: 5k  │ │
│  └─────────────┘  └─────────────┘  └─────────────┘ │
│                                                      │
│  Gateway (port 18789) — single Telegram bot token    │
│  Shared seo-mcp binary                              │
│  Shared Anthropic API key                           │
└─────────────────────────────────────────────────────┘
```

---

## Design Decision: One Bot vs Bot-Per-Customer

### Option A: Single Telegram Bot (MVP ✅)
- One bot (@SuperclawBot or similar)
- All customers DM the same bot
- `dmScope: "per-channel-peer"` isolates conversations
- Agent routing: Telegram chat ID → customer → agent config
- **Pro:** Simple. One bot token. One gateway.
- **Con:** No custom bot branding. Shared bot name.

### Option B: Bot-Per-Customer (Future)
- Each customer gets their own @TheirSEOBot
- Requires BotFather API + separate token per customer
- Each token = separate Telegram channel config in OpenClaw
- **Pro:** White-label. Professional.
- **Con:** Complex. Token management. Multiple channel configs.

**Decision: Option A for MVP.** Option B for Agency tier ($199/mo) later.

---

## Provisioning Flow

### Step 1: Customer Signup
```
Customer → Telegram /start → Bot asks for site URL
→ Bot generates unique customer ID
→ Stores: { customer_id, telegram_chat_id, site_url, plan }
```

### Step 2: Agent Provisioning (automated, <30s)
```
1. Generate agent config:
   - agent_id: "cust-{customer_id}" (e.g., "cust-a1b2c3")
   - workspace: /root/workspace/customers/{customer_id}/
   - memory dir: /root/.openclaw/agents/cust-{id}/

2. Create agent via CLI:
   $ openclaw agents add cust-a1b2c3 \
       --model anthropic/claude-sonnet-4-20250514 \
       --workspace /root/workspace/customers/a1b2c3/

3. Write customer config to workspace:
   /root/workspace/customers/a1b2c3/config.json:
   {
     "site_url": "example.com",
     "gsc_property": "sc-domain:example.com",
     "ga4_property": null,
     "features": ["daily_audit", "indexnow_auto", "alerts"],
     "token_budget_daily": 5000,
     "audit_schedule": "0 9 * * *"
   }

4. Create cron job via OpenClaw cron API:
   {
     "name": "audit-cust-a1b2c3",
     "schedule": { "kind": "cron", "expr": "0 9 * * *", "tz": "UTC" },
     "payload": {
       "kind": "agentTurn",
       "message": "Run daily SEO audit for this customer's site. Read config.json for site details. Use seo-mcp generate_report. Store results. Alert customer of critical issues via Telegram."
     },
     "sessionTarget": "isolated"
   }

5. Map Telegram chat → agent:
   Store mapping: { telegram_chat_id → agent_id }
   OpenClaw routes messages from chat_id to correct agent session
```

### Step 3: Customer Onboarding (Telegram conversation)
```
Bot: "Welcome! I'm your SEO agent 🦀. What's your website URL?"
User: "example.com"
Bot: "Got it! I'll start monitoring example.com. Here's what I'll do:
      📊 Daily SEO audit (9 AM UTC)
      🔔 Alerts for critical issues
      📈 Weekly performance reports
      
      Want to connect Google Search Console for deeper insights? 
      → [Connect GSC] (OAuth link)"
User: clicks OAuth
Bot: "GSC connected! Running your first audit now..."
[Agent runs seo-mcp generate_report site_url=example.com]
Bot: "Here's your SEO health report: Score 72/100..."
```

---

## Customer ↔ Agent Mapping

### Data Model (SQLite on the node)

```sql
CREATE TABLE customers (
  id TEXT PRIMARY KEY,           -- "a1b2c3"
  telegram_chat_id TEXT UNIQUE,  -- "123456789"
  agent_id TEXT UNIQUE,          -- "cust-a1b2c3"
  site_url TEXT NOT NULL,        -- "example.com"
  gsc_property TEXT,             -- "sc-domain:example.com"
  ga4_property TEXT,             -- "properties/12345"
  plan TEXT DEFAULT 'starter',   -- starter/pro/agency
  token_budget_daily INT DEFAULT 5000,
  tokens_used_today INT DEFAULT 0,
  tokens_used_total INT DEFAULT 0,
  status TEXT DEFAULT 'active',  -- active/suspended/cancelled
  created_at TEXT DEFAULT (datetime('now')),
  audit_cron_id TEXT,            -- OpenClaw cron job ID
  last_audit_at TEXT,
  last_alert_at TEXT
);

CREATE TABLE audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT REFERENCES customers(id),
  run_at TEXT DEFAULT (datetime('now')),
  health_score INT,
  issues_found INT,
  critical_issues INT,
  report_path TEXT,              -- path to full report
  tokens_used INT
);

CREATE TABLE customer_credentials (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id),
  gsc_credentials_enc TEXT,     -- AES-256 encrypted JSON
  ga4_credentials_enc TEXT,     -- AES-256 encrypted JSON
  encryption_key_id TEXT        -- for key rotation
);
```

### Message Routing

When a Telegram message arrives:
```
1. Extract telegram_chat_id from message
2. Look up customer by telegram_chat_id
3. If found → route to agent session "cust-{customer_id}"
4. If not found → run onboarding flow (new customer)
```

**Implementation:** OpenClaw's `dmScope: "per-channel-peer"` already creates per-chat sessions. We add a middleware/skill that:
- On first message: runs onboarding
- On subsequent messages: loads customer config, routes to correct context

---

## Token Budget + Circuit Breakers

### Per-Customer Limits

| Plan | Daily Token Budget | Max Concurrent | Audit Frequency |
|------|-------------------|----------------|-----------------|
| Starter ($49) | 5,000 tokens | 1 | Daily |
| Pro ($99) | 15,000 tokens | 2 | Every 6h |
| Agency ($199) | 50,000 tokens | 5 | Every 4h |

### Circuit Breaker Logic

```
Before each LLM call:
1. Check tokens_used_today vs token_budget_daily
2. If over budget → suspend agent, notify customer
3. If tool called >5x same tool in sequence → break loop
4. If single turn >2000 tokens → warn, >5000 → hard stop
5. Log all usage to audit_history
```

**Implementation:** Custom OpenClaw skill that wraps all agent actions:
```
SKILL: seo-agent-guardrails
- Pre-check: budget remaining? circuit breaker status?
- Post-check: log tokens used, update counters
- Alert: if budget >80%, warn customer. If 100%, suspend.
```

### Budget Reset
- Daily at midnight UTC
- Cron job: reset `tokens_used_today = 0` for all active customers

---

## Deprovision Flow

When customer cancels:
```
1. Set status = 'cancelled'
2. Remove cron job: DELETE /api/cron/{audit_cron_id}
3. Remove agent: openclaw agents delete cust-{id}
4. Archive workspace: mv /root/workspace/customers/{id} → /root/archive/
5. Keep data 30 days, then delete
6. Send goodbye message on Telegram
```

---

## Scaling Strategy

### Phase 1: Single Node (0-30 customers)
- One cpx11 (2 vCPU, 2GB) handles 30 customers
- Stagger audits across hours
- Cost: $5/mo infra

### Phase 2: Bigger Node (30-100 customers)
- Upgrade to CX33 (4 vCPU, 8GB) — $6.59/mo
- Or CX43 (8 vCPU, 16GB) — $10.59/mo for 100+ agents
- Still single node, vertical scaling

### Phase 3: Multi-Node (100-500 customers)
- Multiple Hetzner nodes
- SaaS backend routes customer → node
- Each node runs 50-100 agents
- Load balancer for API, direct Telegram per node

### Phase 4: Fly Machines (500+ enterprise)
- Per-customer isolated VMs
- Only for Agency tier customers who demand it

---

## Open Questions

1. **Agent creation at runtime:** Does `openclaw agents add` require gateway restart? If yes, we need a workaround (config patch + restart, which causes brief downtime for all agents on that node).

2. **Telegram routing:** Can OpenClaw route different chat IDs to different agent configs? Or does `per-channel-peer` just create separate sessions under the SAME agent? If same agent, all customers share the same SOUL/skills/tools — need per-session config loading.

3. **Cron isolation:** Can cron jobs target specific agent sessions? The cron API has `sessionTarget: "isolated"` but does it support targeting a specific agent ID?

4. **Credential passing:** How does the agent pass customer-specific GSC credentials to seo-mcp at runtime? Environment variables won't work (shared process). Need per-invocation credential injection.

5. **Skill-based approach:** Instead of multi-agent, could we use a SINGLE agent with a skill that loads customer config based on Telegram chat ID? This avoids the multi-agent complexity entirely.

---

## Recommendation

**Start with Question #5 — the skill-based approach.** 

Instead of creating N agents for N customers, use ONE agent with a skill:
- Skill reads `telegram_chat_id` from incoming message
- Looks up customer config in SQLite
- Loads site URL, credentials, budget into context
- Runs appropriate tools with customer-specific params
- Logs usage back to SQLite

This sidesteps ALL multi-agent complexity (agent creation, routing, isolation) while keeping data isolation via the database.

**Multi-agent becomes the Phase 2 upgrade** when we need true process isolation or different models per customer.

---

## Files to Create

1. `src/db/schema.sql` — Customer + audit tables
2. `src/db/customer.ts` — CRUD operations
3. `src/skills/seo-agent/SKILL.md` — Agent behavior definition  
4. `src/skills/seo-agent/scripts/audit.sh` — Audit runner
5. `src/provisioning/provision.ts` — Customer provisioning logic
6. `src/provisioning/deprovision.ts` — Cleanup logic
7. `src/middleware/budget-guard.ts` — Token budget enforcement
8. `src/middleware/router.ts` — Telegram chat → customer routing
