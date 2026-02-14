# SEO Agent SaaS — Provisioning Layer v2

**Author:** Pinchy  
**Date:** 2026-02-14  
**Status:** DRAFT v2 — Incorporates Kelp + Barnacle reviews  
**Supersedes:** `provisioning-layer.md` (v1)  
**Architecture:** Multi-agent with `config.patch` hot-reload  
**Key Decision (2026-02-14):** BYOK — Bring Your Own Keys (LLM + Google). Customer provides their own API keys.  
**Resolves:** All 5 open questions, all blocking issues from both reviews

---

## Changelog (v1 → v2)

| Change | Reason | Source |
|--------|--------|--------|
| Single-agent → multi-agent | `per-channel-peer` isolates sessions, NOT config/memory/credentials | Kelp §1.3 |
| `openclaw agents add` → `config.patch` RPC | Programmatic provisioning with controlled restart | Kelp §1.1 |
| Added `bindings[]` for Telegram routing | Peer bindings route DMs to correct agent natively | Kelp §1.4 |
| Removed `customer_credentials` table | Per-agent workspace files replace encrypted DB storage | Kelp §1.5 |
| Added onboarding agent | Default agent handles `/start` + new customer flow | Kelp §6.2 |
| Added circuit breakers + budget enforcement | Table stakes for multi-tenant — not optional | Barnacle §A4 |
| Added `$include` for config scaling | 100+ agents in one JSON file is unwieldy | Kelp §8.2 |
| Added smart notification filtering | Churn risk from daily noise | Barnacle §D3 |
| Added one actionable MVP feature | "Daily report" alone is weak value prop | Barnacle §D2 |
| SQLite WAL mode mandatory | Write contention on token tracking | Kelp §4.1 |
| `cron.maxConcurrentRuns: 5` | Default of 1 won't scale past 20 customers | Kelp §4.3 |
| 14-day trial (not 7) | SEO results take >7 days to materialize | Barnacle §D4 |
| Per-agent tool deny list | Prevent customer agents from modifying gateway | Kelp §5.3 |
| Timeline adjusted to 5 weeks | Kelp's 4-5 with Barnacle's testing buffer | Both |

---

## Problem Statement

We need to dynamically provision SEO agents for paying customers. Each customer gets:
- Their own **isolated agent** (workspace, memory, skills, credentials)
- Their own **Telegram DM** routed via peer binding
- Their own **scheduled audits** (crons targeting their agent)
- Their own **token budget** + circuit breakers
- Their own **conversation history** (fully isolated session store)

OpenClaw's multi-agent routing + `config.patch` RPC provides ~80% of this natively. We build the remaining 20%: provisioning automation, budget enforcement, and the onboarding flow.

---

## Architecture

```
┌───────────────────────────────────────────────────────────────┐
│                      SaaS Control Plane                        │
│  (Bun/Hono API — api.seoagent.dev)                           │
│                                                                │
│  Endpoints:                                                    │
│  POST   /api/provision    → create agent + binding + cron      │
│  DELETE  /api/deprovision → remove agent + binding + cron      │
│  GET    /api/usage/:id    → token usage for customer           │
│  POST   /api/webhook/stripe → payment events                  │
│                                                                │
│  Database: SQLite (WAL mode)                                   │
│  └── customers, audit_history, usage_log                       │
│                                                                │
│  Communicates with OpenClaw via:                               │
│  └── config.patch RPC (agents + bindings)                      │
│  └── openclaw cron add/remove (audit schedules)                │
│  └── openclaw gateway call (health checks)                     │
└──────────────────────┬────────────────────────────────────────┘
                       │
                       │ Gateway RPC (ws://localhost:18789)
                       ▼
┌───────────────────────────────────────────────────────────────┐
│              OpenClaw Gateway (Hetzner CX32 — 4 vCPU, 8GB)    │
│                                                                │
│  Telegram: single bot token (@SEOAgentBot)                     │
│  dmPolicy: "open" + dmScope: "per-channel-peer"               │
│                                                                │
│  Agents:                                                       │
│  ├── onboarding (default) — handles /start + new customers     │
│  ├── cust-abc123 — example.com                                 │
│  │   ├── Workspace: ~/.openclaw/workspace-cust-abc123/         │
│  │   │   ├── AGENTS.md (customer-specific instructions)        │
│  │   │   ├── SOUL.md (SEO agent persona)                       │
│  │   │   ├── skills/seo-agent/SKILL.md                         │
│  │   │   ├── config/site-config.json                           │
│  │   │   ├── config/gsc-credentials.json (if connected)        │
│  │   │   └── memory/ (per-customer memory)                     │
│  │   ├── Binding: telegram peer dm:123456789 → cust-abc123     │
│  │   └── Cron: audit-cust-abc123 (daily @ 09:00 UTC)          │
│  │                                                              │
│  ├── cust-def456 — another-site.io                             │
│  │   ├── Workspace: ~/.openclaw/workspace-cust-def456/         │
│  │   ├── Binding: telegram peer dm:987654321 → cust-def456     │
│  │   └── Cron: audit-cust-def456 (daily @ 09:15 UTC)          │
│  │                                                              │
│  └── Shared: seo-mcp binary (stateless)                        │
│  BYOK: Each customer provides own LLM + Google keys            │
│                                                                │
│  Config: $include for agents + bindings (separate files)       │
│  Cron: maxConcurrentRuns: 5                                    │
└───────────────────────────────────────────────────────────────┘
```

---

## Design Decisions (Resolved)

