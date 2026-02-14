# SEO Agent SaaS — Roadmap

*Last updated: 2026-02-14 23:15 IST*

---

## Architecture

```
Customer → seomcp.dev dashboard (Clerk auth)
              ├── MCP tools (Rust binary, 37 tools) — $29/mo
              ├── Google creds (upload JSON now / OAuth later)
              └── Agent management (proxy to Agent SaaS API)
                    ↓
           Agent SaaS API (:4100) — independent backend
              ├── 81 tests, multi-platform ready
              ├── Deploy to Hetzner (golden snapshot v4)
              ├── Injects: Anthropic key, TG token, seomcp API key
              ├── Stale server reaper (60s interval)
              └── Consumed by: seomcp.dev, QuantaClaw (future)
                    ↓
           Customer's Agent Bot (Hetzner CPX11, $4.99/mo)
              ├── OpenClaw + Telegram + Sonnet
              ├── seomcp API key → calls api.seomcp.dev/mcp
              ├── 4 templates: SOUL.md, AGENTS.md, TOOLS.md, HEARTBEAT.md
              ├── seo-tools skill for MCP tool access
              └── Autonomous: daily audit, weekly report, alerts
```

---

## Phase 1: Core Backend ✅ COMPLETE

*Completed: Feb 14, 2026*

| # | Task | Commit | Review |
|---|------|--------|--------|
| 1 | Deploy endpoint (Hetzner via API) | `4764a5f` | ✅ Barnacle |
| 2 | Shell injection + token leak fix | `42a2a9e` | ✅ Barnacle |
| 3 | Cloud-init HOME fix | `f2e2c30` | — |
| 4 | Phase 1: 4 critical security fixes | `67d4099` | ✅ Barnacle |
| 5 | Phase 2: 10 hardening fixes | `fa528fa` | ✅ Barnacle |
| 6 | Phase 3: 4 optimization fixes | `d98ef6b` | ✅ Barnacle |
| 7 | Watchdog cron absolute path fix | `23a8524` | ✅ Barnacle |
| 8 | Rollback + stale server reaper | `43ae605` | ✅ Barnacle |
| 9 | Schema fix (duplicate table) | `407d856` | ✅ Barnacle |
| 10 | Multi-platform readiness | `94eea3b` | ✅ Barnacle |

**Totals:** 81 tests, tsc clean, 10 commits, all reviewed

---

## Phase 2: Dashboard Integration ✅ COMPLETE

*Completed: Feb 14, 2026*

| # | Task | Commit | Review |
|---|------|--------|--------|
| 1 | seomcp.dev proxy layer (8 endpoints) | `0728b15` | ✅ Barnacle |
| 2 | Proxy fixes (error sanitize, rate limit, idempotency) | `1ce09ad` | ✅ Barnacle |
| 3 | Google service account upload (encrypted) | `cf8a511` | ✅ Barnacle |
| 4 | Google upload security fixes (5 critical) | `6304000` | ✅ Barnacle |
| 5 | Auto API key creation on provision | `8989377` | ✅ Barnacle |
| 6 | API key lifecycle audit logging | `1cb3e5b` | ✅ Barnacle |

**Key decisions:**
- Upload-first for Google creds (OAuth after Google verification)
- Proxy pattern: seomcp.dev wraps Agent SaaS API, key never exposed to frontend
- Auto API key: generate → encrypt → store → inject on deploy → revoke on deprovision

---

## Phase 3: Agent Persona ✅ COMPLETE

*Completed: Feb 14, 2026*

| # | Task | Commit | Review |
|---|------|--------|--------|
| 1 | SEO agent templates (SOUL, AGENTS, TOOLS, HEARTBEAT) | `5168173` | ✅ Barnacle |
| 2 | seomcp API key injection via cloud-init | `2c3d1a7` | ✅ Barnacle |
| 3 | seo-tools skill + OpenClaw config template | `edfce11` | ✅ Barnacle |
| 4 | Cloud-init full template injection (base64) | `82ec272` | ✅ Barnacle |

**Agent capabilities:**
- 37 SEO tools via MCP (api.seomcp.dev)
- Daily automated audits with health score tracking
- Weekly performance reports (GSC + GA4 comparison)
- Alert thresholds: score drop ≥5, indexed pages drop ≥10%, etc.
- Telegram-native interaction

---

## Phase 4: Dashboard UI ⬜ NEXT

*Estimated: 2 days*

### 4.1 Agent List Page
- [ ] `/dashboard/agents` — list all user's agents with status badges
- [ ] Status colors: provisioning (yellow), active (green), suspended (orange), cancelled (grey)
- [ ] "New Agent" button → provision flow
- [ ] Quick actions: view, deprovision

### 4.2 Agent Detail Page
- [ ] `/dashboard/agents/:id` — full agent detail view
- [ ] Health score chart (from audit history)
- [ ] Recent activity / audit results
- [ ] API key info (prefix only, revoke button)
- [ ] Server status (Hetzner)
- [ ] Usage metrics

### 4.3 Agent Deploy Flow
- [ ] Step 1: Enter site URL
- [ ] Step 2: Create Telegram bot (BotFather guide with deep links)
- [ ] Step 3: Enter Telegram token + Anthropic key
- [ ] Step 4: Deploy (shows progress, polls verify endpoint)
- [ ] Step 5: Success — link to bot

### 4.4 Google Creds UI
- [ ] Upload service account JSON (drag & drop)
- [ ] Validate button (tests against GSC)
- [ ] Show discovered properties
- [ ] Delete/replace credential

---

## Phase 5: Golden Snapshot v5 ⬜

*Estimated: 2 hours*

