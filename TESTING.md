# Testing QuantaClaw Core

## Quick Start

```bash
# Set your API key
export API_KEY="your-seo-saas-api-key"
export BASE_URL="https://quantaclaw-core.your-domain.com"
```

## 1. Health Check

```bash
curl $BASE_URL/health
```

Expected:
```json
{"status":"healthy","version":"2.0.0","env":"workers","checks":{"database":"ok"}}
```

## 2. Provision a Test Customer

```bash
curl -X POST "$BASE_URL/api/provision" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "customerId": "test-cust-001",
    "plan": "growth",
    "anthropicApiKey": "sk-ant-api03-test-key-123",
    "telegramBotToken": "123456789:ABCdefGHIjklMNOpqrSTUvwxyz",
    "model": "anthropic/claude-sonnet-4-20250514"
  }'
```

Expected:
```json
{
  "customerId": "test-cust-001",
  "agentId": "agent-xxxxxxx",
  "serverId": 12345678,
  "ipv4": "78.46.123.45",
  "status": "active",
  "model": "anthropic/claude-sonnet-4-20250514"
}
```

## 3. Check Customer Status

```bash
curl "$BASE_URL/api/customers/test-cust-001" \
  -H "Authorization: Bearer $API_KEY"
```

## 4. List All Customers

```bash
curl "$BASE_URL/api/customers" \
  -H "Authorization: Bearer $API_KEY"
```

## 5. Check Admin Stats

```bash
curl "$BASE_URL/api/admin/stats" \
  -H "Authorization: Bearer $API_KEY"
```

Expected:
```json
{
  "total": 1,
  "active": 1,
  "pending": 0,
  "cancelled": 0,
  "churned": 0
}
```

## 6. List Deployments

```bash
curl "$BASE_URL/api/admin/deployments" \
  -H "Authorization: Bearer $API_KEY"
```

## 7. Clean Up (Delete Test Customer)

```bash
# Get deployment ID first
curl "$BASE_URL/api/admin/deployments" \
  -H "Authorization: Bearer $API_KEY"

# Then delete
curl -X POST "$BASE_URL/api/admin/deployments/DEP-xxx/delete" \
  -H "Authorization: Bearer $API_KEY"
```

## Testing via Paddle Webhook (Simulated)

If you want to test the webhook flow without Paddle:

```bash
# This mimics what Paddle sends
curl -X POST "$BASE_URL/webhooks/paddle" \
  -H "Content-Type: application/json" \
  -d '{
    "event_id": "evt-test-'$(date +%s)'",
    "event_type": "subscription.created",
    "occurred_at": "'$(date -u +%Y-%m-%dT%H:%M:%SZ)'",
    "data": {
      "id": "sub-test-001",
      "customer_id": "paddle-cust-test",
      "items": [{"price": {"name": "Pro Plan"}}],
      "custom_data": {
        "anthropic_api_key": "sk-ant-test-key",
        "telegram_bot_token": "123456:TestBotToken",
        "model": "anthropic/claude-sonnet-4-20250514"
      }
    }
  }'
```

## Common Errors

### 401 Unauthorized
```json
{"error":"Unauthorized"}
```
- Check your `Authorization: Bearer` header
- Verify `SEO_SAAS_API_KEY` secret is set

### 400 Bad Request (Invalid Model)
```json
{"error":"Invalid model: claude-3-opus. Must be: anthropic/MODEL or openai/MODEL"}
```
- Use OpenClaw format: `anthropic/claude-sonnet-4-20250514`

### 500 Server Error
```json
{"error":"HETZNER_SNAPSHOT_ID not configured"}
```
- Set required secrets via `wrangler secret put`

## Local Testing with Wrangler

```bash
# Start local dev server
npm run dev

# Test against local
export BASE_URL="http://localhost:8787"

curl $BASE_URL/health
```

## Full Integration Test Script

```bash
#!/bin/bash
set -e

API_KEY="your-api-key"
BASE_URL="https://your-domain.com"

echo "1. Health check..."
curl -s $BASE_URL/health | jq .

echo -e "\n2. Provision test customer..."
RESPONSE=$(curl -s -X POST "$BASE_URL/api/provision" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "customerId": "test-'$(date +%s)'",
    "plan": "growth",
    "anthropicApiKey": "sk-ant-test",
    "telegramBotToken": "123456:TestToken",
    "model": "anthropic/claude-sonnet-4-20250514"
  }')

echo $RESPONSE | jq .
CUSTOMER_ID=$(echo $RESPONSE | jq -r '.customerId')

echo -e "\n3. Check customer..."
curl -s "$BASE_URL/api/customers/$CUSTOMER_ID" \
  -H "Authorization: Bearer $API_KEY" | jq .

echo -e "\n4. Check stats..."
curl -s "$BASE_URL/api/admin/stats" \
  -H "Authorization: Bearer $API_KEY" | jq .

echo -e "\nDone! Customer: $CUSTOMER_ID"
```

## Verifying VPS Was Created

After provisioning, the VPS should:
1. Be visible in Hetzner console (labels: `managed_by=quantaclaw`, `agent_id=agent-xxx`)
2. Respond to ping at the returned `ipv4`
3. Have agent.env at `/etc/quantaclaw/agent.env`

SSH in (if you set `HETZNER_SSH_KEY_ID`):
```bash
ssh root@<ipv4>
cat /etc/quantaclaw/agent.env
```
