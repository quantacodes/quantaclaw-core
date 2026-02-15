# QuantaClaw Core - Project Summary

## What We Built

A **serverless control plane** for provisioning SEO Agent VPS instances. Runs on Cloudflare Workers + D1, provisions Hetzner VPS.

---

## Architecture

```
┌─────────────────────────────────────────┐
│  Cloudflare Workers (Core API)          │
│  - Receives API calls / webhooks        │
│  - Stores state in D1                   │
│  - Calls Hetzner API to provision VPS   │
└─────────────────────────────────────────┘
                   │
         ┌─────────┴─────────┐
         ▼                   ▼
┌──────────────┐    ┌─────────────────┐
│  D1 Database │    │  Hetzner Cloud  │
│  - customers │    │  (One VPS per   │
│  - deployments│   │   customer)     │
└──────────────┘    └─────────────────┘
                              │
                              ▼
                    ┌─────────────────┐
                    │  VPS boots with │
                    │  cloud-init env │
                    │  - ANTHROPIC_KEY│
                    │  - BOT_TOKEN    │
                    │  - MODEL        │
                    └─────────────────┘
```

---

## Key Design Decisions

### 1. BYOK (Bring Your Own Keys)
- Customer provides their **own Anthropic API key**
- Customer provides their **own Telegram bot token** (from @BotFather)
- We only pay for VPS (~$5/mo), customer pays for AI usage
- **Margins: ~90%**

### 2. Plan vs Model Separation
- **Plan** = Hardware tier (affects VPS size)
  - `growth` → cx21 (2 vCPU, 4GB) ~$5
  - `pro` → cx31 (2 vCPU, 8GB) ~$9
  - `agency` → cx41 (4 vCPU, 16GB) ~$18
  - `enterprise` → cx51 (8 vCPU, 32GB) ~$35