- [ ] Create Hetzner server from v4 snapshot
- [ ] Install/update templates: SOUL.md, AGENTS.md, TOOLS.md, HEARTBEAT.md
- [ ] Install seo-tools skill at `/root/workspace/skills/seo-tools/`
- [ ] Install OpenClaw config template
- [ ] Create data directories (`/root/workspace/data/reports/`)
- [ ] Snapshot → v5
- [ ] Update `SNAPSHOT_ID` in deploy.ts
- [ ] Delete v4 snapshot

---

## Phase 6: E2E Validation ⬜

*Estimated: 3 hours*

- [ ] Deploy test agent via API (full flow)
- [ ] Verify cloud-init completes (all templates written)
- [ ] Verify Telegram bot responds
- [ ] Verify agent can call seo-mcp tools (generate_report)
- [ ] Verify heartbeat fires and runs audit
- [ ] Verify deprovision cleans up (server deleted, key revoked)
- [ ] Document any issues → fix before launch

---

## Phase 7: Billing ⬜

*Estimated: 1 day*

### Lemon Squeezy Setup
- [ ] Create 4 products in LS store:
  - MCP Tools Free ($0, 100 calls/mo)
  - MCP Tools Pro ($29/mo, 2000 calls/mo)
  - SEO Agent Starter ($49/mo)
  - SEO Agent Pro ($149/mo)
- [ ] Webhook routing: single endpoint in seomcp.dev
- [ ] Subscription lifecycle: create → active → cancelled → expired
- [ ] Plan gating: check subscription before provision

### Pricing (TBD — Saurabh + Vijay to finalize)
| Plan | MCP Tools | Agent | Price |
|------|-----------|-------|-------|
| Free | 100 calls/mo | — | $0 |
| Pro | 2,000 calls/mo | — | $29/mo |
| Agent Starter | 2,000 calls/mo | 1 agent | $49/mo |
| Agent Pro | 10,000 calls/mo | 3 agents | $149/mo |

---

## Phase 8: Legal + Compliance ⬜

*Estimated: 4 hours*

- [ ] Privacy Policy (12 sections, using MissionControlHQ template)
- [ ] Terms of Service (16 sections, with SEO-specific clauses)
- [ ] Refund Policy (14-day money-back)
- [ ] Add to website footer
- [ ] Signup flow acceptance checkbox

**Reference:** `research/missioncontrolhq-legal-analysis.md`

---

## Phase 9: Launch ⬜

*Estimated: 1 week after Phase 8*

### 9.1 Onboarding UX
- [ ] BotFather step-by-step with deep links
- [ ] Numbered guide (like MissionControlHQ)
- [ ] Video walkthrough (optional)
- [ ] "Test your agent" button after deploy

### 9.2 Launch Channels
- [ ] Product Hunt
- [ ] Hacker News
- [ ] X/Twitter announcement
- [ ] Reddit (r/SEO, r/SaaS, r/webdev)
- [ ] MCP directories (Smithery, Glama, etc.)
- [ ] SEO communities / forums

### 9.3 Domain Decision
Options:
- `seoagent.dev` (clean, dedicated)
- `seomcp.dev/agents` (leverage existing domain)
- `agent.seomcp.dev` (subdomain)

---

## Phase 10: Post-Launch ⬜

- [ ] Google OAuth integration (Phase 7 from seomcp.dev roadmap)
- [ ] Sprites.dev hybrid hosting (starter=Sprites, enterprise=Hetzner)
- [ ] Multi-region deployment
- [ ] Agent marketplace (custom skills)
- [ ] White-label for agencies
- [ ] QuantaClaw integration (shared Agent SaaS backend)

---

## Research & Specs

| Document | Path |
|----------|------|
| Integration spec (Kelp) | `specs/integration-spec-agent-dashboard.md` |
| Sprites vs Hetzner | `research/sprites-vs-hetzner.md` |
| MissionControlHQ legal | `research/missioncontrolhq-legal-analysis.md` |
| Google creds strategy | `specs/google-creds-strategy.md` |

## Reviews (all Barnacle)

| Review | Path | Verdict |
|--------|------|---------|
| Multi-platform | `reviews/barnacle-multi-platform-review.md` | ✅ Approved |
| Integration spec | `reviews/barnacle-integration-spec-review.md` | 85% ready |
| Proxy + Telegram | `reviews/barnacle-proxy-and-telegram-creds-review.md` | ✅/❌ |
| Google creds arch | `reviews/barnacle-google-creds-review.md` | ✅ Approved |
| Google upload code | `(seomcp.dev)/reviews/barnacle-google-upload-review.md` | Fixed → ✅ |
| Security fixes | `(seomcp.dev)/reviews/barnacle-security-fixes-verification.md` | ✅ Approved |
| API key creation | `(seomcp.dev)/reviews/barnacle-api-key-auto-creation-review.md` | ✅ Approved |
| Agent persona | `reviews/barnacle-agent-persona-review.md` | ✅ Approved |

---

## Key Infrastructure

| Resource | Value |
|----------|-------|
| Golden Snapshot | v4: `358244415` (needs v5 update) |
| Hetzner API Key | in `~/clawd/projects/agents-qc/.env.local` |
| SSH Key | `~/.ssh/id_rsa_hetzner` (ID: `107057789`) |
| seomcp.dev API | `https://api.seomcp.dev` (5.161.230.157) |
| Agent SaaS port | `4100` (localhost) |
| Test bot | `@Supercalw_bot` on Telegram |

---

## Revenue Projections

| Timeframe | MRR (Conservative) | MRR (Optimistic) |
|-----------|--------------------|--------------------|
| Month 1 | $200 | $500 |
| Month 3 | $1,500 | $3,000 |
| Month 6 | $5,000 | $10,000 |
| Month 12 | $15,000 | $30,000 |

---

*Built by the Reef Squad 🦀 — Ship fast, ship secure.*