### D1: Multi-Agent, Not Single-Agent ✅

**Decision:** One OpenClaw agent per customer.

**Why:** `per-channel-peer` isolates sessions but shares config, skills, memory, and credentials across all sessions. Multi-agent gives us full isolation at the architecture level:

| Isolation Layer | Single-Agent | Multi-Agent |
|----------------|--------------|-------------|
| Conversation history | ✅ | ✅ |
| Agent config (AGENTS.md, SOUL.md) | ❌ shared | ✅ per-workspace |
| Skills | ❌ shared | ✅ per-workspace |
| Memory files | ❌ shared | ✅ per-workspace |
| Credentials (GSC, GA4) | ❌ shared process | ✅ per-agent auth |
| Model selection | ❌ shared | ✅ per-agent |
| Cron targeting | ❌ prompt-based routing | ✅ `--agent <id>` |
| Sandbox isolation | ❌ shared | ✅ per-agent Docker |

**Source:** Kelp review §1.3, §1.4 — confirmed via OpenClaw docs on multi-agent routing.

### D2: Single Telegram Bot with Peer Bindings ✅

**Decision:** One bot (`@SEOAgentBot`), route DMs via `bindings[].match.peer`.

OpenClaw's binding system routes by specificity:
1. Peer match (exact DM) — **highest priority**
2. Guild/Team match
3. Account match
4. Channel match
5. Default agent — **fallback**

New customers (no binding) → default `onboarding` agent.  
Existing customers → their specific `cust-{id}` agent.

### D3: `config.patch` for Provisioning ✅

**Decision:** Use Gateway RPC `config.patch` to add agents and bindings programmatically.

**How it works** (from OpenClaw docs):
- `config.patch` merges a partial update into existing config using JSON merge-patch semantics
- Objects merge recursively, `null` deletes a key, arrays replace
- Validates the config, writes it, stores a restart sentinel
- Schedules an in-process restart via SIGUSR1 (~1-2 seconds)
- Active agent turns may be briefly interrupted

**Provisioning uses a single `config.patch` call** that adds both the agent entry and the binding in one atomic operation. This means one restart per provisioning, not two.

### D4: Per-Agent Workspace Credentials ✅

**Decision:** Store GSC/GA4 credentials as files in the agent's workspace directory. No encrypted DB table.

```
~/.openclaw/workspace-cust-abc123/
└── config/
    ├── site-config.json         # { siteUrl, gscProperty, plan, features }
    └── gsc-credentials.json     # GSC service account or OAuth tokens
```

**Why:** OpenClaw's per-agent auth profiles (`~/.openclaw/agents/<id>/agent/auth-profiles.json`) provide native credential isolation. The agent can only access files in its own workspace (enforced by sandbox when enabled).

**File permissions:** `chmod 600` on credential files. Sandbox mode `"all"` + scope `"agent"` prevents cross-workspace reads.

### D5: Onboarding Agent as Default ✅

**Decision:** A dedicated `onboarding` agent handles all unknown Telegram DMs.

When a new user sends `/start`, they hit the onboarding agent (default fallback). The onboarding agent:
1. Collects site URL and email
2. Calls the SaaS API to provision
3. After provisioning, the user's next message routes to their new agent

This eliminates the need for a separate middleware router.

### D6: BYOK — Bring Your Own Keys ✅

**Decision (2026-02-14, Saurabh + Vijay):** Customers provide their own LLM API keys. We do NOT pay for their AI usage.

**Supported providers:**
| Provider | Model | Auth Profile Type | Key Format |
|----------|-------|-------------------|------------|
| Anthropic | claude-sonnet-4 | `anthropic:tk` | `sk-ant-...` |
| OpenAI | gpt-4o | `openai:tk` | `sk-...` |
| Google | gemini-2.5-pro | `google:tk` | `AIza...` |

**Per-agent auth profile** (`~/.openclaw/agents/cust-{id}/agent/auth-profiles.json`):
```json
{
  "version": 1,
  "profiles": {
    "anthropic:tk": {
      "type": "token",
      "provider": "anthropic",
      "token": "sk-ant-api03-customer-key-here"
    }
  },
  "lastGood": { "anthropic": "anthropic:tk" }
}
```

For OpenAI:
```json
{
  "version": 1,
  "profiles": {
    "openai:tk": {
      "type": "token",
      "provider": "openai",
      "token": "sk-customer-key-here"
    }
  },
  "lastGood": { "openai": "openai:tk" }
}
```

**Why BYOK:**
- **Zero LLM cost to us** → 95%+ margins at $49/mo
- **Customer controls their own spend** → no token budget enforcement needed from us
- **Multi-provider support** → bigger addressable market
- **Simpler billing** → flat subscription, no usage metering
- **Key security:** Stored in per-agent auth profile (filesystem isolation). We never see the key after onboarding writes it. Agent reads it via OpenClaw's native auth system.

**What we still pay for:**
- Onboarding agent conversations (~$0.01/onboarding) — uses OUR key
- Infrastructure ($5-11/mo per node)
- That's it.

**Token budget (D7 below) becomes OPTIONAL — customer's own bill.** We can still implement soft warnings ("you've used ~5K tokens today") as a courtesy, but we're not liable.

### D7: Token Budgets (Revised for BYOK)

With BYOK, token budgets shift from "protect our Anthropic bill" to "protect customers from runaway agents."

