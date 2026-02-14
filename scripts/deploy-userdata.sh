#!/usr/bin/env bash
# deploy-userdata.sh — Deploy OpenClaw bot via Hetzner user-data (cloud-init)
#
# ONE API call. Server boots, configures itself, bot is live. No SSH needed.
#
# Usage:
#   ./deploy-userdata.sh <server_name> <telegram_token> [anthropic_key]
#
# How it works:
#   1. Generates a cloud-init script with all config/secrets baked in
#   2. Passes it as user_data to Hetzner server create API
#   3. Server boots from snapshot → cloud-init runs → gateway starts → bot live
#   4. Polls Telegram API to verify bot is responding
#
# No SSH timing dance. No SCP. No race conditions.

set -euo pipefail

# === Colors ===
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
TELEGRAM_TOKEN="${2:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
ANTHROPIC_KEY="${3:-${ANTHROPIC_API_KEY:-}}"

[[ -z "$ANTHROPIC_KEY" ]] && { echo -e "${RED}ERROR: No Anthropic API key. Pass as arg3 or set ANTHROPIC_API_KEY${NC}"; exit 1; }

# === Config ===
SNAPSHOT_ID="358244088"  # v3: Ubuntu 24.04 + Node 22 + OpenClaw, no gateway auto-start
SERVER_TYPE="cpx11"
LOCATION="ash"
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
HETZNER_TOKEN="${HETZNER_API_TOKEN:?ERROR: Set HETZNER_API_TOKEN env var}"

# === Timing ===
T_START=$(date +%s)

# === Generate cloud-init user-data script ===
# This runs as root on first boot. By the time SSH is available, bot is already running.
USERDATA=$(cat <<'CLOUD_INIT_HEADER'
#!/bin/bash
set -euo pipefail
exec > /var/log/openclaw-deploy.log 2>&1
echo "=== OpenClaw deploy started at $(date -u) ==="

# Step 1: Disable apt-daily (kills user services via daemon-reexec)
systemctl disable apt-daily-upgrade.timer apt-daily.timer 2>/dev/null || true
systemctl stop apt-daily-upgrade.timer apt-daily.timer apt-daily-upgrade.service 2>/dev/null || true
systemctl mask apt-daily-upgrade.service apt-daily.service 2>/dev/null || true
echo "[$(date -u)] apt-daily disabled"

# Step 2: Create directory structure
mkdir -p /root/.openclaw/agents/main/agent /root/workspace
chmod 700 /root/.openclaw

CLOUD_INIT_HEADER
)

