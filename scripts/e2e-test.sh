#!/bin/bash
# E2E Test: Deploy SEO Agent → Verify → Destroy
#
# Prerequisites:
#   1. Agent SaaS server running on :4100 (or set AGENT_API_URL)
#   2. Environment variables set:
#      - HETZNER_API_TOKEN
#      - SEO_SAAS_API_KEY (for auth to Agent SaaS)
#      - TEST_TG_TOKEN (Telegram bot token for test bot)
#      - TEST_ANTHROPIC_KEY (Anthropic API key)
#      - TEST_SITE_URL (optional, defaults to "example.com")
#
# Usage:
#   bash scripts/e2e-test.sh
#
# What this tests:
#   1. POST /api/deploy — creates Hetzner server from v5 snapshot
#   2. Polls until cloud-init completes (checks /var/log/openclaw-deploy.status)
#   3. SSH into server and verifies:
#      a. All templates present (SOUL.md, AGENTS.md, TOOLS.md, HEARTBEAT.md)
#      b. seo-tools skill present
#      c. OpenClaw config present
#      d. auth-profiles.json written
#      e. .env (Telegram token) written
#      f. seomcp.json API key written
#      g. Gateway is running
#      h. Template variables replaced (no {{BOT_NAME}} etc)
#   4. Verifies Telegram bot responds via API
#   5. POST /api/deploy/destroy — cleans up server
#   6. Verifies server is actually gone from Hetzner

set -euo pipefail

# ─── Config ──────────────────────────────────────────────────────

AGENT_API_URL="${AGENT_API_URL:-http://localhost:4100}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_rsa_hetzner}"
TEST_SITE_URL="${TEST_SITE_URL:-https://example.com}"
BOT_NAME="E2E Test Agent"
SERVER_NAME="e2e-test-$(date +%s)"
DEPLOY_ID=""
SERVER_ID=""
SERVER_IP=""
PASS=0
FAIL=0
TOTAL=0

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

# ─── Helpers ─────────────────────────────────────────────────────

check() {
  local desc="$1"
  local result="$2"
  TOTAL=$((TOTAL + 1))
  if [ "$result" = "true" ]; then
    echo -e "  ${GREEN}✓${NC} $desc"
    PASS=$((PASS + 1))
  else
    echo -e "  ${RED}✗${NC} $desc"
    FAIL=$((FAIL + 1))
  fi
}

cleanup() {
  echo ""
  echo -e "${YELLOW}=== Cleanup ===${NC}"
  if [ -n "$SERVER_ID" ]; then
    echo "Destroying server $SERVER_ID..."
    curl -sf -X DELETE "$AGENT_API_URL/api/deploy/$SERVER_ID" \
      -H "Authorization: Bearer $SEO_SAAS_API_KEY" 2>/dev/null || true
    echo "Cleanup done"
  fi
}

die() {
  echo -e "${RED}FATAL: $1${NC}"
  cleanup
  exit 1
}

# Trap for cleanup on failure
trap cleanup EXIT

# ─── Preflight ───────────────────────────────────────────────────

echo "=== SEO Agent SaaS — E2E Test ==="
echo "Started at $(date)"
echo ""

echo "Preflight checks..."

# Check required env vars
[ -z "${HETZNER_API_TOKEN:-}" ] && die "HETZNER_API_TOKEN not set"
[ -z "${SEO_SAAS_API_KEY:-}" ] && die "SEO_SAAS_API_KEY not set"
[ -z "${TEST_TG_TOKEN:-}" ] && die "TEST_TG_TOKEN not set"
[ -z "${TEST_ANTHROPIC_KEY:-}" ] && die "TEST_ANTHROPIC_KEY not set"
[ -f "$SSH_KEY" ] || die "SSH key not found at $SSH_KEY"

# Check API is up
HTTP_STATUS=$(curl -sf -o /dev/null -w "%{http_code}" "$AGENT_API_URL/health" 2>/dev/null || echo "000")
[ "$HTTP_STATUS" = "200" ] || die "Agent SaaS API not responding at $AGENT_API_URL (got $HTTP_STATUS)"
echo -e "  ${GREEN}✓${NC} Agent SaaS API is up at $AGENT_API_URL"

# Verify Telegram token works
TG_ME=$(curl -sf "https://api.telegram.org/bot${TEST_TG_TOKEN}/getMe" 2>/dev/null || echo '{"ok":false}')
TG_OK=$(echo "$TG_ME" | python3 -c "import sys,json; print(json.load(sys.stdin).get('ok', False))")
TG_USERNAME=$(echo "$TG_ME" | python3 -c "import sys,json; print(json.load(sys.stdin).get('result',{}).get('username','unknown'))" 2>/dev/null || echo "unknown")
[ "$TG_OK" = "True" ] || die "Telegram token invalid (getMe returned ok=false)"
echo -e "  ${GREEN}✓${NC} Telegram bot: @$TG_USERNAME"