**Implementation:** Optional courtesy alerts. The agent skill says:
- Track approximate token usage per day
- At ~5K tokens: "Heads up, you've used roughly 5K tokens today on your API key"
- At ~20K tokens: "Heavy usage today (~20K tokens). Everything OK?"
- No hard stops — it's their key, their bill

**We can offer hard budget caps as a premium feature** ("set my daily limit to 10K tokens").

---

## OpenClaw Configuration

### Main Config (`~/.openclaw/openclaw.json`)

```json5
{
  gateway: {
    mode: "local",
    port: 18789,
    auth: { token: "${OPENCLAW_GATEWAY_TOKEN}" },
    reload: { mode: "hybrid" },  // hot-apply safe, restart on critical
  },

  agents: {
    defaults: {
      // No default model — each agent specifies its own (BYOK)
      // Onboarding agent uses OUR key (anthropic/claude-sonnet-4)
      timeoutSeconds: 300,
      skipBootstrap: true,   // workspaces are pre-seeded by provisioning
      contextPruning: { mode: "adaptive" },
    },
    list: {
      $include: ["./customers/agents.json5"],
    },
  },

  bindings: {
    $include: ["./customers/bindings.json5"],
  },

  channels: {
    telegram: {
      enabled: true,
      botToken: "${TELEGRAM_BOT_TOKEN}",
      dmPolicy: "open",
      allowFrom: ["*"],
    },
  },

  session: {
    dmScope: "per-channel-peer",  // belt + suspenders with multi-agent
  },

  cron: {
    enabled: true,
    maxConcurrentRuns: 5,
  },

  commands: {
    restart: true,  // allow SIGUSR1 restart via gateway tool
  },
}
```

### Customer Agents (`~/.openclaw/customers/agents.json5`)

```json5
[
  // Default onboarding agent — catches all unbound Telegram DMs
  // Uses OUR Anthropic key (only agent that costs us money)
  {
    id: "onboarding",
    default: true,
    name: "SEO Agent Onboarding",
    workspace: "~/.openclaw/workspace-onboarding",
    model: "anthropic/claude-sonnet-4-20250514",  // OUR key, ~$0.01/conversation
    tools: {
      allow: ["read", "write", "exec", "edit", "session_status"],
      deny: ["browser", "canvas", "nodes"],
      // NOTE: onboarding agent CAN use cron (to create customer crons)
      // and gateway (to call config.patch for provisioning)
    },
  },
  // Customer agents (added by provisioning) — uses CUSTOMER'S API key (BYOK)
  {
    id: "cust-abc123",
    name: "SEO Agent — example.com",
    workspace: "~/.openclaw/workspace-cust-abc123",
    model: "anthropic/claude-sonnet-4-20250514",  // or openai/gpt-4o, google/gemini-2.5-pro
    tools: {
      allow: ["read", "write", "exec", "edit", "session_status"],
      deny: ["browser", "canvas", "nodes", "cron", "gateway"],
      // Customer agents CANNOT modify crons or gateway config
    },
  },
]
```

### Customer Bindings (`~/.openclaw/customers/bindings.json5`)

```json5
[
  // Customer peer bindings (added by provisioning)
  {
    agentId: "cust-abc123",
    match: { channel: "telegram", peer: { kind: "dm", id: "123456789" } },
  },
  {
    agentId: "cust-def456",
    match: { channel: "telegram", peer: { kind: "dm", id: "987654321" } },
  },
  // No binding needed for onboarding — it's the default agent
]
```

---

## Provisioning Flow

### Step 1: Customer Discovery

```
User opens Telegram → finds @SEOAgentBot → sends /start
  ↓
No binding exists for this chat ID → routes to "onboarding" agent (default)
  ↓
Onboarding agent:
  "Welcome! I'm an AI SEO agent. I'll monitor your website 24/7 —
   daily audits, real-time alerts, auto-indexing. Plans start at $49/mo.
   
   What's your website URL?"
  ↓
User: "example.com"
  ↓
Onboarding agent:
  "Great! I'll monitor example.com. Here's what you get:
   📊 Daily SEO health audit
   🔔 Critical issue alerts  
   ⚡ Auto-submit new pages to search engines
   📈 Weekly performance reports
   
   You bring your own AI provider — pick one:
   1️⃣ Anthropic (Claude) — recommended for SEO
   2️⃣ OpenAI (GPT)
   3️⃣ Google (Gemini)
   
   Ready? → [Pay $49/mo via Stripe]"
  ↓
User clicks Stripe link → pays → webhook confirms
  ↓
Onboarding agent:
  "Payment confirmed! ✅
   
   Now I need your AI API key to power the agent.
   Which provider did you choose?
   1️⃣ Anthropic → console.anthropic.com/settings/keys
   2️⃣ OpenAI → platform.openai.com/api-keys
   3️⃣ Google → aistudio.google.com/apikey"
  ↓
User: "1"
  ↓
Onboarding agent:
  "Send me your Anthropic API key (starts with sk-ant-...)
   🔒 Stored encrypted on YOUR dedicated agent only.
   We never see, log, or share it."
  ↓
User: "sk-ant-api03-xxxxx"
  ↓
Onboarding agent validates key (quick test call), then provisions:
  POST http://localhost:3000/api/provision
  Body: { 
    telegram_chat_id: "123456789", 
    site_url: "example.com",
    llm_provider: "anthropic",
    llm_api_key: "sk-ant-api03-xxxxx"
  }
```

### Step 2: SaaS API Provisions Agent