- **Model** = AI model (customer's choice, any OpenClaw-compatible)
  - `anthropic/claude-sonnet-4-20250514` (default)
  - `anthropic/claude-opus-4-20250514`
  - `openai/gpt-4`

### 3. Black Box Design
- Core **doesn't care** what the agent does
- No `site_url`, no `chat_id` in provisioning
- Just provisions VPS with credentials, agent does the rest
- seomcp.dev (frontend) handles site configuration later

---

## File Structure Created

```
quantaclaw-core/
├── src/
│   ├── index.ts                    # Workers entry point
│   ├── db/
│   │   ├── d1.ts                  # D1 client (async queries)
│   │   └── queries-d1.ts          # CRUD operations
│   ├── api/
│   │   ├── middleware/
│   │   │   └── auth.ts            # API key auth
│   │   ├── routes/
│   │   │   ├── health.ts          # Health check
│   │   │   ├── provision.ts       # Provision VPS
│   │   │   ├── deploy.ts          # Manual deploy
│   │   │   ├── customers.ts       # Customer CRUD
│   │   │   ├── admin.ts           # Admin endpoints
│   │   │   ├── agents.ts          # Agent reporting endpoints
│   │   │   └── webhooks.ts        # Webhook router
│   │   ├── webhooks/
│   │   │   └── paddle.ts          # Paddle webhook handler
│   │   └── admin/
│   │       ├── reconcile.ts       # Data consistency
│   │       └── reaper.ts          # Cleanup stale deployments
│   ├── provisioning/
│   │   ├── provision.ts           # Main provisioning logic
│   │   ├── hetzner.ts             # Hetzner API calls
│   │   └── utils.ts               # ID generation, etc.
│   ├── services/
│   │   └── alerts.ts              # Telegram admin alerts
│   └── __tests__/
│       ├── provision.test.ts
│       ├── webhooks.test.ts
│       ├── hetzner.test.ts
│       └── utils.test.ts
├── migrations/
│   └── 0001_initial.sql           # D1 schema
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── wrangler.toml                  # Cloudflare config
├── README.md                      # Main docs
├── TESTING.md                     # Testing guide
└── PROJECT_SUMMARY.md             # This file
```

---

## API Endpoints

### Public
- `GET /health` - Health check

### Protected (requires `Authorization: Bearer API_KEY`)
- `POST /api/provision` - Provision new customer
  ```json
  {
    "customerId": "optional-custom-id",
    "plan": "growth",
    "anthropicApiKey": "sk-ant-...",
    "telegramBotToken": "123456:ABC-DEF...",
    "model": "anthropic/claude-sonnet-4-20250514"
  }
  ```
- `POST /api/deploy` - Manual redeploy
- `GET /api/customers` - List customers
- `GET /api/customers/:id` - Get customer
- `PUT /api/customers/:id` - Update customer
- `GET /api/admin/stats` - Stats
- `POST /api/admin/reaper` - Cleanup stale deployments
- `GET /api/admin/deployments` - List deployments
- `POST /api/admin/deployments/:id/delete` - Force delete

### Webhooks
- `POST /webhooks/paddle` - Paddle webhook (subscription events)

### Agent Reporting (from VPS)
- `POST /agent/audit` - Submit audit report
- `POST /agent/usage` - Submit usage stats
- `GET /agent/config/:agentId` - Get config

---

## Security Features

1. **API Key Authentication** - All protected routes require `Authorization: Bearer KEY`
2. **Webhook Signature Validation** - Paddle webhooks verified with HMAC
3. **Rate Limiting** - 10 requests/minute per IP on webhooks
4. **Idempotency** - Webhook events tracked in `processed_events` table
5. **No Sensitive Data Storage** - API keys/tokens go straight to VPS env, not stored in DB

---

## Database Schema (D1)

### customers
- `id` - Customer ID (primary key)
- `telegram_chat_id` - ID for lookup (same as customer id)
- `agent_id` - Agent identifier
- `site_url` - Optional (core doesn't care)
- `plan` - Pricing tier
- `status` - pending/provisioning/active/suspended/cancelled
- `ls_customer_id` - Paddle customer ID
- `ls_subscription_id` - Paddle subscription ID
- `created_at`, `updated_at`, `cancelled_at`

### deployments
- `id` - Deployment ID
- `server_id` - Hetzner server ID
- `server_name` - Server name
- `state` - creating/active/failed/deleted
- `bot_name` - Links to agent_id
- `timeout_at` - For cleanup

### processed_events
- `event_id` - Webhook event ID (idempotency)
- `event_name` - Event type
- `processed_at`
- `result`

### provisioning_log
- Audit trail of provisioning actions

---

## Environment Variables Required

| Variable | Description |
|----------|-------------|
| `SEO_SAAS_API_KEY` | API authentication (you generate this) |
| `HETZNER_API_TOKEN` | From Hetzner Cloud console |
| `HETZNER_SNAPSHOT_ID` | Your golden image snapshot ID |
| `HETZNER_SSH_KEY_ID` | Optional - for debugging access |
| `PADDLE_WEBHOOK_SECRET` | From Paddle dashboard (optional for now) |
| `ALERT_TELEGRAM_BOT_TOKEN` | Your admin bot (optional) |
| `ALERT_TELEGRAM_CHAT_ID` | Admin chat ID (optional) |

---

## Deployment Steps (What You Need To Do)

### 1. Prerequisites
- Cloudflare account
- Hetzner Cloud account
- Wrangler CLI installed: `npm install -g wrangler`

### 2. Login
```bash
npx wrangler login
```

### 3. Set Secrets
```bash
npx wrangler secret put SEO_SAAS_API_KEY      # Generate: openssl rand -base64 32
npx wrangler secret put HETZNER_API_TOKEN     # From Hetzner console
npx wrangler secret put HETZNER_SNAPSHOT_ID   # Your snapshot
npx wrangler secret put HETZNER_SSH_KEY_ID    # Optional
```

### 4. Create D1 Database
```bash
npx wrangler d1 create quantaclaw-core
# Copy database_id from output
# Paste into wrangler.toml
```

### 5. Apply Migrations
```bash
npm install
npm run db:migrate:apply
```

### 6. Deploy
```bash
npm run deploy
```

---

## Testing

### Health Check
```bash
curl https://your-domain.com/health
```

### Provision Test Customer
```bash
curl -X POST https://your-domain.com/api/provision \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "customerId": "test-001",
    "plan": "growth",
    "anthropicApiKey": "sk-ant-test",
    "telegramBotToken": "123456:TestToken",
    "model": "anthropic/claude-sonnet-4-20250514"
  }'
```

---

## What's Next (For You)

### 1. Golden Image Setup
Your snapshot needs:
- OpenClaw agent binary at `/usr/local/bin/quantaclaw-agent`
- Systemd service that reads `/etc/quantaclaw/agent.env`
- Agent must use env vars: `ANTHROPIC_API_KEY`, `TELEGRAM_BOT_TOKEN`, `MODEL`

### 2. Test End-to-End
1. Deploy core
2. Provision test customer via API
3. Verify VPS created in Hetzner
4. SSH into VPS, check `/etc/quantaclaw/agent.env`
5. Verify agent connects to Telegram

### 3. Frontend Integration (seomcp.dev)
- Collect customer API key + bot token
- Call `/api/provision` when they pay
- Store site_url separately (not in core)

### 4. Optional: Paddle Integration
- Set `PADDLE_WEBHOOK_SECRET`
- Configure webhook URL in Paddle
- Test subscription flow

---

## Key Features Implemented

✅ Async D1 database operations  
✅ Stateless API (no global state)  
✅ Idempotent webhooks  
✅ Server cleanup on cancellation  
✅ Reaper for stale deployments  
✅ Agent health/usage reporting  
✅ Admin alerts via Telegram  
✅ Rate limiting  
✅ Input validation (Zod)  
✅ Security headers  
✅ Structured logging  
✅ Tests  

---

## Migration From Old Stack

| Old (Bun + SQLite) | New (Workers + D1) |
|-------------------|-------------------|
| Local SQLite file | D1 (distributed) |
| Bun runtime | Cloudflare Workers |
| sync queries | async queries |
| File system access | No filesystem |
| Lemon Squeezy | Paddle (optional) |
| Single VPS | Serverless edge |

---

## Questions?

Check `README.md` for full docs or `TESTING.md` for testing guide.