echo ""

# ─── Step 1: Deploy ──────────────────────────────────────────────

echo -e "${YELLOW}Step 1: Deploy bot${NC}"
echo "  Server name: $SERVER_NAME"
echo "  Site URL: $TEST_SITE_URL"

DEPLOY_RESPONSE=$(curl -sf -X POST "$AGENT_API_URL/api/deploy" \
  -H "Authorization: Bearer $SEO_SAAS_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"$SERVER_NAME\",
    \"telegram_token\": \"$TEST_TG_TOKEN\",
    \"anthropic_key\": \"$TEST_ANTHROPIC_KEY\",
    \"bot_name\": \"$BOT_NAME\",
    \"site_url\": \"$TEST_SITE_URL\",
    \"platform\": \"e2e-test\"
  }" 2>&1)

if [ $? -ne 0 ]; then
  die "Deploy API call failed: $DEPLOY_RESPONSE"
fi

DEPLOY_ID=$(echo "$DEPLOY_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['deploy_id'])")
SERVER_ID=$(echo "$DEPLOY_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['server_id'])")
SERVER_IP=$(echo "$DEPLOY_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['server_ip'])")

echo "  Deploy ID: $DEPLOY_ID"
echo "  Server ID: $SERVER_ID"
echo "  Server IP: $SERVER_IP"
check "Deploy API returned 200 with server details" "$([ -n "$SERVER_ID" ] && echo true || echo false)"

echo ""

# ─── Step 2: Wait for cloud-init ─────────────────────────────────

echo -e "${YELLOW}Step 2: Wait for cloud-init (max 5 min)${NC}"

SSH_CMD="ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"

CLOUD_INIT_OK=false
for i in $(seq 1 30); do
  echo -n "  [$i/30] "
  
  # First check if SSH is reachable
  if ! $SSH_CMD root@$SERVER_IP "echo ok" >/dev/null 2>&1; then
    echo "SSH not ready yet..."
    sleep 10
    continue
  fi
  
  # Check deploy status
  STATUS=$($SSH_CMD root@$SERVER_IP "cat /var/log/openclaw-deploy.status 2>/dev/null || echo 'pending'")
  echo "Status: $STATUS"
  
  if [ "$STATUS" = "DEPLOY_SUCCESS" ]; then
    CLOUD_INIT_OK=true
    break
  elif [ "$STATUS" = "DEPLOY_FAILED" ]; then
    echo -e "  ${RED}Cloud-init reported DEPLOY_FAILED!${NC}"
    echo "  Fetching deploy log..."
    $SSH_CMD root@$SERVER_IP "cat /var/log/openclaw-deploy.log 2>/dev/null" || true
    break
  fi
  
  sleep 10
done

check "Cloud-init completed successfully" "$CLOUD_INIT_OK"
echo ""

if [ "$CLOUD_INIT_OK" = false ]; then
  echo -e "${RED}Cloud-init didn't succeed. Fetching logs for debugging...${NC}"
  $SSH_CMD root@$SERVER_IP "cat /var/log/openclaw-deploy.log 2>/dev/null" || echo "(no log)"
  $SSH_CMD root@$SERVER_IP "cat /var/log/cloud-init-output.log 2>/dev/null | tail -50" || echo "(no cloud-init log)"
  cleanup
  exit 1
fi

# ─── Step 3: Verify server state ─────────────────────────────────

echo -e "${YELLOW}Step 3: Verify server state${NC}"

# 3a: Templates present
for f in SOUL.md AGENTS.md TOOLS.md HEARTBEAT.md; do
  EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/workspace/$f && echo true || echo false")
  check "/root/workspace/$f exists" "$EXISTS"
done

# 3b: Skill present
SKILL_EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/workspace/skills/seo-tools/SKILL.md && echo true || echo false")
check "seo-tools skill exists" "$SKILL_EXISTS"

# 3c: OpenClaw config
CONFIG_EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/.openclaw/openclaw.json && echo true || echo false")
check "openclaw.json exists" "$CONFIG_EXISTS"

# 3d: Auth profiles
AUTH_EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/.openclaw/agents/main/agent/auth-profiles.json && echo true || echo false")
check "auth-profiles.json exists" "$AUTH_EXISTS"

# 3e: .env with Telegram token
ENV_EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/.openclaw/.env && grep -q TELEGRAM_BOT_TOKEN /root/.openclaw/.env && echo true || echo false")
check ".env contains TELEGRAM_BOT_TOKEN" "$ENV_EXISTS"