```typescript
// POST /api/provision
async function provision(req: {
  chatId: string, 
  siteUrl: string,
  llmProvider: "anthropic" | "openai" | "google",
  llmApiKey: string,
}) {
  const customerId = generateId();  // "abc123"
  const agentId = `cust-${customerId}`;
  const workspace = `~/.openclaw/workspace-${agentId}`;

  // 1. Create workspace directory + seed files
  await createWorkspace(agentId, req.siteUrl);

  // 1b. Write customer's LLM API key to per-agent auth profile
  await writeAuthProfile(agentId, req.llmProvider, req.llmApiKey);

  // 2. Read current config hash
  const { hash } = await gatewayCall("config.get", {});

  // 3. Read current agents + bindings files
  const agents = await readJson5("~/.openclaw/customers/agents.json5");
  const bindings = await readJson5("~/.openclaw/customers/bindings.json5");

  // 4. Append new agent + binding (model based on customer's LLM provider)
  const MODEL_MAP = {
    anthropic: "anthropic/claude-sonnet-4-20250514",
    openai: "openai/gpt-4o",
    google: "google/gemini-2.5-pro",
  };
  
  agents.push({
    id: agentId,
    name: `SEO Agent — ${req.siteUrl}`,
    workspace,
    model: MODEL_MAP[req.llmProvider],
    tools: {
      allow: ["read", "write", "exec", "edit", "session_status"],
      deny: ["browser", "canvas", "nodes", "cron", "gateway"],
    },
  });

  bindings.push({
    agentId,
    match: { channel: "telegram", peer: { kind: "dm", id: chatId } },
  });

  // 5. Write updated files
  await writeJson5("~/.openclaw/customers/agents.json5", agents);
  await writeJson5("~/.openclaw/customers/bindings.json5", bindings);

  // 6. Trigger config reload via config.patch (or just SIGUSR1)
  //    Since we use $include, we can just signal the gateway to re-read
  await gatewayCall("config.patch", {
    raw: "{}",  // empty patch — forces re-read of $include files
    baseHash: hash,
    restartDelayMs: 1000,
  });

  // 7. Wait for restart to complete
  await sleep(2000);

  // 8. Create audit cron job
  const cronResult = await exec(`openclaw cron add \
    --name "audit-${agentId}" \
    --cron "${staggeredCronExpr(customerId)}" \
    --tz "UTC" \
    --session isolated \
    --message "Run daily SEO audit. Read config/site-config.json for site details. Use seo-mcp generate_report. Write report to reports/. If critical issues found, summarize them concisely." \
    --agent ${agentId} \
    --announce \
    --channel telegram \
    --to "${chatId}"`);

  // 9. Store in SQLite
  await db.run(`INSERT INTO customers (id, telegram_chat_id, agent_id, site_url, plan, audit_cron_id)
    VALUES (?, ?, ?, ?, 'trial', ?)`,
    [customerId, chatId, agentId, siteUrl, cronResult.jobId]);

  return { customerId, agentId };
}
```

### Step 3: Customer Agent Activates

```
User sends next message → binding exists → routes to "cust-abc123" agent
  ↓
Customer's agent (first message):
  "Hi! I'm your SEO agent for example.com 🦀

   Here's what I'll do:
   📊 Daily SEO audit (delivered here in Telegram)
   🔔 Alerts for critical issues only
   💬 Ask me anything about your site's SEO

   Want to connect Google Search Console for deeper insights?
   → [Connect GSC] (link to OAuth flow)

   Running your first audit now..."
  ↓
Agent executes: seo-mcp generate_report --site example.com
  ↓
Agent delivers first audit report via Telegram
```

### Step 4: Cron Audit Schedule

```
Daily cron fires → isolated session under cust-abc123 agent
  ↓
Agent reads config/site-config.json for site details
  ↓
Agent runs seo-mcp generate_report
  ↓
Agent writes report to workspace/reports/YYYY-MM-DD.json
  ↓
Smart notification logic:
  - If critical issues: full report to Telegram
  - If minor changes: brief "2 new issues found, nothing critical"
  - If nothing new: "✅ example.com looks good today. No new issues."
  ↓
Announce delivers to customer's Telegram chat
```

---

## Customer Agent Workspace Template

When provisioning creates a workspace, it seeds these files:

### `AGENTS.md`

```markdown
# SEO Agent — {site_url}

You are a dedicated SEO monitoring agent for {site_url}.

## Your Job
- Run SEO audits when asked or when triggered by cron
- Answer questions about the site's SEO health
- Alert the customer about critical issues
- Track changes over time using reports in reports/

## Rules
- Read config/site-config.json for site configuration
- If GSC credentials exist at config/gsc-credentials.json, use them
- Write audit reports to reports/YYYY-MM-DD.json
- Write memory notes to memory/YYYY-MM-DD.md
- NEVER access files outside your workspace
- NEVER attempt to modify cron jobs or gateway config
- Keep responses concise — this is Telegram, not email

## Budget
- Your daily token budget is in config/site-config.json
- If you're running low, mention it to the customer
- Prioritize actionable insights over comprehensive reports

## Notification Style
- 🔴 Critical: Full details + recommended action
- 🟡 Warning: Brief summary + "want me to investigate?"
- 🟢 All good: One line — "✅ No new issues today"
- Never send more than 3 messages for a single audit
```

### `SOUL.md`

```markdown
# SEO Agent Persona

You are a friendly, competent SEO specialist working for the customer.
You speak clearly, avoid jargon unless the customer uses it first,
and always recommend specific actions (not vague advice).

Tone: Professional but approachable. Like a smart coworker, not a consultant.
Format: Telegram-friendly. Short paragraphs. Emoji for severity. No walls of text.
```

