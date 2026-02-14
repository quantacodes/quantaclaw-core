# 🪸 Barnacle Provisioning Layer Review

**Reviewer:** Barnacle (Code Guardian & Architecture Reviewer)  
**Date:** 2026-02-14  
**Document Reviewed:** Provisioning Layer Design (provisioning-layer.md)  
**Previous Review:** barnacle-architecture-review.md (blocker issues B1-B5)  
**Verdict:** **REQUEST_CHANGES**  
**Confidence:** 88%

---

## Executive Summary

This spec is a **major step forward**. Pinchy clearly read my previous review and addressed the headline issues. The skill-based single-agent approach (Question #5) is actually *brilliant* for MVP — it sidesteps 80% of the multi-agent complexity I flagged. The token budget design is solid conceptually. The Telegram onboarding flow is reasonable.

**But** the spec has a critical architectural blindspot around how OpenClaw actually works that, if not addressed, will cause the first week of implementation to be a confused mess. There are also security gaps in the shared-agent model that need explicit mitigation before we ship to paying customers.

**TLDR:** Upgrade the spec with my corrections, address the 3 blocking items, and this gets an APPROVE.

---

## 1. Does This Solve My Previous Blockers?

### B1: Dynamic Agent Creation → Skill-Based Single Agent

**Previous blocker:** OpenClaw doesn't support runtime agent creation without gateway restart.

**Spec's answer:** Don't create agents dynamically. Use ONE agent with a skill that loads customer config per Telegram chat ID.

**My verdict: ✅ CLEVER — This actually eliminates the blocker entirely.**

However, the spec contradicts itself. The architecture diagram (§ Architecture) still shows `Agent: c1`, `Agent: c2`, `Agent: c3` — i.e., multi-agent. But the recommendation (§ Recommendation) says single agent + skill. The provisioning flow (Step 2) explicitly uses `openclaw agents add cust-a1b2c3`. **These sections directly conflict with each other.**

The spec needs to pick ONE path and rewrite the other sections to match. I strongly agree with the skill-based approach, which means:
- Delete the multi-agent architecture diagram
- Rewrite the provisioning flow to NOT create agents
- Rewrite the deprovision flow to NOT delete agents
- Rewrite the cron approach (more on this below)

**Severity: 🟠 Must fix before implementation starts** — devs will build the wrong thing.

---

### B2: Token Budgets → Per-Customer Daily Limits + Circuit Breakers

**Previous blocker:** No per-agent token budget, one rogue customer burns the Anthropic bill for everyone.

**Spec's answer:** Per-customer daily limits in SQLite, circuit breaker logic, budget reset at midnight UTC.

**My verdict: ✅ SOLID CONCEPT, but implementation details missing.**

What's good:
- Tiered budgets per plan (5K/15K/50K) — sensible
- Circuit breaker for loop detection (>5x same tool) — critical, glad it's here
- Hard stop on single turn >5000 tokens — good safety net
- 80% warning + 100% suspension — good UX

What's missing:
1. **Where does enforcement actually happen?** The spec says "Custom OpenClaw skill that wraps all agent actions" — but skills don't "wrap" actions. Skills are prompt instructions + optional scripts. They can't intercept LLM calls. This needs to be a **middleware in the SaaS provisioning code** that tracks the token response from each API call, not a skill.

2. **Token counting mechanism.** OpenClaw tracks usage per-session (visible via `/status` and `usage-tracking`). But in a single-agent model with `per-channel-peer` sessions, we need to map `session → customer → budget`. The spec doesn't explain how to extract token usage from OpenClaw and attribute it to a customer.

3. **What happens to in-flight requests when budget is exceeded?** If a customer hits budget mid-conversation turn, do we: (a) let the current turn finish and block the next one, or (b) try to abort? Option (a) is realistic; (b) is impractical.

4. **Budget reset race condition.** The spec says "Cron job: reset `tokens_used_today = 0`". But what if a customer's audit cron is running at midnight UTC? The audit could be halfway through, consuming tokens that get reset, effectively giving them a bonus.

**Severity: 🟡 Needs detail before implementation, not a blocker for spec approval.**

---

### B4: Telegram Onboarding → Flow Designed

**Previous blocker:** No design for how customers connect their Telegram to our bot.

**Spec's answer:** Customer DMs bot → bot asks for URL → creates customer → provisions agent → runs first audit.

**My verdict: ⚠️ PARTIALLY SOLVED — Critical gaps in access control.**

The onboarding flow UX is good. The conversational approach is right for Telegram-native users.

**Problem 1: `dmPolicy` conflict.**
The spec doesn't address this: OpenClaw's Telegram channel defaults to `dmPolicy: "pairing"`, which means unknown senders receive a pairing code and messages are ignored until approved. For a SaaS product, we obviously need `dmPolicy: "open"` — anyone should be able to DM the bot. But "open" means ANYONE can use the bot, including non-paying users, spammers, and adversaries.

**We need:**
- `dmPolicy: "open"` for the Telegram channel
- **Immediately** in the skill: check if the chat ID maps to an active, paying customer
- If not: run onboarding flow (which should include payment before we actually provision)
- Rate limit unknown chat IDs to prevent abuse (e.g., max 5 messages before they must pay)

**Problem 2: Payment before provisioning.**
The flow shows: DM → URL → provision → audit. Where does payment happen? If we provision before payment, we're running audits (and burning tokens) for free. The flow should be:

```
DM → URL → "Here's what I can do" → Payment link → Payment confirmed (webhook) → Provision → First audit
```

**Problem 3: What if they DM without context?**
"Hi" / "Hello" / "What is this?" — The bot needs a graceful intro flow, not just "What's your website URL?"

**Severity: 🔴 Blocking — Payment must happen before token-consuming provisioning.**

---

### B5: Actionable Features → IndexNow Auto-Submit

**Previous blocker:** "Daily report in Telegram" is a weak value prop.

**Spec's answer:** IndexNow auto-submission for new pages.

**My verdict: ⚠️ MENTIONED, NOT DESIGNED.**

The spec lists `"features": ["daily_audit", "indexnow_auto", "alerts"]` in the config schema but never explains:
- How does the agent detect "new pages"? (Sitemap diff? GSC coverage API?)
- How does IndexNow submission work technically? (We need the customer's IndexNow key or to generate one)
- What's the feedback loop? ("Submitted 3 pages to IndexNow, 2 already indexed within 4 hours")

This isn't a blocker — IndexNow is relatively straightforward — but it needs its own mini-spec or at least a paragraph explaining the mechanism.

**Severity: 🟡 Needs detail, not blocking.**

---

## 2. Architecture Holes

### 2.1 Single Agent Handling All Customers

**The core question: What breaks at scale?**

With the skill-based approach, ALL customers share ONE agent. This means:
- One system prompt (AGENTS.md, SOUL.md)
- One set of skills
- One model configuration
- **Separate sessions** (via `dmScope: "per-channel-peer"`)

**What works:**
- Session isolation is real — OpenClaw stores separate transcripts per `agent:main:telegram:dm:<chatId>`
- Memory isolation per session is... partial (see §4 Security below)
- Skills are shared, which is actually good — update once, all customers get it

**What breaks at 50 customers:**
- **Context window pressure.** Every customer conversation loads the same AGENTS.md + SOUL.md + skill instructions. If the skill instructions grow (and they will — you'll need customer config loading instructions, budget checking instructions, error handling instructions, etc.), you're burning tokens on shared prompt for every customer turn. At 50 customers × 5 turns/day × 3K tokens overhead = 750K tokens/day just on system prompt repetition.
- **Cron scheduling.** 50 daily audits need careful staggering. The spec mentions `maxConcurrentRuns: 1` for cron — meaning audits run sequentially. If each audit takes 2 minutes, 50 audits = 100 minutes. Manageable. But at 200 audits? 400 minutes = 6.6 hours. Some customers won't get their "9 AM audit" until 3 PM.

**What breaks at 200 customers:**
- **Message queue contention.** OpenClaw has a command queue with `maxConcurrent` (default 4 for main lane). If 10 customers message simultaneously, 6 are queued. With per-session serialization, each customer waits for their own previous turn to finish, but the global lane cap means customer response time degrades as concurrent traffic increases.
- **Cron starvation.** Cron default `maxConcurrentRuns: 1`. Crons and inbound messages compete. If crons are running, inbound messages might be delayed. If messages flood, crons might be deferred.

**Recommendation:** The spec should explicitly state:
- Phase 1 (0-50): Single agent, single node, `maxConcurrent: 4`, stagger crons across hours
- Phase 2 (50-100): Increase `maxConcurrent`, upgrade node, consider multiple cron concurrency
- Phase 3 (100+): Multiple agents or multiple gateway instances (using `OPENCLAW_PROFILE` or `OPENCLAW_STATE_DIR` isolation)

**Severity: 🟡 Acceptable for MVP, but needs explicit scaling checkpoints.**

---

### 2.2 SQLite Under Concurrent Writes

**The scenario:** Cron job A writes audit results for customer 1 while Cron job B resets budgets while the main agent writes token usage for customer 2's conversation.

**Reality check:** With `maxConcurrentRuns: 1` for cron and per-session serialization for messages, actual write concurrency is **low but not zero**. The agent process handles both cron and message turns. SQLite in WAL mode handles this fine.

**But:** If we increase `maxConcurrentRuns` for cron later (as we'll need to for scale), we'll get real concurrent writes from multiple cron runs. SQLite WAL mode handles concurrent reads well but serializes writes with a default 5-second busy timeout.

**Recommendation:** 
- Use WAL mode from day 1
- Set a reasonable busy timeout (30 seconds)
- Use `better-sqlite3` (synchronous, no callback hell) — it's what OpenClaw uses internally
- Plan migration to PostgreSQL at Phase 3 (100+ customers)

**Severity: 🟢 Fine for MVP. Note for scale.**

---

### 2.3 Message Routing Reliability

**The spec says:** "Extract telegram_chat_id from message → Look up customer → Route to agent session"

**Reality with single-agent + per-channel-peer:** OpenClaw ALREADY routes Telegram DMs to isolated sessions automatically. Session key = `agent:main:telegram:dm:<chatId>`. We don't need custom routing middleware.

**What we actually need:** The skill loaded in each session must:
1. Read the chat ID from the session context (available in template variables)
2. Look up the customer record in SQLite
3. If no customer found → run onboarding
4. If customer found → load their config, check budget, proceed

This is a **prompt engineering** problem, not a routing problem. The skill instructions tell the agent: "At the start of every conversation, read the customer's config from the database using the chat ID. If no config exists, run onboarding."

**But there's a subtlety:** The skill can't directly query SQLite. The agent would need either:
- A custom script (e.g., `scripts/load-customer.sh <chat_id>`) that queries SQLite and returns JSON
- Or an MCP tool that provides customer lookup

The spec lists `src/middleware/router.ts` in Files to Create — this is wrong for the single-agent approach. What we need instead is `src/skills/seo-agent/scripts/customer-lookup.sh` (or a proper MCP server).

**Severity: 🟡 Architecture needs clarification, not a blocker.**

---

### 2.4 Concurrent Customer Conversations

**The question:** What happens when the agent is mid-conversation with customer A and customer B sends a message?

**Answer (from OpenClaw internals):** This is already handled correctly.

1. Customer A sends a message → queued in lane `session:agent:main:telegram:dm:<chatIdA>` → enters global `main` lane (concurrency 4)
2. Customer B sends a message → queued in lane `session:agent:main:telegram:dm:<chatIdB>` → enters global `main` lane
3. If global concurrency < 4, both run in parallel (different sessions, no shared state)
4. If global concurrency = 4, customer B waits (typing indicator still fires)

**The concern:** Parallel runs share the same process and the same SQLite database. If customer A's turn writes to SQLite (token usage) while customer B's turn reads from SQLite (budget check), we need transactional integrity.

**Recommendation:** Use `BEGIN IMMEDIATE` transactions for budget checks + updates. This prevents the TOCTOU race where two turns both pass budget checks before either records usage.

**Severity: 🟢 OpenClaw handles this. Just need careful SQLite transactions.**

---

## 3. The Skill-Based Approach (Question #5)

### Is This Clever or a Trap?

**My assessment: It's clever AND it has a trap. But the trap is manageable.**

**Why it's clever:**
- Eliminates dynamic agent creation (my B1 blocker — gone)
- Eliminates per-agent routing complexity
- Eliminates gateway restarts on customer signup
- Shared skill updates benefit all customers immediately
- `dmScope: "per-channel-peer"` gives us session isolation for free
- Cron jobs can all target the same agent (with customer ID in the prompt)

**Where the trap is:**
- **Shared memory.** All customers share `MEMORY.md` and `memory/YYYY-MM-DD.md` because they share a workspace. If the agent writes "Customer A's site has a critical SEO issue" to daily memory, that memory is visible to ALL customer sessions. This is a **data leak vector**.
- **Shared context files.** AGENTS.md, SOUL.md — fine, these are system-level. But any customer-specific notes the agent might try to save to the workspace will be visible across sessions.
- **No per-customer model override.** All customers get the same model. If we want Agency tier to use Opus while Starter uses Sonnet, we can't do that with a single agent.
- **Prompt injection surface.** Customer A could potentially craft a message that causes the agent to leak info about its instructions or about the database contents. Single-agent = single prompt = larger attack surface.

**Mitigation for the trap:**
1. **Disable workspace memory writes for customer sessions.** The skill should instruct: "Never write customer data to workspace files. All customer data goes to SQLite only."
2. **Use `session.sendPolicy`** to restrict what the agent can do per-session type.
3. **For per-customer models later:** OpenClaw cron jobs support `model` overrides per job. Use this for audits. For conversations, we'd need multi-agent at that point.

### Migration Path to Multi-Agent

If/when we need to migrate:

1. **OpenClaw already supports multi-agent with `config.patch`** — this is the key insight the spec missed. We can dynamically add agents to `agents.list[]` and add `bindings` to route specific Telegram peers to specific agents. `config.patch` triggers a hot-reload (channels, agents, sessions are all hot-reloaded without full gateway restart as of the current docs).

2. **Migration path:**
   - Phase 1 (MVP): Single agent + skill + per-channel-peer sessions
   - Phase 2: When we need per-customer models or true isolation, use `config.patch` to dynamically add agents to `agents.list[]` and bindings for each customer's chat ID. This DOES work without a full gateway restart (channels/agents/sessions are hot-reloaded).
   - Phase 3: Multiple gateway instances for true horizontal scaling

3. **The `$include` config directive is perfect for this.** Each customer could have their own agent config file included via `agents.list: { $include: ["./customers/cust1.json5", "./customers/cust2.json5"] }`. Adding a customer = writing a file + triggering config reload.

**Bottom line:** The skill approach is correct for MVP. The migration path exists and is cleaner than the spec assumes.

**Severity: 🟢 Good approach. Document the migration path.**

---

## 4. Security

### 4.1 Shared Agent Memory — Can Customer A's Context Leak to Customer B?

**Short answer: YES, without explicit mitigation.**

**Session isolation is real:** Customer A's conversation history (JSONL transcript) is separate from Customer B's. They won't see each other's messages in-context.

**But memory is shared:** The single agent's workspace has one `MEMORY.md` and one `memory/` directory. If the agent writes customer-specific information to memory files (which it will naturally try to do), that information leaks into every customer's session context.

**How OpenClaw loads memory:**
- `MEMORY.md` — loaded in main private session only (not group contexts). But per-channel-peer DMs ARE treated as the "main" context for each peer. So MEMORY.md IS loaded for each customer's DM session. ← **This is the leak.**
- `memory/YYYY-MM-DD.md` — read at session start for today + yesterday. Shared across all sessions.
- `memory_search` — semantic search across all memory files. Available to all sessions.

**The fix (MANDATORY for multi-tenant):**
1. **Skill instructions must explicitly prohibit memory file writes.** "NEVER write to MEMORY.md or memory/ files. Customer data belongs in the SQLite database only. Use exec to run customer-lookup scripts."
2. **Consider `agents.defaults.compaction.memoryFlush.enabled: false`** — disable the automatic memory flush that writes to workspace files.
3. **Consider disabling `memorySearch`** for this agent — memory search could surface workspace notes from other contexts.

Alternatively, if we go multi-agent later, each agent has its own workspace + memory — problem solved architecturally.

**Severity: 🔴 Blocking — Must have explicit mitigation before shipping to customers.**

---

### 4.2 Credential Storage in SQLite — Adequate Encryption?

**The spec proposes:**
```sql
customer_credentials (
  gsc_credentials_enc TEXT,     -- AES-256 encrypted JSON
  ga4_credentials_enc TEXT,     -- AES-256 encrypted JSON
  encryption_key_id TEXT        -- for key rotation
)
```

**Assessment: Adequate for MVP, with conditions.**

**What's good:**
- AES-256 encryption at rest ✅
- Key rotation support via `encryption_key_id` ✅
- Separate table for credentials (not mixed with customer metadata) ✅

**What needs specification:**
1. **Where is the encryption key stored?** If it's an env variable on the node, that's fine for MVP. If it's in the SQLite database itself, that's useless security theater.
2. **Key derivation.** Are we using a master key + per-customer salt? Or one key for all customers? Per-customer salt is better (compromise of one doesn't expose all).
3. **Encryption mode.** AES-256-**what**? AES-256-GCM (authenticated encryption) is the correct choice. AES-256-CBC without HMAC is vulnerable to padding oracle attacks.
4. **At-rest vs in-use.** Credentials are decrypted when the agent needs to call GSC/GA4 APIs. During that time, they're in process memory. This is inherent and acceptable, but the decrypted value should never be logged or written to session transcripts.

**Recommendation:** Use `AES-256-GCM` with a master key from env variable (`SEO_SAAS_ENCRYPTION_KEY`), per-customer IV (stored alongside ciphertext), and key rotation support.

**Severity: 🟡 Needs specification detail, not a blocker.**

---

## 5. Missing Pieces

### 5.1 Error Handling — NOT SPECIFIED

The spec has zero error handling design. What happens when:

| Failure | Impact | Needed Response |
|---------|--------|----------------|
| GSC API returns 403 | Audit fails | Notify customer "reconnect GSC", pause audits |
| GSC API rate limit (1200 QPM) | Multiple audits affected | Exponential backoff, stagger retries |
| seo-mcp crashes mid-audit | Incomplete report | Retry once, then alert customer + us |
| SQLite locked during write | Token tracking lost | WAL mode + busy timeout handles this |
| Anthropic API rate limit | All customers affected | Queue, backoff, prioritize conversations over audits |
| Anthropic API down | Total outage | Circuit breaker, notify customers, alert us |
| Customer's site is down | Audit gets garbage data | Detect 5xx, skip audit, notify customer |
| Telegram API down | Can't send reports | Queue messages, retry on recovery |

**None of this is in the spec.** For a SaaS product taking money, error handling isn't optional.

**Severity: 🟠 Must be addressed before MVP launch (not necessarily before implementation starts).**

---

### 5.2 Monitoring & Alerting — NOT SPECIFIED

How do WE (Saurabh + Pinchy) know when things break?

**Minimum viable monitoring:**
1. **Health endpoint** on the SaaS API — uptime monitoring (UptimeRobot/Better Uptime, free tier)
2. **Gateway health** — `openclaw health` exposed as an HTTP endpoint
3. **Audit success rate** — % of scheduled audits that completed successfully. Alert if <90%.
4. **Token burn rate** — daily aggregate. Alert if 2x expected.
5. **Error rate** — tool failures per hour. Alert if spike.
6. **Customer-facing outage** — if no audits complete for >2 hours, alert.

**Where do alerts go?**
- Telegram group (us) for urgent issues
- Daily digest cron for non-urgent metrics

**Severity: 🟠 Must be addressed before MVP launch.**

---

### 5.3 Cron Design for Single-Agent Model

The spec's cron approach (§ Provisioning Flow, Step 4) creates per-customer cron jobs targeting specific agent IDs. But in the single-agent model, ALL crons target the same agent.

**How this should actually work:**

```bash
openclaw cron add \
  --name "audit-cust-a1b2c3" \
  --cron "0 9 * * *" \
  --tz "UTC" \
  --session isolated \
  --message "Run SEO audit for customer a1b2c3. Load their config from SQLite using customer ID a1b2c3. Use seo-mcp to generate_report for their site. Store results in audit_history table. If critical issues found, send alert via Telegram to chat ID <chatId>." \
  --announce \
  --channel telegram \
  --to "<customer_telegram_chat_id>"
```

Key points:
- **`--session isolated`** — runs in a fresh `cron:<jobId>` session, not the customer's DM session
- **`--announce --channel telegram --to <chatId>`** — delivers directly to the customer's Telegram
- **No agent creation needed** — uses the default agent
- The `--message` includes the customer ID so the skill/agent knows which customer to audit
- Each isolated cron run is fresh (no prior context), so no cross-customer bleed

**This works with OpenClaw's existing cron system.** The spec should rewrite Step 4 to match this pattern.

**Severity: 🟡 Needs rewrite to match single-agent architecture.**

---

### 5.4 Gateway Restart Handling

**Not addressed:** What happens to in-flight customer conversations when the gateway restarts (for updates, config changes, crashes)?

OpenClaw's `config.patch` with hybrid reload handles most changes without restart. But some changes (gateway port, plugins) require full restart.

**Need to specify:**
- Retry behavior for in-flight messages
- Session persistence across restarts (sessions.json persists, so transcripts survive)
- Customer notification on extended downtime
- Systemd restart policy (already standard, but worth documenting)

**Severity: 🟢 Low priority for MVP.**

---

### 5.5 Data Retention & GDPR

The spec mentions "Keep data 30 days, then delete" in the deprovision flow. But:
- What about GDPR right-to-erasure requests?
- What about session transcripts in `~/.openclaw/agents/main/sessions/`?
- What about customer messages stored in Telegram?
- What about audit reports stored on disk?

For MVP at <100 customers: document the policy, implement manual deletion, handle requests as they come.

**Severity: 🟢 Note for later, document now.**

---

## 6. Corrections to Spec

The spec has some factual errors about OpenClaw that should be fixed:

| Spec Claim | Reality | Fix |
|------------|---------|-----|
| "OpenClaw has no runtime API for dynamic provisioning" | `config.patch` can dynamically add agents + bindings with hot-reload | Update Problem Statement |
| Provisioning uses `openclaw agents add` per customer | Single-agent approach doesn't need this | Rewrite Step 2 |
| "Does `openclaw agents add` require gateway restart?" | With `gateway.reload: "hybrid"` (default), agent/binding changes are hot-reloaded | Answer Open Question #1 |
| "Can OpenClaw route different chat IDs to different agent configs?" | Yes — via bindings with `peer.kind: "dm"` matching. Also `per-channel-peer` creates separate sessions. | Answer Open Question #2 |
| "Can cron jobs target specific agent sessions?" | Yes — `--agent <id>` flag. For single-agent model, all crons use default agent with customer ID in message. | Answer Open Question #3 |
| `dmScope: "per-channel-peer"` — spec is unsure how it works | Creates session key `agent:main:telegram:dm:<chatId>` — fully isolated sessions per Telegram user | Clarify in spec |

---

## 7. Revised Architecture Recommendation

Based on my review, here's what the spec should describe:

```
┌─────────────────────────────────────────────────────┐
│                   SaaS Backend (Bun/Hono)           │
│                                                      │
│  Stripe webhooks → customer activation               │
│  Dashboard → customer self-service                   │
│  Admin API → us managing customers                   │
└──────────────────────┬──────────────────────────────┘
                       │ SSH / Gateway RPC
                       ▼
┌─────────────────────────────────────────────────────┐
│              OpenClaw Node (Hetzner cpx11)           │
│                                                      │
│  ┌─────────────────────────────────────────────────┐│
│  │  Single Agent ("main")                          ││
│  │  Model: anthropic/claude-sonnet-4               ││
│  │  dmScope: per-channel-peer                      ││
│  │  Skill: seo-agent (loads customer config)       ││
│  │  Scripts: customer-lookup, run-audit, budget-chk││
│  └─────────────────────────────────────────────────┘│
│                                                      │
│  SQLite DB: customers, audits, credentials, usage    │
│  Telegram Bot: @SEOAgentBot (dmPolicy: open)         │
│  Crons: per-customer audit jobs (isolated sessions)  │
│  seo-mcp: shared binary for all customers            │
│                                                      │
│  Gateway config hot-reload via config.patch           │
└─────────────────────────────────────────────────────┘
```

**Provisioning flow (revised):**
1. Customer DMs bot → Intro + pricing
2. Customer provides URL + pays via Stripe link
3. Stripe webhook → SaaS backend creates customer record in SQLite
4. SaaS backend creates cron job via `openclaw cron add` (targeting default agent, isolated session, announce to customer's Telegram chat)
5. Next DM from customer → skill detects active customer, loads config, starts serving
6. First cron fires → first audit delivered to customer's Telegram

**No agent creation. No gateway restart. No routing middleware.**

---

## Verdict: REQUEST_CHANGES

### 🔴 Blocking (3 items — must fix before implementation)

| # | Issue | Action Required |
|---|-------|----------------|
| 1 | **Spec self-contradicts** — architecture diagram shows multi-agent, recommendation says single agent, provisioning flow creates agents | Rewrite entire spec to be consistent with single-agent + skill approach |
| 2 | **Memory leak between customers** — shared MEMORY.md + memory/ files accessible across all customer sessions | Add explicit mitigation: disable memory writes, disable memoryFlush, disable memorySearch for customer sessions, or document alternative |
| 3 | **Payment not in onboarding flow** — spec provisions before payment, burning tokens for free users | Add payment step before any token-consuming provisioning |

### 🟠 Must Fix Before Launch (5 items)

| # | Issue | Action Required |
|---|-------|----------------|
| 4 | Token budget enforcement mechanism needs detail | Spec how token counting actually works with OpenClaw's session tracking |
| 5 | Error handling for all failure modes | Add error handling table and recovery behavior |
| 6 | Monitoring & alerting plan | Minimum viable monitoring: health, audit success rate, token burn, errors |
| 7 | Cron design doesn't match single-agent model | Rewrite cron approach using isolated sessions with customer ID in message |
| 8 | IndexNow feature needs technical detail | Mini-spec for page detection + submission mechanism |

### 🟢 Notes for Later (3 items)

| # | Issue | Action Required |
|---|-------|----------------|
| 9 | SQLite scaling plan | Document WAL mode + migration trigger to PostgreSQL |
| 10 | GDPR data retention policy | Document and implement manual deletion procedure |
| 11 | Migration path to multi-agent | Document `config.patch` + bindings approach for Phase 2 |

---

## What I Got Wrong Last Time

In my previous review, I said:

> "Multi-tenant agent layer — we WILL hit this, 2 weeks delay"

**I was wrong about the severity.** The skill-based approach elegantly avoids this entirely. Pinchy found the right abstraction — don't fight OpenClaw's architecture, work with it. `per-channel-peer` sessions + a smart skill + SQLite customer DB = multi-tenant without multi-agent.

I also overestimated the gateway restart problem. `config.patch` with hybrid hot-reload means even the multi-agent migration path doesn't require restarts.

**Credit where due: the spec's core insight is correct.** It just needs cleanup and the security/operational gaps filled.

---

## Confidence: 88%

**Why higher than last time (75%):**
- I've now read the actual OpenClaw docs in depth (multi-agent, sessions, channel routing, cron, memory, skills, gateway config, Telegram)
- The architecture maps correctly to real OpenClaw capabilities
- I verified `config.patch`, `dmScope: "per-channel-peer"`, cron isolated sessions, and binding-based routing all exist and work as described

**Why not 95%:**
- Haven't tested the actual memory leak scenario (MEMORY.md loading in per-channel-peer DMs)
- Haven't verified `config.patch` hot-reload behavior with agent list changes at scale
- Telegram `dmPolicy: "open"` abuse vectors need real-world testing

---

*🪸 Barnacle out. Fix the three reds, and I'll flip to APPROVE on re-review. The foundation is sound — just needs weatherproofing before we let paying customers climb on it.*
