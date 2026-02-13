# SEO Agent SaaS

**Autonomous SEO Agent as a Service**

Your SEO team member on Telegram. Runs 24/7, audits your site, monitors rankings, pushes indexing, alerts you on issues — all through chat.

## What We're Taking From Existing Projects

### From seo-mcp (Rust binary)
- 37 SEO tools (GSC, GA4, PageSpeed, IndexNow, crawling, schema, site_audit, generate_report)
- The binary itself — spawned per-request, config-driven

### From seomcp.dev SaaS
- Cloud API architecture (Bun + Caddy + Hetzner)
- User auth (Clerk)
- API key management
- Usage tracking + rate limiting
- Google OAuth flow
- Proxy spawning pattern

### From QuantaClaw
- Nothing (VPS-per-customer is overkill)
- Maybe: health check patterns, dashboard UI components

### New (to build)
- Telegram bot (multi-tenant, single bot)
- Agent orchestration layer (OpenClaw-based)
- Per-customer: config, memory, cron schedules
- Onboarding flow (site → Google auth → Telegram connect → agent starts)
- Autonomous behavior: daily audits, indexing, monitoring, alerts
- Customer dashboard (what the agent is doing, reports, settings)

## Architecture
Hybrid: shared compute, isolated data per customer.
- Single OpenClaw-based agent engine
- Per-customer config/memory/crons
- seo-mcp binary for tool execution
- Telegram Bot API (single bot, multi-chat)
- seomcp.dev API for heavy lifting

## Status
🏗️ Project initialized — 2026-02-14