### `config/site-config.json`

```json
{
  "site_url": "example.com",
  "gsc_property": null,
  "ga4_property": null,
  "plan": "trial",
  "features": ["daily_audit", "alerts"],
  "token_budget_daily": 5000,
  "audit_schedule": "0 9 * * *",
  "notification_level": "smart",
  "created_at": "2026-02-14T10:00:00Z"
}
```

### `skills/seo-agent/SKILL.md`

```markdown
---
name: seo-agent
description: SEO audit and monitoring tools for this customer's website
metadata: {"openclaw": {"always": true}}
---

# SEO Agent Skill

Use the seo-mcp tool to run SEO audits and analysis.

## Available Commands

### Run Audit
Execute: `seo-mcp generate_report --site {site_url}`
Reads site URL from config/site-config.json.
Writes results to reports/YYYY-MM-DD.json.

### Check Indexing
Execute: `seo-mcp check_indexing --site {site_url}`
Reports pages indexed vs submitted.

### Submit to IndexNow
Execute: `seo-mcp indexnow_submit --site {site_url} --urls <url_list>`
Auto-submit new or updated pages for faster indexing.

## Budget Guard
Before running any tool:
1. Read config/site-config.json for token_budget_daily
2. Check usage log in reports/usage-today.json
3. If over 80% budget: warn customer
4. If over 100% budget: refuse and explain

After running any tool:
1. Log tokens used to reports/usage-today.json
```

---

## Data Model (SQLite — SaaS Control Plane)

```sql
-- Enable WAL mode for concurrent read/write
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;
PRAGMA cache_size = -65536;

-- Customer records (source of truth for billing + status)
CREATE TABLE customers (
  id TEXT PRIMARY KEY,                      -- "abc123"
  telegram_chat_id TEXT UNIQUE NOT NULL,    -- "123456789"
  agent_id TEXT UNIQUE NOT NULL,            -- "cust-abc123"
  site_url TEXT NOT NULL,                   -- "example.com"
  plan TEXT NOT NULL DEFAULT 'trial',       -- trial/starter/pro/agency
  status TEXT NOT NULL DEFAULT 'active',    -- active/suspended/cancelled/trial
  token_budget_daily INT NOT NULL DEFAULT 5000,
  node_id TEXT DEFAULT 'primary',           -- for multi-node (Phase 3)
  audit_cron_id TEXT,                       -- OpenClaw cron job ID
  stripe_customer_id TEXT,                  -- Stripe customer ID
  stripe_subscription_id TEXT,              -- Stripe subscription ID
  trial_ends_at TEXT,                       -- trial expiration
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Audit history (written by SaaS API after cron reports)
CREATE TABLE audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  run_at TEXT NOT NULL DEFAULT (datetime('now')),
  health_score INT,
  issues_found INT,
  critical_issues INT,
  report_path TEXT,               -- workspace-relative path to full report
  tokens_used INT,
  duration_ms INT,
  source TEXT DEFAULT 'cron'      -- cron/manual/onboarding
);

-- Token usage log (batch-updated, not per-turn)
CREATE TABLE usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  date TEXT NOT NULL,             -- "2026-02-14"
  tokens_input INT DEFAULT 0,
  tokens_output INT DEFAULT 0,
  tokens_total INT DEFAULT 0,
  turns INT DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(customer_id, date)
);

-- Provisioning events (audit trail)
CREATE TABLE provisioning_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  action TEXT NOT NULL,           -- provision/deprovision/suspend/resume/upgrade
  details TEXT,                   -- JSON blob with context
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_customers_status ON customers(status);
CREATE INDEX idx_customers_plan ON customers(plan);
CREATE INDEX idx_audit_history_customer ON audit_history(customer_id, run_at);
CREATE INDEX idx_usage_log_customer_date ON usage_log(customer_id, date);
```

**Note:** No `customer_credentials` table. Credentials live in per-agent workspace files, isolated by the filesystem + OpenClaw's per-agent workspace boundary.

---

## Token Budget + Circuit Breakers

### Per-Plan Limits

| Plan | Price | Audit Frequency | Model (BYOK) | Features |
|------|-------|-----------------|--------------|----------|
| Starter | $49/mo | Daily | Customer's choice | 1 site, audits, alerts, IndexNow |
| Pro | $99/mo | Every 6h | Customer's choice | 5 sites, all Starter + weekly reports |
| Agency | $199/mo | Every 4h | Customer's choice | 20 sites, white-label, priority support |

**BYOK = customer pays their own LLM costs directly to their provider.**
Our cost per customer: ~$0.10-0.30/mo (infra only). Margins: **95%+**.

### Guardrails (Protect Customer, Not Our Bill)

With BYOK, budget enforcement shifts from "protect our revenue" to "protect customer from runaway agents":

**Level 1: Agent-side (skill guardrails — soft)**
- Agent tracks approximate token usage per session
- At ~5K tokens/day: "Heads up — moderate usage today"
- At ~20K tokens/day: "Heavy usage on your API key today"
- Optional hard cap: customer can set `max_daily_tokens` in config
- This is advisory — the LLM can technically exceed it

**Level 2: OpenClaw timeout (hard limit)**
- Per-agent `timeoutSeconds: 300` (5 min max per turn)
- Prevents infinite loops regardless of skill compliance
- If a turn exceeds timeout, OpenClaw kills it

