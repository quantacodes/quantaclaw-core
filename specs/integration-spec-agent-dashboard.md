# SEO Agent ↔ seomcp.dev Dashboard Integration Spec

**Author:** Kelp 🌿🔬 (Research Agent)  
**Date:** 2026-02-14  
**Status:** DRAFT — For Barnacle Review  

---

## Table of Contents

1. [Section A: What Exists in seomcp.dev Dashboard Today](#a-seomcpdev-dashboard-today)
2. [Section B: What the Agent SaaS API Provides Today](#b-agent-saas-api-today)
3. [Section C: What Needs to Be ADDED](#c-what-needs-adding)
4. [Section D: Reuse vs Build From Scratch](#d-reuse-vs-build)
5. [Section E: Proposed Integration Architecture](#e-architecture)

---

## A. seomcp.dev Dashboard Today

### Pages / Views

| Page | URL | Description |
|------|-----|-------------|
| **Landing Page** | `/` | Marketing page (37 tools, pricing, FAQ, demo). Links to `/signup` and `/dashboard`. |
| **Signup** | `/signup` | Clerk-hosted signup component (ClerkJS SDK, `mountSignUp`). Redirects to `/dashboard`. |
| **Login** | `/login` | Clerk-hosted sign-in component (ClerkJS SDK, `mountSignIn`). Redirects to `/dashboard`. |
| **Dashboard (App)** | `/dashboard` | Single-page app with sidebar navigation. Served by `dashboard/app.html`. |

### Dashboard Tabs (inside `/dashboard`)

The dashboard uses a sidebar + tab-panel pattern. Active tabs:

| Tab | Sidebar Label | Contents |
|-----|---------------|----------|
| `overview` | 📊 Overview | Stats grid (API calls, success rate, avg response, top tool), daily usage chart (30d), status donut, top tools bar chart, recent activity table |
| `keys` | 🔑 API Keys | CRUD table for API keys with scopes, create/revoke/rotate modals |
| `audits` | 📋 Audit History | Filterable by site, health score trend chart, audit detail modal |
| `schedules` | 📅 Scheduled Audits | **HIDDEN in UI** (commented out). CRUD for cron-based audits |
| `google` | 🔗 Google Account | Connect/disconnect Google OAuth (GSC + GA4) |
| `webhooks` | 🔔 Webhooks | **HIDDEN in UI** (commented out). User webhook URL config + delivery log |
| `billing` | 💳 Billing | Plan display, Lemon Squeezy checkout overlay, cancel/resume, portal link |
| `account` | ⚙️ Account | Email display, plan, password change form |

There's also an older `dashboard/login.html` (legacy cookie-session login page that now redirects to Clerk).

### Authentication Mechanism

**Primary:** Clerk (hosted auth, ClerkJS SDK)
- Publishable key: `pk_live_Y2xlcmsuc2VvbWNwLmRldiQ` (domain: `clerk.seomcp.dev`)
- Dashboard SPA loads ClerkJS → gets Bearer token → sends to API
- Backend verifies via `@clerk/backend` SDK (`authenticateRequest`)

**Hybrid session system:**
- `getSessionHybrid()` tries Clerk Bearer token first
- Falls back to legacy cookie-based sessions (password auth)
- Both return `{ userId, email, plan, emailVerified }`

**User sync:**
- On first Clerk login, `getOrCreateUser()` creates internal user record in SQLite
- Matches by `clerkUserId` first, then by email (migration path)
- Auto-creates first API key for new users

### API Endpoints the Dashboard Calls

All relative to `https://api.seomcp.dev`:

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/dashboard/api/overview` | All-in-one: user, usage, keys, google, billing, recent calls |
| POST | `/dashboard/api/keys` | Create API key (with optional scopes) |
| POST | `/dashboard/api/keys/:id/revoke` | Revoke a key |
| POST | `/dashboard/api/keys/:id/rotate` | Rotate a key (revoke + create) |
| POST | `/dashboard/api/password` | Change password |
| GET | `/dashboard/api/audits` | List audit history (with site filter) |
| GET | `/dashboard/api/audits/:id` | Get full audit result |
| GET | `/dashboard/api/audits/sites` | List sites with audit counts |
| GET | `/dashboard/api/audits/trend` | Health score trend for a site |
| POST | `/api/billing/checkout` | Create Lemon Squeezy checkout URL |
| POST | `/api/billing/cancel` | Cancel subscription |
| POST | `/api/billing/resume` | Resume cancelled subscription |
| GET | `/api/billing/portal` | Get LS customer portal URL |
| POST | `/api/billing/webhooks` | LS webhook receiver (HMAC verified) |
| POST | `/api/auth/signup` | Legacy email/password signup |
| GET | `/api/auth/google/connect` | Start Google OAuth flow |
| POST | `/dashboard/api/schedules` | Create scheduled audit |
| DELETE | `/dashboard/api/schedules/:id` | Delete schedule |
| GET/POST | `/dashboard/api/webhooks` | User webhook CRUD |
| POST | `/dashboard/api/verify/resend` | Resend verification email |

### Database Schema (seomcp.dev)

SQLite with Drizzle ORM. Key tables:

- **`users`** — id, email, passwordHash, clerkUserId, plan, emailVerified, webhookUrl, timestamps
- **`apiKeys`** — id, userId, keyHash, keyPrefix, name, isActive, scopes (JSON), lastUsedAt
- **`usageLogs`** — id, apiKeyId, userId, toolName, requestId, status, durationMs, createdAt
- **`googleTokens`** — userId, accessTokenEnc, refreshTokenEnc, scopes, googleEmail
- **`subscriptions`** — userId, lsSubscriptionId, lsCustomerId, plan, status, currentPeriodEnd, portalUrl
- **`auditHistory`** — userId, apiKeyId, toolName, siteUrl, healthScore, summary, fullResult
- **`scheduledAudits`** — userId, apiKeyId, siteUrl, toolName, schedule, scheduleHour, isActive
- **`webhookEvents`** — LS webhook audit trail
- **`webhookDeliveries`** — user webhook delivery log
- **`teams`** / **`teamMembers`** — team support (exists in schema, partially implemented)
- **`sessions`** — legacy session tokens
- **`rateLimits`** — per-user rate limit tracking

### Billing Integration

- **Provider:** Lemon Squeezy
- **Products:** MCP Pro ($29/mo) and MCP Agency (higher tier)
- **Variant IDs:** Configured via env vars (`LEMONSQUEEZY_PRO_VARIANT_ID`, `LEMONSQUEEZY_AGENCY_VARIANT_ID`)
- **Store ID:** Configured via env var
- **Flow:** Dashboard → `/api/billing/checkout` → LS overlay → LS webhook → update subscription + plan
- **Webhook events handled:** `subscription_created`, `subscription_updated`, `subscription_cancelled`, `subscription_expired`, `subscription_payment_failed`, `subscription_payment_recovered`

---

## B. Agent SaaS API Today

### System Architecture

The Agent SaaS is an **internal control plane** running on `localhost:4100`. It is NOT customer-facing — it's called by:
1. An onboarding agent (or admin)
2. Lemon Squeezy webhooks
3. Internal tooling

### Authentication

- **Single shared API key** (`SEO_SAAS_API_KEY` env var)
- Bearer token auth middleware with constant-time comparison
- LS webhook endpoint has its own HMAC signature verification (separate from API key)
- **No per-user auth** — this is a trusted internal API

### API Endpoints

All endpoints (except `/health` and `/webhooks/lemonsqueezy`) require `Authorization: Bearer <API_KEY>`:

| Method | Path | Purpose | Key Request Fields | Key Response Fields |
|--------|------|---------|-------------------|---------------------|
| GET | `/health` | Health check (no auth) | — | `{ status, customers, timestamp }` |
| POST | `/api/provision` | Provision a new customer agent | `telegram_chat_id`, `site_url`, `email?`, `plan?` | `{ customer_id, agent_id, workspace, cron_job_id }` |
| POST | `/api/deprovision` | Teardown customer agent | `customer_id` | `{ customerId, agentId, archivedTo, cronRemoved, ... }` |
| GET | `/api/customers` | List customers | `?status=`, `?plan=` | `{ customers[], total }` |
| GET | `/api/customers/:id` | Get customer detail | — | `{ customer }` (full record) |
| GET | `/api/customers/:id/usage` | Customer usage + audit history | `?limit=` | `{ customer_id, usage[], audits[] }` |
| GET | `/api/lookup/chat/:chatId` | Find customer by Telegram chat | — | `{ found, customer? }` |
| POST | `/api/deploy` | Deploy bot to Hetzner Cloud | `name`, `telegram_token`, `anthropic_key`, `bot_name?`, `site_url?` | `{ deploy_id, server_id, server_ip, poll_url, destroy_url }` |
| GET | `/api/deploy/:serverId/verify` | Check if deployed server is ready | — | `{ server_id, server_status, ready }` |
| DELETE | `/api/deploy/:serverId` | Destroy deployed server | — | `{ success }` |
| GET | `/api/deploy` | List all deployed servers | — | `{ servers[], total }` |
| POST | `/webhooks/lemonsqueezy` | LS webhook receiver | (webhook body) | `{ received, action }` |

### Database Schema (Agent SaaS)

Separate SQLite database (`data/seo-agent.db`). Key tables:

- **`customers`** — id, telegram_chat_id, agent_id, site_url, email, plan (starter/pro/agency/founding), status (pending/provisioning/active/suspended/cancelled), node_id, audit_cron_id, ls_customer_id, ls_subscription_id, gsc_property, ga4_property, timestamps
- **`audit_history`** — customer_id, run_at, health_score, previous_score, issues_found, critical_issues, report_path, tokens_used, duration_ms, source, status
- **`usage_log`** — customer_id, date, tokens_input/output/total, turns (daily aggregation)
- **`provisioning_log`** — customer_id, action, details (JSON), created_at
- **`events`** — customer_id, event_type (audit/alert/indexnow/error/billing), event_data (JSON)

### Provisioning Flow (Local Agent — Multi-Tenant on Single Server)

1. Create workspace directory from template (SOUL.md, AGENTS.md, skills symlink, site-config.json, budget.json)
2. Add agent entry to shared `agents.json5` (with file locking)
3. Add Telegram binding to shared `bindings.json5` (with file locking)
4. Trigger OpenClaw gateway reload via `config.patch` RPC
5. Create audit cron job via `openclaw cron add`
6. Create SQLite customer record
7. Idempotent — re-running for same `telegram_chat_id` returns existing customer

### Deploy Flow (Hetzner — Dedicated Server per Bot)

1. Validate inputs (server name, Telegram token, Anthropic key)
2. Check server limit (safety cap: 50)
3. Create Hetzner Cloud server from golden snapshot
4. Inject secrets via cloud-init user-data (base64 encoded for injection safety)
5. Cloud-init: writes auth-profiles.json, .env, customizes SOUL.md, starts gateway, installs watchdog cron, blocks metadata API, scrubs logs
6. Returns `poll_url` for status checking
7. Server ready in ~90 seconds

### Lemon Squeezy Webhook Handling

- **Plan mapping:** `"SEO Agent Starter"` → starter, `"SEO Agent Pro"` → pro, etc.
- **Custom data from checkout:** `telegram_chat_id`, `site_url`
- **Events handled:**
  - `subscription_created` → provision customer (or update existing with LS billing info)
  - `subscription_updated` → plan upgrade/downgrade + update cron schedule
  - `subscription_cancelled` → deprovision customer
  - `subscription_payment_failed` → suspend customer
  - `subscription_payment_success` → reactivate suspended customer

---

## C. What Needs to Be ADDED to seomcp.dev

### C1. New Dashboard Pages/Views

**Minimum Viable Integration (3 new tabs in existing sidebar):**

| Tab | Sidebar Label | Contents | Priority |
|-----|---------------|----------|----------|
| `agents` | 🤖 SEO Agents | List of customer's agents with status, site URL, plan, health score, last audit. "Deploy New Agent" button. | **P0** |
| `agent-detail` | (sub-view) | Single agent detail: health trend, audit history, usage chart (tokens), config, logs. Actions: pause/resume, change plan, destroy. | **P0** |
| `agent-deploy` | (modal or view) | Deploy form: site URL, Telegram chat ID, plan selection, bot name. Shows progress: provisioning → deploying → verifying → live. | **P0** |

**Nice-to-Have:**

| Tab | Sidebar Label | Contents | Priority |
|-----|---------------|----------|----------|
| `agent-alerts` | 🔔 Agent Alerts | Aggregated alerts from all agents (critical issues found, etc.) | P1 |
| `agent-settings` | (sub-view) | Per-agent: GSC property, GA4 property, notification level, token budget | P2 |

### C2. New API Endpoints (Proxy Layer)

The seomcp.dev API should **proxy/wrap** the Agent SaaS API, NOT expose it directly. Reasons:
- Agent SaaS uses single shared API key (no per-user auth)
- seomcp.dev already has Clerk auth + user context
- Need to map internal customer IDs to seomcp.dev user IDs

**New endpoints on seomcp.dev (`/dashboard/api/agents/*`):**

| Method | Endpoint | Purpose | Proxies To |
|--------|----------|---------|------------|
| GET | `/dashboard/api/agents` | List user's agents | Agent API: `GET /api/customers?status=active` (filtered by user) |
| POST | `/dashboard/api/agents/provision` | Provision new agent | Agent API: `POST /api/provision` |
| POST | `/dashboard/api/agents/:id/deprovision` | Teardown agent | Agent API: `POST /api/deprovision` |
| GET | `/dashboard/api/agents/:id` | Agent detail | Agent API: `GET /api/customers/:id` |
| GET | `/dashboard/api/agents/:id/usage` | Agent usage & audits | Agent API: `GET /api/customers/:id/usage` |
| POST | `/dashboard/api/agents/deploy` | Deploy to Hetzner | Agent API: `POST /api/deploy` |
| GET | `/dashboard/api/agents/deploy/:serverId/verify` | Check deploy status | Agent API: `GET /api/deploy/:serverId/verify` |
| DELETE | `/dashboard/api/agents/deploy/:serverId` | Destroy deployment | Agent API: `DELETE /api/deploy/:serverId` |
| GET | `/dashboard/api/agents/deploy` | List deployments | Agent API: `GET /api/deploy` |

### C3. Auth Changes

**Key question:** Do agent customers use the same auth as MCP customers?

**Recommendation: YES — Unified auth.**

- Same Clerk account, same user table in seomcp.dev
- When a user provisions an agent, a record is created in the Agent SaaS DB with a reference back to their seomcp.dev `userId`
- The Agent SaaS `customers.email` field maps to the seomcp.dev `users.email`

**What needs to change:**

1. **Agent SaaS customers table needs a `seomcp_user_id` column** (or the mapping is done via email)
2. **seomcp.dev users table needs an `agent_customer_ids` JSON column** (or a join table)
3. **Better approach:** A new join table `user_agent_mappings` in seomcp.dev DB:
   ```sql
   CREATE TABLE user_agent_mappings (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     agent_customer_id TEXT NOT NULL, -- ID in Agent SaaS DB
     agent_saas_url TEXT NOT NULL DEFAULT 'http://localhost:4100',
     created_at INTEGER NOT NULL
   );
   ```
4. The proxy layer uses this mapping to:
   - Filter `GET /api/customers` to only show the current user's agents
   - Verify ownership before any agent operation

### C4. Database Changes

**Option A: Shared DB** (single SQLite file with both schemas)
- ❌ Different ORMs (Drizzle vs raw bun:sqlite)
- ❌ Coupling — changes to one system break the other
- ❌ Agent SaaS may run on different server

**Option B: Separate DBs with mapping table** ✅ RECOMMENDED
- seomcp.dev keeps its SQLite DB unchanged
- Agent SaaS keeps its SQLite DB unchanged  
- seomcp.dev adds a `user_agent_mappings` table to map users → agent customer IDs
- Proxy layer in seomcp.dev calls Agent SaaS API and uses mapping for access control
- Cleanest separation — Agent SaaS can move to a remote server later without any seomcp.dev DB changes

**Minimal schema additions to seomcp.dev:**

```sql
-- Maps seomcp.dev users to Agent SaaS customers
CREATE TABLE user_agent_mappings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  agent_customer_id TEXT NOT NULL UNIQUE,
  site_url TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'starter',
  status TEXT NOT NULL DEFAULT 'provisioning',
  hetzner_server_id INTEGER,         -- If using Hetzner deploy
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_user_agent_user ON user_agent_mappings(user_id);
```

### C5. Billing Changes

**Current state:**
- seomcp.dev: Lemon Squeezy store with MCP Pro/Agency variants
- Agent SaaS: Own LS webhook handler with plan mapping (`"SEO Agent Starter"` etc.)

**Question:** One LS product with variants, or two separate products?

**Recommendation: Two separate products, same LS store.**

Reasoning:
- MCP and Agents are different products with different pricing
- MCP is $29/mo for API calls; Agents will likely be $X/mo per agent
- Different cancellation flows (cancelling MCP ≠ cancelling agent)
- Same store = same customer portal, same payment methods
- Same Clerk account = user sees both products in their dashboard

**Implementation:**
1. Create new LS product: "SEO Agent" with variants (Starter, Pro, Agency, Founding)
2. Add new env vars: `LEMONSQUEEZY_AGENT_STARTER_VARIANT_ID`, `LEMONSQUEEZY_AGENT_PRO_VARIANT_ID`, etc.
3. Agent checkout flow: dashboard → `/api/billing/agent-checkout` → creates LS checkout with `custom: { user_id, telegram_chat_id, site_url }` → LS webhook → Agent SaaS `/webhooks/lemonsqueezy`
4. **LS webhook routing:** The Agent SaaS already has its own LS webhook endpoint. Two options:
   - **Option A:** seomcp.dev receives ALL LS webhooks, inspects product/variant, routes to Agent SaaS API if it's an agent subscription → cleaner, single webhook URL
   - **Option B:** Configure LS to send agent-product webhooks to Agent SaaS directly → simpler, but two webhook URLs in LS config
   - **Recommended: Option A** — central webhook handling, easier to debug

### C6. UI/UX Flow: User Journey

**"I want an agent" → "Agent monitoring my site on Telegram":**

```
1. User is on seomcp.dev/dashboard (already logged in via Clerk)
   └── Clicks "🤖 SEO Agents" in sidebar

2. Agent List View (empty state)
   └── Shows: "No agents yet. Deploy your first SEO agent."
   └── Button: "Deploy Agent" (amber CTA)

3. Deploy Agent Modal/View
   ├── Step 1: Site URL (required) — "What site should the agent monitor?"
   ├── Step 2: Telegram Setup
   │   ├── "Create a Telegram bot via @BotFather" (instructions/link)
   │   ├── Input: Telegram Bot Token
   │   └── Input: Your Telegram Chat ID (with helper to find it)
   ├── Step 3: Plan Selection
   │   ├── Starter ($X/mo) — Daily audit, basic alerts
   │   ├── Pro ($Y/mo) — 6-hourly, deep GSC integration
   │   └── Agency ($Z/mo) — 4-hourly, competitor monitoring
   └── Step 4: Review & Deploy
       └── Button: "Deploy & Subscribe" → Lemon Squeezy checkout overlay

4. Provisioning Progress View
   ├── ✅ Payment confirmed
   ├── ⏳ Provisioning agent...
   ├── ⏳ Starting bot...
   ├── ✅ Bot is live! (@your_bot on Telegram)
   └── "Send /start to your bot to begin"

5. Agent Detail View (post-deploy)
   ├── Status: 🟢 Active
   ├── Health Score: 85/100 (from last audit)
   ├── Last Audit: 2h ago
   ├── Token Usage: 2,340 / 5,000 today
   ├── Audit History (chart + table)
   └── Actions: Pause | Change Plan | Destroy
```

**Deployment mode decision:**

The Agent SaaS has TWO provisioning paths:
1. **Local multi-tenant** (`POST /api/provision`) — Agent runs on the control plane server, shared OpenClaw gateway
2. **Hetzner dedicated** (`POST /api/deploy`) — Agent gets its own Hetzner cloud server

For MVP, recommend **local multi-tenant** (cheaper, faster provisioning, easier to manage). Hetzner deploy is for scale/isolation later.

---

## D. Reuse vs Build From Scratch

### Can Be REUSED (Shared)

| Component | Location | Reuse Strategy |
|-----------|----------|----------------|
| **Clerk Auth** | `auth/clerk.ts` | Same Clerk instance, same user table. Agent tabs just need the same `getSessionHybrid()`. |
| **User Management** | `db/schema.ts` (users table) | Same user record. Add `user_agent_mappings` join table. |
| **Dashboard Layout** | `dashboard/app.html` | Add new sidebar nav items + new tab panels. Same CSS design system. |
| **Billing Infrastructure** | `billing/lemonsqueezy.ts` | Same `createCheckout()` function, just with different variant IDs. |
| **LS Webhook Handler** | `billing/webhooks.ts` | Extend to detect agent product webhooks and forward to Agent SaaS. |
| **Design System** | CSS variables in dashboard | Same `--amber`, `--sage`, `--coral` palette, same card/badge/button styles. |
| **Rate Limiting** | `middleware/rate-limit-ip.ts` | Reuse for agent API proxy endpoints. |
| **Toast/Modal System** | Dashboard JS | Same patterns for agent deploy modal, confirm dialogs. |

### Must Be BUILT From Scratch

| Component | Estimated Complexity | Description |
|-----------|---------------------|-------------|
| **Agent List Tab** | Medium | New HTML tab panel, JS to call `/dashboard/api/agents`, render cards with status badges |
| **Agent Detail Sub-view** | Medium-High | Health trend chart, audit history table, usage graph (tokens not API calls), config display, action buttons |
| **Agent Deploy Flow** | High | Multi-step form with validation, LS checkout integration, provisioning progress polling |
| **Agent API Proxy Layer** | Medium | New `routes/agents.ts` in seomcp.dev, calls Agent SaaS API with shared API key, maps users to customers |
| **User-Agent Mapping Table** | Low | New Drizzle schema + migration, simple CRUD |
| **Agent Billing Routes** | Medium | `POST /api/billing/agent-checkout`, variant ID config, webhook routing |
| **Provisioning Status Polling** | Low-Medium | Frontend JS that polls `/dashboard/api/agents/deploy/:id/verify` every 5s until ready |
| **Agent Event Stream** | P2 (Not MVP) | Real-time audit/alert events from agents — would need SSE or polling |

---

## E. Proposed Integration Architecture

### System Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                        USER'S BROWSER                          │
│  seomcp.dev/dashboard                                          │
│  ┌──────────┬──────────┬──────────┬──────────┬──────────┐     │
│  │ Overview │ API Keys │ Audits   │ Billing  │ 🤖 Agents│     │
│  └──────────┴──────────┴──────────┴──────────┴────┬─────┘     │
│                                                    │            │
│  Clerk JWT (Bearer token)                          │            │
└────────────────────────────────────────────────────┼────────────┘
                                                     │
                          HTTPS                      │
                                                     ▼
┌─────────────────────────────────────────────────────────────────┐
│                   api.seomcp.dev (Hono)                         │
│                                                                 │
│  Existing Routes:                                               │
│  ├── /dashboard/api/overview     (MCP dashboard data)           │
│  ├── /dashboard/api/keys/*       (API key management)           │
│  ├── /api/billing/*              (LS billing)                   │
│  ├── /mcp                        (MCP protocol endpoint)        │
│  └── ...                                                        │
│                                                                 │
│  NEW Routes (Agent Proxy):                                      │
│  ├── /dashboard/api/agents       → proxies to Agent SaaS API   │
│  ├── /dashboard/api/agents/*     → with user-agent mapping      │
│  └── /api/billing/agent-checkout → LS checkout for agent plans  │
│                                                                 │
│  Auth: Clerk (same as existing)                                 │
│  DB: SQLite (seomcp-saas.db) + new user_agent_mappings table   │
│                                                                 │
│  INTERNAL HTTP calls ──────────────────────────────────────┐    │
│                                                             │    │
└─────────────────────────────────────────────────────────────┼────┘
                                                              │
                         HTTP (localhost:4100)                 │
                         Bearer: SEO_SAAS_API_KEY             │
                                                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                   Agent SaaS Control Plane (Hono)              │
│                   localhost:4100                                │
│                                                                 │
│  ├── /api/provision          (create multi-tenant agent)       │
│  ├── /api/deprovision        (teardown agent)                  │
│  ├── /api/customers/*        (CRUD + usage)                    │
│  ├── /api/deploy             (Hetzner dedicated deploy)        │
│  ├── /api/deploy/:id/verify  (check deploy status)             │
│  └── /webhooks/lemonsqueezy  (agent billing webhooks)          │
│                                                                 │
│  Auth: Single API key (internal only)                          │
│  DB: SQLite (seo-agent.db) — separate from seomcp.dev DB      │
│                                                                 │
│  Provisions agents into:                                        │
│  ├── OpenClaw gateway (agents.json5 + bindings.json5)          │
│  ├── Customer workspaces (~/.openclaw/workspace-cust-*)        │
│  ├── Audit cron jobs (openclaw cron)                           │
│  └── Hetzner Cloud servers (golden snapshot + cloud-init)      │
└─────────────────────────────────────────────────────────────────┘
```

### Key Architecture Decisions

**1. seomcp.dev dashboard calls Agent SaaS API directly? Or proxies?**

→ **PROXY.** The seomcp.dev API wraps Agent SaaS calls. The Agent SaaS API key never leaves the server. The dashboard never talks to Agent SaaS directly.

**2. Where does the Agent DB live?**

→ **SEPARATE.** Agent SaaS keeps its own `seo-agent.db`. seomcp.dev keeps its own `seo-mcp-saas.db` with a small `user_agent_mappings` table for the user→customer link.

**3. How does billing work?**

→ **Two LS products, one store, one webhook URL.** seomcp.dev receives all LS webhooks. It inspects the product/variant:
  - If MCP product → processes in existing `billing/webhooks.ts`
  - If Agent product → forwards to Agent SaaS `/webhooks/lemonsqueezy` (or processes locally and calls Agent SaaS `/api/provision`)

**4. How do they share users?**

→ **By email (and later by `seomcp_user_id`).** When provisioning an agent, seomcp.dev passes the user's email to Agent SaaS. The `user_agent_mappings` table keeps the authoritative link between seomcp.dev `user.id` and Agent SaaS `customer.id`.

### Data Flow: Provision an Agent

```
Browser                  seomcp.dev API              Agent SaaS API
  │                           │                           │
  │ POST /api/billing/        │                           │
  │   agent-checkout          │                           │
  │  { plan: "starter" }      │                           │
  │ ─────────────────────────>│                           │
  │                           │ Creates LS checkout       │
  │ <─── { checkout_url }     │ (custom: user_id,         │
  │                           │  telegram_chat_id,         │
  │ Opens LS checkout overlay │  site_url)                │
  │ ════════════════════════  │                           │
  │ Payment completes         │                           │
  │                           │                           │
  │                     LS Webhook ──────────────────────> │
  │                     (subscription_created)             │
  │                           │                           │
  │                           │ OR (Option A):            │
  │                     LS Webhook ─>│                     │
  │                           │ Route to Agent SaaS ────> │
  │                           │                     POST /api/provision
  │                           │                     { telegram_chat_id,
  │                           │                       site_url, plan }
  │                           │                           │
  │                           │ <── { customer_id,        │
  │                           │      agent_id }           │
  │                           │                           │
  │                           │ INSERT user_agent_mappings│
  │                           │                           │
  │ Poll: GET /dashboard/     │                           │
  │   api/agents/:id          │                           │
  │ ─────────────────────────>│ GET /api/customers/:id ──>│
  │                           │ <── { status: "active" }  │
  │ <── { status: "active",   │                           │
  │      health_score: null } │                           │
  │                           │                           │
  │ "Your agent is live! 🎉"  │                           │
```

### Implementation Priority

**Phase 1 (MVP) — Get agents visible in dashboard:**
1. Add `user_agent_mappings` table to seomcp.dev schema
2. Create `routes/agents.ts` proxy layer (5 key endpoints)
3. Add "🤖 SEO Agents" tab to dashboard HTML
4. Build agent list view (cards with status)
5. Build simple provision form (site URL + Telegram chat ID)
6. Wire up to existing Agent SaaS `/api/provision` endpoint

**Phase 2 — Billing integration:**
1. Create Agent product in Lemon Squeezy
2. Add agent checkout route
3. Route agent webhooks through seomcp.dev
4. Deploy flow with progress polling

**Phase 3 — Rich dashboard:**
1. Agent detail view (health charts, audit history)
2. Hetzner deploy option in UI
3. Agent settings (GSC/GA4 connection, notification levels)
4. Agent alerts aggregation

---

## Summary for Barnacle

**TL;DR:**

1. **Auth:** Reuse Clerk. Same user table. Add `user_agent_mappings` join table.
2. **API:** Proxy pattern. New `routes/agents.ts` in seomcp.dev wraps Agent SaaS API calls.
3. **DB:** Keep separate. Small mapping table in seomcp.dev DB links users to agent customers.
4. **Billing:** Two LS products, same store. Central webhook routing in seomcp.dev.
5. **UI:** 3 new dashboard tabs (agent list, detail, deploy). Reuse existing design system.
6. **Build effort:** ~40% reuse (auth, billing infra, UI framework), ~60% new code (proxy layer, 3 views, deploy flow).

**Biggest risks:**
- Webhook routing complexity (two products, one LS store, need to distinguish)
- Provisioning flow UX (Telegram setup is friction — users need BotFather token + chat ID)
- Two separate DBs means eventual consistency (agent status may lag)

**Biggest wins:**
- No auth changes needed (Clerk handles everything)
- Agent SaaS API already exists and works — just need a thin proxy
- Same dashboard, same billing account — users don't need a separate login