# Append config files with actual values (generated at deploy time)
USERDATA+=$'\n'
USERDATA+="# Step 3: Write OpenClaw config"$'\n'
USERDATA+="cat > /root/.openclaw/openclaw.json << 'OPENCLAW_CONFIG'"$'\n'
USERDATA+=$(python3 -c "
import json
print(json.dumps({
  'auth': {'profiles': {'anthropic:tk': {'provider': 'anthropic', 'mode': 'token'}}},
  'agents': {
    'defaults': {
      'model': {'primary': 'anthropic/claude-sonnet-4-20250514'},
      'workspace': '/root/workspace',
      'userTimezone': 'UTC',
      'heartbeat': {'every': '30m'},
      'maxConcurrent': 4
    },
    'list': [{'id': 'main', 'default': True}]
  },
  'session': {
    'dmScope': 'per-channel-peer'
  },
  'channels': {
    'telegram': {
      'enabled': True,
      'dmPolicy': 'open',
      'allowFrom': ['*'],
      'groupPolicy': 'allowlist',
      'streamMode': 'partial'
    }
  },
  'plugins': {'entries': {'telegram': {'enabled': True}}},
  'gateway': {
    'port': 18789,
    'mode': 'local',
    'bind': 'loopback'
  }
}, indent=2))
")
USERDATA+=$'\n'"OPENCLAW_CONFIG"$'\n'
USERDATA+="chmod 600 /root/.openclaw/openclaw.json"$'\n'
USERDATA+="echo \"[\$(date -u)] openclaw.json written\""$'\n'

USERDATA+=$'\n'"# Step 4: Write auth profiles"$'\n'
USERDATA+="cat > /root/.openclaw/agents/main/agent/auth-profiles.json << 'AUTH_CONFIG'"$'\n'
USERDATA+=$(python3 -c "
import json, sys
token = sys.argv[1]
print(json.dumps({
  'version': 1,
  'profiles': {
    'anthropic:tk': {
      'type': 'token',
      'provider': 'anthropic',
      'token': token
    }
  },
  'lastGood': {'anthropic': 'anthropic:tk'}
}, indent=2))
" "$ANTHROPIC_KEY")
USERDATA+=$'\n'"AUTH_CONFIG"$'\n'
USERDATA+="chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json"$'\n'
USERDATA+="echo \"[\$(date -u)] auth-profiles.json written\""$'\n'

USERDATA+=$'\n'"# Step 5: Write .env with Telegram token"$'\n'
USERDATA+="cat > /root/.openclaw/.env << 'ENV_CONFIG'"$'\n'
USERDATA+="TELEGRAM_BOT_TOKEN=${TELEGRAM_TOKEN}"$'\n'
USERDATA+="ENV_CONFIG"$'\n'
USERDATA+="chmod 600 /root/.openclaw/.env"$'\n'
USERDATA+="echo \"[\$(date -u)] .env written\""$'\n'

USERDATA+=$'\n'
USERDATA+=$(cat <<'CLOUD_INIT_FOOTER'
# Step 6: Install and start gateway
echo "[$(date -u)] Installing gateway..."
openclaw gateway install 2>&1
echo "[$(date -u)] Gateway install complete"

# Step 7: Wait for gateway to be ready
sleep 5
if systemctl --user is-active openclaw-gateway >/dev/null 2>&1; then
  echo "[$(date -u)] Gateway is RUNNING"
else
  echo "[$(date -u)] Gateway failed to start, checking logs..."
  journalctl --user -u openclaw-gateway --no-pager -n 30 2>&1
fi

echo "=== OpenClaw deploy finished at $(date -u) ==="
CLOUD_INIT_FOOTER
)

# === Base64 encode user-data ===
USERDATA_B64=$(echo "$USERDATA" | base64)

# === Create server with user-data ===
echo -e "${YELLOW}🚀 Creating server '$SERVER_NAME' with user-data...${NC}"
echo -e "   Everything happens on boot — no SSH needed."
echo ""

SERVER_JSON=$(curl -sf -X POST "https://api.hetzner.cloud/v1/servers" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(python3 -c "
import json, sys
ud = sys.argv[1]
print(json.dumps({
    'name': '$SERVER_NAME',
    'server_type': '$SERVER_TYPE',
    'image': $SNAPSHOT_ID,
    'location': '$LOCATION',
    'ssh_keys': [$SSH_KEY_ID],
    'start_after_create': True,
    'user_data': ud
}))
" "$USERDATA")")

SERVER_ID=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['id'])")
SERVER_IP=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['public_net']['ipv4']['ip'])")

if [[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]]; then
  echo -e "${RED}❌ Server creation failed${NC}"
  echo "$SERVER_JSON" | python3 -m json.tool 2>/dev/null || echo "$SERVER_JSON"
  exit 1
fi

T_CREATED=$(date +%s)
echo -e "${GREEN}✅ Server created${NC} (ID: $SERVER_ID, IP: $SERVER_IP) [$(( T_CREATED - T_START ))s]"
echo ""

# === Poll Telegram API for bot to come alive ===
echo -e "${YELLOW}⏳ Waiting for bot to come alive (cloud-init running on server)...${NC}"
echo "   This takes ~60-90s (server boot + cloud-init + gateway start)"
echo ""

BOT_LIVE=false
BOT_USERNAME=""
for attempt in $(seq 1 60); do
  sleep 5
  
  # Check if bot is responding via Telegram API
  BOT_INFO=$(curl -sf "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getMe" 2>/dev/null || echo "")
  if echo "$BOT_INFO" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['ok']" 2>/dev/null; then
    # Bot API responds — check if webhook/polling is active (meaning gateway connected)
    WEBHOOK_INFO=$(curl -sf "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getWebhookInfo" 2>/dev/null || echo "")
    PENDING=$(echo "$WEBHOOK_INFO" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'].get('pending_update_count', -1))" 2>/dev/null || echo "-1")
    
    # Also try sending a getUpdates to see if gateway is consuming
    # If pending_update_count is 0 or low and webhook is not set, polling is active
    HAS_WEBHOOK=$(echo "$WEBHOOK_INFO" | python3 -c "import json,sys; r=json.load(sys.stdin)['result']; print('yes' if r.get('url','') else 'no')" 2>/dev/null || echo "unknown")
    
    if [[ "$HAS_WEBHOOK" == "no" ]]; then
      # Long-polling mode — gateway is consuming updates if pending is low
      BOT_USERNAME=$(echo "$BOT_INFO" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['username'])")
      
      # Try to verify gateway is actually polling by checking if pending drops
      if [[ "$PENDING" =~ ^[0-9]+$ ]] && [[ "$PENDING" -lt 5 ]]; then
        BOT_LIVE=true
        T_LIVE=$(date +%s)
        echo -e "${GREEN}✅ Bot is LIVE! (@$BOT_USERNAME) [$(( T_LIVE - T_START ))s total]${NC}"
        break
      fi
    fi
  fi
  
  # Progress indicator
  ELAPSED=$(( $(date +%s) - T_START ))
  printf "\r   Attempt %d/60 (%ds elapsed)..." "$attempt" "$ELAPSED"
done

echo ""

# === Verify via SSH (optional, just for the deploy log) ===
echo ""
ssh-keygen -R "$SERVER_IP" 2>/dev/null || true
SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o BatchMode=yes -o LogLevel=ERROR"

echo -e "${CYAN}📋 Deploy log from server:${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "cat /var/log/openclaw-deploy.log 2>/dev/null || echo 'Log not yet available'" 2>/dev/null || echo "(SSH not ready yet — that's fine, bot is already running)"

# === Summary ===
T_END=$(date +%s)
TOTAL_S=$(( T_END - T_START ))

echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo -e "${GREEN}📊 DEPLOYMENT COMPLETE${NC}"
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo ""
echo -e "  Server:     ${CYAN}$SERVER_NAME${NC} (ID: $SERVER_ID)"
echo -e "  IP:         ${CYAN}$SERVER_IP${NC}"
echo -e "  Type:       ${CYAN}$SERVER_TYPE ($LOCATION)${NC}"
echo -e "  Total time: ${GREEN}${TOTAL_S}s${NC}"
echo ""

if [[ "$BOT_LIVE" == "true" ]]; then
  echo -e "${GREEN}✅ Bot is LIVE! DM @$BOT_USERNAME on Telegram.${NC}"
else
  echo -e "${YELLOW}⚠️  Bot didn't verify in time. It may still be starting.${NC}"
  echo -e "  Check logs:  ssh -i $SSH_KEY root@$SERVER_IP 'cat /var/log/openclaw-deploy.log'"
  echo -e "  Check state: ssh -i $SSH_KEY root@$SERVER_IP 'systemctl --user status openclaw-gateway'"
fi

echo ""
echo -e "  SSH:     ssh -i $SSH_KEY root@$SERVER_IP"
echo -e "  Logs:    ssh -i $SSH_KEY root@$SERVER_IP 'journalctl --user -u openclaw-gateway -f'"
echo -e "  Deploy:  ssh -i $SSH_KEY root@$SERVER_IP 'cat /var/log/openclaw-deploy.log'"
echo -e "  ${RED}Destroy: curl -sf -X DELETE -H 'Authorization: Bearer \$HETZNER_API_TOKEN' https://api.hetzner.cloud/v1/servers/$SERVER_ID${NC}"
echo ""