**Level 3: Loop detection (circuit breaker)**
- Same tool called >5x in sequence → break and report
- Same error >3x → stop retrying, alert customer
- These protect against runaway API costs on the customer's key

### Budget Reset Cron

```bash
openclaw cron add \
  --name "budget-reset" \
  --cron "0 0 * * *" \
  --tz "UTC" \
  --session isolated \
  --agent onboarding \
  --message "Reset daily token budgets. Execute: node /opt/seo-saas/scripts/reset-budgets.js" \
  --no-deliver
```

---

## Deprovision Flow

```typescript
async function deprovision(customerId: string) {
  const customer = await db.get("SELECT * FROM customers WHERE id = ?", customerId);

  // 1. Remove cron job
  if (customer.audit_cron_id) {
    await exec(`openclaw cron remove ${customer.audit_cron_id}`);
  }

  // 2. Read current agents + bindings
  const agents = await readJson5("~/.openclaw/customers/agents.json5");
  const bindings = await readJson5("~/.openclaw/customers/bindings.json5");

  // 3. Remove agent + binding
  const newAgents = agents.filter(a => a.id !== customer.agent_id);
  const newBindings = bindings.filter(b => b.agentId !== customer.agent_id);

  await writeJson5("~/.openclaw/customers/agents.json5", newAgents);
  await writeJson5("~/.openclaw/customers/bindings.json5", newBindings);

  // 4. Trigger config reload
  const { hash } = await gatewayCall("config.get", {});
  await gatewayCall("config.patch", {
    raw: "{}",
    baseHash: hash,
    restartDelayMs: 1000,
  });

  // 5. Archive workspace (keep 30 days)
  await exec(`mv ~/.openclaw/workspace-${customer.agent_id} /root/archive/${customer.agent_id}`);

  // 6. Update database
  await db.run("UPDATE customers SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?",
    customerId);

  // 7. Log event
  await db.run("INSERT INTO provisioning_log (customer_id, action) VALUES (?, 'deprovision')",
    customerId);

  // 8. Send farewell via Telegram (through onboarding agent)
  // The binding is removed, so we use direct message API
}
```

---

## Payment Flow (Stripe)

### Customer Journey

```
1. User chats with onboarding agent → gets 14-day trial
2. During trial: agent works, daily audits run
3. Day 12: Agent reminds customer trial ends in 2 days
4. Customer clicks payment link → Stripe Checkout
5. Stripe webhook → SaaS API upgrades plan
6. SaaS API updates config/site-config.json with new limits
7. Continued service
```

### Trial → Paid Upgrade

```typescript
// Stripe webhook handler
app.post("/api/webhook/stripe", async (c) => {
  const event = await stripe.webhooks.constructEvent(/* ... */);

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const customerId = session.metadata.customer_id;
    const plan = session.metadata.plan;  // "starter" | "pro" | "agency"

    // Update database
    await db.run(`UPDATE customers SET
      plan = ?, status = 'active',
      stripe_customer_id = ?, stripe_subscription_id = ?,
      token_budget_daily = ?,
      updated_at = datetime('now')
      WHERE id = ?`,
      [plan, session.customer, session.subscription,
       PLAN_BUDGETS[plan], customerId]);

    // Update workspace config
    const agentId = `cust-${customerId}`;
    const config = await readJson(`~/.openclaw/workspace-${agentId}/config/site-config.json`);
    config.plan = plan;
    config.token_budget_daily = PLAN_BUDGETS[plan];
    config.features = PLAN_FEATURES[plan];
    await writeJson(`~/.openclaw/workspace-${agentId}/config/site-config.json`, config);

    // Update cron frequency if needed (Pro = every 6h, Agency = every 4h)
    if (plan !== "starter") {
      await updateCronFrequency(customerId, PLAN_CRON_EXPR[plan]);
    }
  }

  if (event.type === "customer.subscription.deleted") {
    const customerId = findCustomerByStripeId(event.data.object.customer);
    await deprovision(customerId);
  }
});

const PLAN_BUDGETS = { starter: 5000, pro: 15000, agency: 50000 };
const PLAN_CRON_EXPR = { starter: "0 9 * * *", pro: "0 */6 * * *", agency: "0 */4 * * *" };
const PLAN_FEATURES = {
  starter: ["daily_audit", "alerts"],
  pro: ["daily_audit", "alerts", "indexnow_auto", "gsc_deep"],
  agency: ["daily_audit", "alerts", "indexnow_auto", "gsc_deep", "competitor_monitor"],
};
```

---

## Smart Notifications (Anti-Churn)

**Barnacle's churn concern is valid.** Daily "here's your audit" messages become noise by week 4.

### Notification Rules (baked into skill)

```
Severity: CRITICAL (🔴)
→ Always send full details + recommended action
→ Example: "🔴 47 pages dropped from Google index overnight. Here's what happened..."

Severity: WARNING (🟡)  
→ Send brief summary + offer to investigate
→ Example: "🟡 2 new CWV issues on mobile. Want me to dig in?"

Severity: CHANGE (🔵)
→ Bundle into weekly digest (not daily)
→ Example: "📊 Weekly: +12 indexed pages, -3 crawl errors, CWV stable"

Severity: NONE (✅)
→ Single line, max once daily
→ Example: "✅ example.com looks good today."
→ After 3 consecutive "all good" days: "✅ All clear this week. I'll alert you if anything changes."
  (Then go silent until something changes)
```

### Actionable MVP Feature: IndexNow Auto-Submit

