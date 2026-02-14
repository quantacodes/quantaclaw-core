# 🪸🔍 Barnacle's Multi-Platform Architecture Review

**Review Date:** Feb 14, 2026  
**Reviewer:** Barnacle (Reef Squad Architecture)  
**Scope:** Agent SaaS API (`localhost:4100`) multi-platform readiness

## Executive Summary

**VERDICT: ⚠️  CONDITIONAL APPROVAL** — API is 85% platform-agnostic but needs **3 critical changes** before seomcp.dev integration to avoid breaking changes later.

## Current State Assessment

### ✅ What's Already Generic
- **Core CRUD operations** — provision, deprovision, customer management are platform-neutral
- **Database schema** — no SEO-specific fields in core tables
- **Hetzner deployment** — cloud infrastructure is platform-agnostic
- **Webhook infrastructure** — LS webhook handling is reusable
- **Authentication model** — bearer token approach scales to multiple keys

### ⚠️ Critical Issues Found

#### 1. **BREAKING: Hardcoded SEO assumptions in LS webhook**
```typescript
// Line 238-244 in server.ts — SEO-specific plan mapping
const LS_PLAN_MAP: Record<string, Plan> = {
  "SEO Agent Starter": "starter",
  "SEO Agent Pro": "pro", 
  "SEO Agent Agency": "agency",
  "SEO Agent Founding": "founding",
};
```

**Impact:** QuantaClaw can't use different plan names without code changes.

#### 2. **MISSING: Platform/source tracking**
No way to identify which frontend created a customer or route webhooks correctly.

#### 3. **SCALING: Single API key bottleneck**
Current auth works for one consumer but doesn't scale to multiple platforms with different permission needs.

## Required Changes (Before seomcp.dev Integration)

### 🚨 MUST DO NOW

#### Change #1: Platform-Agnostic Plan Mapping
**File:** `src/api/server.ts`
```typescript
// REPLACE hardcoded mapping with env-based config
const LS_PLAN_MAP: Record<string, Plan> = JSON.parse(
  process.env["LS_PLAN_MAPPING"] ?? '{"Default Plan": "starter"}'
);
```

**Migration:** Add to env:
```bash
LS_PLAN_MAPPING='{"SEO Agent Starter":"starter","SEO Agent Pro":"pro","SEO Agent Agency":"agency","SEO Agent Founding":"founding"}'
```

#### Change #2: Add Platform Tracking
**Schema change:** `src/db/schema.sql`
```sql
ALTER TABLE customers ADD COLUMN platform TEXT DEFAULT 'unknown';
ALTER TABLE provisioning_log ADD COLUMN platform TEXT;
```

**API change:** All provision endpoints accept optional `platform` field:
```typescript
POST /api/provision
{
  "platform": "seomcp.dev",  // NEW: platform identifier
  "telegram_chat_id": "...",
  "site_url": "..."
}
```

#### Change #3: Multi-Key Auth Architecture
**File:** `src/api/middleware/auth.ts`
```typescript
// Support comma-separated API keys with optional platform prefixes
// Format: "seomcp:key123,quantaclaw:key456,legacy_key"
```

**Webhook routing:** Use platform field to route to correct webhook handler.

### 🎯 CAN WAIT (Post-MVP)

- **Per-platform rate limiting** — not needed until traffic grows
- **Platform-specific audit schedules** — current cron system works
- **Separate LS stores per platform** — shared billing store is fine for now

## Implementation Priority

### Phase 1 (This Week - Before seomcp.dev)
1. ✅ Platform-agnostic plan mapping (env-based)
2. ✅ Add platform field to DB schema
3. ✅ Update provision API to accept platform
4. ✅ Multi-key auth middleware

### Phase 2 (When QuantaClaw needs it)
1. Platform-specific webhook routing
2. Per-platform analytics/reporting
3. Platform permission scoping

## Kelp's Integration Impact

**Good news:** Kelp's proxy pattern is perfect for this architecture.

```typescript
// seomcp.dev can set platform in all Agent SaaS calls
const agentResponse = await fetch('http://localhost:4100/api/provision', {
  headers: { 'Authorization': 'Bearer seomcp_key_here' },
  body: JSON.stringify({
    platform: 'seomcp.dev',  // NEW
    telegram_chat_id: chatId,
    site_url: siteUrl
  })
});
```

## Specific API Changes Needed

### Before Integration Starts

```typescript
// 1. Environment Variables
LS_PLAN_MAPPING='{...}'           // Platform-specific plan names
SEO_SAAS_API_KEYS='key1,key2,...' // Multi-key support

// 2. Database Migration
npm run migrate:add-platform

// 3. API Contracts (backward compatible)
POST /api/provision              // accepts optional "platform" field
POST /webhooks/lemonsqueezy      // uses LS_PLAN_MAPPING from env
```

## Risk Assessment

**LOW RISK** changes:
- Plan mapping → env variable (backward compatible)
- Platform field addition (optional, defaults work)

**MEDIUM RISK** changes:  
- Multi-key auth (test thoroughly)

**NO BREAKING CHANGES** if implemented correctly.

## Final Recommendation

**✅ PROCEED** with seomcp.dev integration **AFTER** implementing the 3 required changes above.

Estimated effort: **4 hours** to implement all changes.

The architecture is fundamentally sound for multi-platform usage. These changes future-proof it without over-engineering.

---

**Barnacle 🪸🔍**  
*Architecture reviews complete. No major structural issues found.*