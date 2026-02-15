# Migration: SQLite → Cloudflare Workers + D1

This document outlines the migration from the original Bun + SQLite stack to Cloudflare Workers + D1.

## Overview

| Component | Old | New |
|-----------|-----|-----|
| Runtime | Bun | Cloudflare Workers |
| Database | SQLite (local file) | D1 (distributed SQLite) |
| Web Server | Hono (Bun) | Hono (Workers) |
| File System | Direct access | Not available (stateless) |
| Deployment | VPS (Hetzner) | Edge (Cloudflare) |

## Migration Steps

### 1. Database Migration

```bash
# Create D1 database (run once)
wrangler d1 create quantaclaw-core

# Create production database
wrangler d1 create quantaclaw-core-prod

# Apply migrations locally
npm run db:migrate:apply

# Apply migrations to production
npm run db:migrate:apply:prod
```

### 2. Environment Variables

Copy the database ID from the `wrangler d1 create` output and update `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "quantaclaw-core"
database_id = "YOUR_DB_ID_HERE"
```

Then set secrets:

```bash
# Set secrets for production
wrangler secret put SEO_SAAS_API_KEY --env production
wrangler secret put HETZNER_API_TOKEN --env production
wrangler secret put LS_WEBHOOK_SECRET --env production
wrangler secret put ALERT_TELEGRAM_BOT_TOKEN --env production
wrangler secret put ALERT_TELEGRAM_CHAT_ID --env production
```

### 3. Deploy

```bash
# Deploy to staging
npm run deploy

# Deploy to production
npm run deploy -- --env production
```

## Code Changes

### Database Queries

All database operations are now **async**:

```typescript
// Old (sync)
const customer = getCustomerById(id);

// New (async)
const customer = await getCustomerById(id);
```

### File System

The original provisioning created workspace directories on disk. In Workers:

1. **Database records**: Still created in D1
2. **Workspace creation**: Must be done via separate service (Deno Deploy or agent server)
3. **File writes**: Not available - use D1 or external storage

### External API Calls

Hetzner API calls work directly from Workers:

```typescript
const response = await fetch('https://api.hetzner.cloud/v1/servers', {
  headers: { 'Authorization': `Bearer ${c.env.HETZNER_API_TOKEN}` },
});
```

## Architecture Changes

### Before
```
User → VPS (Bun + SQLite + File System)
         ↓
    Hetzner API
```

### After
```
User → Cloudflare Workers (Stateless)
         ↓
    D1 Database (Distributed)
         ↓
    Hetzner API (Agent Deployment)
```

## Backwards Compatibility

The API surface remains the same:

- `POST /api/provision` - Create customer
- `POST /api/deploy` - Deploy to Hetzner
- `GET /api/admin/reconcile` - Data consistency checks
- `POST /webhooks/lemon-squeezy` - Webhook handler

## Rollback Plan

If issues arise:

1. Revert DNS to old VPS
2. Restore SQLite from backup
3. Investigate and fix issues
4. Re-migrate when ready

## Monitoring

Use Cloudflare Dashboard for:
- Worker invocations and errors
- D1 query performance
- KV/D1 storage metrics

Telegram alerts are configured via `ALERT_TELEGRAM_BOT_TOKEN` and `ALERT_TELEGRAM_CHAT_ID`.