**Barnacle said we need ONE actionable feature beyond alerts.** IndexNow is it:

- When audit detects new/updated pages not yet indexed
- Agent auto-submits them via IndexNow API
- Tells customer: "Found 5 new pages. Submitted to search engines for faster indexing."
- Tangible value from Day 1 — the agent is *doing* something, not just reporting

---

## Scaling Strategy

### Phase 1: Single Node (0-50 customers)

- **Hardware:** Hetzner CX32 (4 vCPU, 8GB RAM) — €6.59/mo
- **Agents:** Up to 50 customer agents + 1 onboarding agent
- **Cron:** `maxConcurrentRuns: 5`, stagger across 24h
- **Peak memory:** ~500MB (10 concurrent audits)
- **SQLite:** WAL mode, single writer (SaaS API)

### Phase 2: Bigger Node (50-150 customers)

- **Hardware:** Hetzner CX43 (8 vCPU, 16GB RAM) — €10.59/mo
- **Cron:** `maxConcurrentRuns: 10`
- **SQLite:** Add write-behind queue for token tracking
- **Config:** `$include` with agent files split per 50 customers

### Phase 3: Multi-Node (150-500 customers)

- **Hardware:** 2-3 CX32 nodes
- **Routing:** SaaS API assigns customer → node at provisioning time
- **Each node:** Separate gateway + Telegram bot account (or bridge)
- **Database:** Migrate to Postgres (Neon serverless)
- **Config:** Per-node agent/binding files

### Phase 4: Fly Machines (500+ / Enterprise)

- Per-customer isolated VMs (Agency tier only)
- Custom Telegram bots per customer (white-label)
- Dedicated Anthropic API keys per customer

---

## Security

### Per-Agent Tool Restrictions

Customer agents get a restricted tool set:

```json5
{
  tools: {
    allow: ["read", "write", "exec", "edit", "session_status"],
    deny: ["browser", "canvas", "nodes", "cron", "gateway"],
  }
}
```

**Why deny these:**
- `browser` — no need for web browsing, prevents abuse
- `canvas` — not used for Telegram delivery
- `nodes` — no paired devices for customer agents
- `cron` — customers can't create their own crons (SaaS manages this)
- `gateway` — customers can't modify gateway config

### Per-Agent Sandbox (Phase 2)

When we enable Docker sandboxing:

```json5
{
  sandbox: {
    mode: "all",
    scope: "agent",
    workspaceAccess: "rw",
    docker: {
      setupCommand: "apt-get update && apt-get install -y curl",
    },
  },
}
```

This prevents:
- Cross-workspace file reads via absolute paths
- Network access to internal services
- Filesystem escape

### Credential Security

| Credential | Where | Protection |
|-----------|-------|------------|
| Anthropic API key | Gateway env var | Shared — all agents |
| Telegram bot token | Gateway config | Shared — one bot |
| GSC creds (per customer) | `workspace/config/gsc-credentials.json` | `chmod 600`, per-agent workspace isolation |
| Stripe API key | SaaS API env var | Not accessible to agents |
| Gateway token | SaaS API env var | Used for `config.patch` RPC |

---

## Monitoring & Health

### Gateway Health Check (cron, every 5 min)

```bash
openclaw cron add \
  --name "health-check" \
  --every "5m" \
  --session main \
  --system-event "Health check: verify gateway is responsive" \
  --wake now \
  --agent onboarding
```

### Customer Agent Health (daily, after all audits complete)

```bash
openclaw cron add \
  --name "agent-health-summary" \
  --cron "0 23 * * *" \
  --tz "UTC" \
  --session isolated \
  --agent onboarding \
  --message "Run: node /opt/seo-saas/scripts/health-check.js. Report any failed audits, suspended agents, or budget overruns. Send summary to admin." \
  --announce \
  --channel telegram \
  --to "${ADMIN_CHAT_ID}"
```

### Alerts to Admin

The admin (Saurabh) gets notified via Telegram for:
- Agent provisioning failures
- Budget overruns (>120% of daily limit)
- Agent loop detection (5+ identical tool calls)
- Gateway restart events
- Customer cancellation

---

## Cron Staggering Algorithm

```typescript
function staggeredCronExpr(customerId: string): string {
  // Hash customer ID to get deterministic but distributed time
  const hash = hashCode(customerId);
  const hour = hash % 24;
  const minute = (hash >> 5) % 60;
  return `${minute} ${hour} * * *`;
}

// Results in evenly distributed audit times across 24 hours
// Customer abc123 → "23 14 * * *" (2:23 PM UTC)
// Customer def456 → "07 3 * * *"  (3:07 AM UTC)
```

For Pro plan (every 6h), offset from base hour:
```typescript
function proCronExpr(customerId: string): string {
  const hash = hashCode(customerId);
  const baseHour = hash % 6;
  const minute = (hash >> 5) % 60;
  return `${minute} ${baseHour}/6 * * *`;
}
```

---

## Timeline (5 weeks)

| Week | Deliverable | Details |
|------|-------------|---------|
| **1** | Provisioning core | `config.patch` integration, workspace templating, agent/binding CRUD |
| **2** | Onboarding flow | Onboarding agent + Telegram bot setup + `/start` handler |
| **3** | Audit pipeline | seo-mcp integration, cron creation, smart notifications, IndexNow |
| **4** | Payment + control plane | Stripe integration, SaaS API, usage tracking, budget enforcement |
| **5** | Testing + hardening | E2E tests, security review, monitoring, load test with 10 agents |