# 3f: seomcp.json (may not exist if no key provided)
SEOMCP_EXISTS=$($SSH_CMD root@$SERVER_IP "test -f /root/workspace/.config/seomcp.json && echo true || echo false")
check "seomcp.json exists" "$SEOMCP_EXISTS"

# 3g: Data directories
DATA_EXISTS=$($SSH_CMD root@$SERVER_IP "test -d /root/workspace/data/reports && echo true || echo false")
check "data/reports directory exists" "$DATA_EXISTS"

# 3h: Template variables replaced (no {{BOT_NAME}})
NO_PLACEHOLDERS=$($SSH_CMD root@$SERVER_IP "grep -r '{{BOT_NAME}}\|{{SITE_URL}}\|{{PLAN}}' /root/workspace/*.md 2>/dev/null && echo false || echo true")
check "No unreplaced {{placeholders}} in templates" "$NO_PLACEHOLDERS"

# 3i: Gateway running
GW_RUNNING=$($SSH_CMD root@$SERVER_IP "systemctl --user is-active openclaw-gateway 2>/dev/null && echo true || pgrep -f 'openclaw.*gateway' >/dev/null 2>&1 && echo true || echo false")
check "Gateway process is running" "$GW_RUNNING"

# 3j: Watchdog cron installed
WATCHDOG=$($SSH_CMD root@$SERVER_IP "test -f /etc/cron.d/openclaw-watchdog && echo true || echo false")
check "Watchdog cron installed" "$WATCHDOG"

# 3k: Metadata API blocked
METADATA_BLOCKED=$($SSH_CMD root@$SERVER_IP "iptables -L OUTPUT -n 2>/dev/null | grep -q '169.254.169.254' && echo true || echo false")
check "Metadata API blocked (iptables)" "$METADATA_BLOCKED"

# 3l: Cloud-init disabled
CLOUDINIT_DISABLED=$($SSH_CMD root@$SERVER_IP "test -f /etc/cloud/cloud-init.disabled && echo true || echo false")
check "Cloud-init disabled for future boots" "$CLOUDINIT_DISABLED"

# 3m: User-data cleaned up
USERDATA_GONE=$($SSH_CMD root@$SERVER_IP "test -f /var/lib/cloud/instance/user-data.txt && echo false || echo true")
check "user-data.txt cleaned up" "$USERDATA_GONE"

echo ""

# ─── Step 4: Verify Telegram bot is reachable ────────────────────

echo -e "${YELLOW}Step 4: Verify Telegram bot${NC}"

# The bot itself should be registered and responding to getMe
TG_VERIFY=$(curl -sf "https://api.telegram.org/bot${TEST_TG_TOKEN}/getMe" | python3 -c "import sys,json; d=json.load(sys.stdin); print(f'{d[\"ok\"]}|{d.get(\"result\",{}).get(\"username\",\"\")}')")
TG_VERIFY_OK=$(echo "$TG_VERIFY" | cut -d'|' -f1)
check "Telegram bot responds to getMe" "$([ "$TG_VERIFY_OK" = "True" ] && echo true || echo false)"

echo ""

# ─── Step 5: Destroy ─────────────────────────────────────────────

echo -e "${YELLOW}Step 5: Destroy bot${NC}"

DESTROY_RESPONSE=$(curl -sf -X DELETE "$AGENT_API_URL/api/deploy/$SERVER_ID" \
  -H "Authorization: Bearer $SEO_SAAS_API_KEY" 2>&1 || echo "FAILED")

check "Destroy API returned success" "$(echo "$DESTROY_RESPONSE" | python3 -c "import sys,json; print('true' if json.load(sys.stdin).get('success') else 'false')" 2>/dev/null || echo false)"

# Wait for deletion
sleep 5

# Verify server is gone from Hetzner
HETZNER_STATUS=$(curl -sf "https://api.hetzner.cloud/v1/servers/$SERVER_ID" \
  -H "Authorization: Bearer $HETZNER_API_TOKEN" 2>/dev/null | python3 -c "import sys,json; print(json.load(sys.stdin).get('server',{}).get('status','gone'))" 2>/dev/null || echo "gone")
check "Server removed from Hetzner" "$([ "$HETZNER_STATUS" = "gone" ] && echo true || echo false)"

# Clear trap since we already destroyed
SERVER_ID=""

echo ""

# ─── Results ─────────────────────────────────────────────────────

echo "==========================================="
if [ "$FAIL" -eq 0 ]; then
  echo -e "${GREEN}ALL $TOTAL CHECKS PASSED${NC} 🎉"
else
  echo -e "${RED}$FAIL/$TOTAL CHECKS FAILED${NC}"
fi
echo "  Pass: $PASS / $TOTAL"
echo "  Fail: $FAIL / $TOTAL"
echo "==========================================="
echo "Finished at $(date)"

exit $FAIL
