# QuantaClaw Core

Simple VPS provisioning API. Black box - doesn't care what the agent does.

## What It Does

1. Receives webhook/API call with customer credentials
2. Provisions Hetzner VPS from golden snapshot  
3. Injects customer credentials into env
4. Tracks deployment in D1

## Customer Provides

| Field | Description |
|-------|-------------|
| `plan` | Pricing tier (affects VPS size) |
| `anthropic_api_key` | Their Anthropic API key |
| `telegram_bot_token` | Their BotFather token |
| `model` | OpenClaw model (anthropic/xxx or openai/xxx) |

## API

```bash
POST /api/provision
Authorization: Bearer $API_KEY

{
  "plan": "growth",
  "anthropicApiKey": "sk-ant-...",
  "telegramBotToken": "123456:ABC-DEF...",
  "model": "anthropic/claude-sonnet-4-20250514"
}
```

Or via Paddle webhook at `/webhooks/paddle`.

## Env Generated on VPS

```bash
AGENT_ID=agent-xxx
ANTHROPIC_API_KEY=sk-ant-...
TELEGRAM_BOT_TOKEN=123456:ABC-DEF...
PLAN=growth
MODEL=anthropic/claude-sonnet-4-20250514
```

The agent reads these and does its thing. Core doesn't care about site URLs or what the agent optimizes.

## Setup

```bash
wrangler secret put SEO_SAAS_API_KEY
wrangler secret put HETZNER_API_TOKEN
wrangler secret put HETZNER_SNAPSHOT_ID
wrangler secret put PADDLE_WEBHOOK_SECRET

npm run deploy
```

## Plan → Hardware

| Plan | Server | Specs | Cost |
|------|--------|-------|------|
| growth | cx21 | 2 vCPU, 4GB | ~$5/mo |
| pro | cx31 | 2 vCPU, 8GB | ~$9/mo |
| agency | cx41 | 4 vCPU, 16GB | ~$18/mo |
| enterprise | cx51 | 8 vCPU, 32GB | ~$35/mo |

Model is independent of plan. Customer chooses any OpenClaw-compatible model.