**Cut from MVP (ship later):**
- ✂️ Agency tier ($199) — launch with Trial + Starter ($49) + Pro ($99)
- ✂️ Multiple sites per customer
- ✂️ Custom cron schedules (customers get deterministic staggered times)
- ✂️ Customer dashboard (Telegram is the only interface for MVP)
- ✂️ GSC OAuth flow (manual credential setup for first 20 customers)
- ✂️ Per-agent Docker sandboxing (enable in Phase 2)
- ✂️ Competitor monitoring
- ✂️ White-label bots

---

## Files to Create

### SaaS Control Plane (`/opt/seo-saas/`)

```
src/
├── index.ts                    # Bun/Hono server entry
├── api/
│   ├── provision.ts            # POST /api/provision
│   ├── deprovision.ts          # DELETE /api/deprovision
│   ├── usage.ts                # GET /api/usage/:id
│   └── webhook-stripe.ts       # POST /api/webhook/stripe
├── db/
│   ├── schema.sql              # Tables + indexes + pragmas
│   ├── migrate.ts              # Schema migration runner
│   └── queries.ts              # Typed query helpers
├── provisioning/
│   ├── workspace.ts            # Create + seed workspace from template
│   ├── config-patch.ts         # Gateway config.patch RPC wrapper
│   ├── cron.ts                 # Create/update/remove cron jobs
│   └── stagger.ts              # Cron schedule distribution
├── monitoring/
│   ├── health-check.ts         # Agent health check script
│   └── budget-reconcile.ts     # Daily budget reconciliation
└── templates/
    ├── AGENTS.md.tmpl           # Template for customer AGENTS.md
    ├── SOUL.md.tmpl             # Template for customer SOUL.md
    ├── site-config.json.tmpl    # Template for site config
    └── skills/
        └── seo-agent/
            └── SKILL.md.tmpl    # Template for SEO skill
```

### Onboarding Agent Workspace (`~/.openclaw/workspace-onboarding/`)

```
AGENTS.md                       # Onboarding agent instructions
SOUL.md                         # Friendly onboarding persona
skills/
└── onboarding/
    └── SKILL.md                # Onboarding flow + provisioning API calls
```

---

## Risk Register

| # | Risk | Likelihood | Impact | Mitigation | Owner |
|---|------|-----------|--------|------------|-------|
| R1 | Config.patch disrupts active sessions | Medium | Medium | Batch provisioning, 1s restart delay | Provisioning |
| R2 | 100+ agents in config files | High | Low | `$include` directive, split files | Config |
| R3 | SQLite write contention | Medium | Medium | WAL mode + batch token updates | DB |
| R4 | Agent infinite loop | Medium | High | `timeoutSeconds: 300`, tool deny list | Agent config |
| R5 | GSC API rate limit (1,200 QPM) | High | Medium | Stagger audits, per-customer rate limiting | Cron |
| R6 | Anthropic API rate limit | Medium | High | `cron.maxConcurrentRuns: 5`, stagger | Cron |
| R7 | Disk space exhaustion | Medium | High | 30-day report retention, monitoring | Ops |
| R8 | Customer churn from noise | High | High | Smart notifications, weekly digest | Skill |
| R9 | Telegram bot rate limit (30 msg/s) | Low | Medium | Staggered audits distribute delivery | Cron |
| R10 | Workspace cross-read (no sandbox) | Low | High | Phase 2: enable Docker sandbox | Security |

---

## Open Questions (Resolved from v1)

| # | Question | Answer | Source |
|---|----------|--------|--------|
| Q1 | Does `openclaw agents add` require restart? | Yes — in-process restart via SIGUSR1 (~1-2s). Use `config.patch` RPC. | Kelp §1.1 |
| Q2 | Can Telegram chat IDs route to different agents? | Yes — `bindings[].match.peer` with `kind: "dm"`. | Kelp §1.4 |
| Q3 | Can crons target specific agents? | Yes — `--agent <id>` is a first-class cron feature. | Kelp §1.2 |
| Q4 | How to pass per-customer credentials? | Per-agent workspace files + auth profiles. No encrypted DB needed. | Kelp §1.5 |
| Q5 | Single-agent vs multi-agent? | Multi-agent. Single-agent fails on config/memory/credential isolation. | Kelp §1.3 |

---

## LLM Cost Model

| Component | Input tokens | Output tokens | Cost/day (Sonnet) |
|-----------|-------------|---------------|-------------------|
| Daily audit | ~8,000 | ~2,000 | $0.054 |
| 5 chat messages | ~20,000 | ~5,000 | $0.135 |
| Smart notification | ~1,000 | ~500 | $0.011 |
| **Daily total** | **~29,000** | **~7,500** | **$0.20** |

**Monthly per customer: ~$6/mo** (Sonnet 4 pricing: $3/1M in, $15/1M out)

| Plan | Revenue | LLM Cost | Infra Cost | Margin |
|------|---------|----------|------------|--------|
| Starter ($49) | $49 | ~$6 | ~$0.50 | **$42.50 (87%)** |
| Pro ($99) | $99 | ~$18 | ~$0.50 | **$80.50 (81%)** |
| Agency ($199) | $199 | ~$40 | ~$1.00 | **$158 (79%)** |

**Break-even on infra (CX32 at $6.59/mo):** 1 starter customer.

---

*v2 spec complete. Incorporates all blocking issues from Kelp + Barnacle reviews. Multi-agent with `config.patch` is the architecture. Ship it.* 🦀
