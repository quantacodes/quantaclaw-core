#!/usr/bin/env bash
# deploy-userdata.sh — Deploy OpenClaw bot via Hetzner user-data (cloud-init)
#
# Philosophy: Golden snapshot has EVERYTHING pre-baked (OpenClaw, config, dirs,
# apt-daily disabled, linger enabled). User-data ONLY injects credentials and
# starts the gateway. Minimal attack surface, minimal boot-time work.
#
# Usage:
#   ./deploy-userdata.sh <server_name> <telegram_token> [anthropic_key] [bot_name] [site_url]
#   ./deploy-userdata.sh --dry-run <server_name> <telegram_token> [anthropic_key] [bot_name] [site_url]
#
# Golden snapshot includes:
#   - Ubuntu 24.04 + Node 22 + OpenClaw
#   - /root/.openclaw/openclaw.json (full config, no secrets)
#   - /root/.openclaw/agents/main/agent/ (dir structure ready)
#   - /root/workspace/ (agent workspace)
#   - apt-daily disabled + masked
#   - loginctl linger enabled for root
#   - systemd user session ready
#
# User-data only does:
#   1. Write auth-profiles.json (Anthropic key)
#   2. Write .env (Telegram token)
#   3. Start gateway
#   4. Clean up user-data cache (secrets)
#   5. Write success marker

set -euo pipefail

# === Colors ===
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

# === Flags ===
DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
  shift
fi

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 [--dry-run] <server_name> <telegram_token> [anthropic_key] [bot_name] [site_url]}"
TELEGRAM_TOKEN="${2:?Usage: $0 [--dry-run] <server_name> <telegram_token> [anthropic_key] [bot_name] [site_url]}"
ANTHROPIC_KEY="${3:-${ANTHROPIC_API_KEY:-}}"
BOT_NAME="${4:-SEO Agent}"
SITE_URL="${5:-}"

[[ -z "$ANTHROPIC_KEY" ]] && { echo -e "${RED}ERROR: No Anthropic API key. Pass as arg3 or set ANTHROPIC_API_KEY${NC}"; exit 1; }

# === Config ===
SNAPSHOT_ID="${SNAPSHOT_ID:-358244415}"  # v4: gold with SOUL.md/AGENTS.md templates, hardened
SERVER_TYPE="cpx11"
LOCATION="ash"
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
HETZNER_TOKEN="${HETZNER_API_TOKEN:?ERROR: Set HETZNER_API_TOKEN env var}"
SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o BatchMode=yes -o LogLevel=ERROR"

# === Cleanup trap — prevent zombie servers on Ctrl+C ===
SERVER_ID=""
SERVER_IP=""
cleanup() {
  local exit_code=$?
  if [[ $exit_code -ne 0 && -n "${SERVER_ID}" ]]; then
    echo ""
    echo -e "${RED}⚠️  Script failed/interrupted! Server ${SERVER_ID} (${SERVER_IP}) is still running.${NC}"
    echo -e "${RED}   Destroy it: curl -sf -X DELETE -H 'Authorization: Bearer \$HETZNER_API_TOKEN' https://api.hetzner.cloud/v1/servers/${SERVER_ID}${NC}"
    echo ""
    read -t 10 -p "Auto-destroy the server? [y/N] " -n 1 REPLY 2>/dev/null || REPLY="n"
    echo ""
    if [[ "$REPLY" =~ ^[Yy]$ ]]; then
      echo -e "${RED}💀 Destroying server ${SERVER_ID}...${NC}"
      curl -sf -X DELETE "https://api.hetzner.cloud/v1/servers/${SERVER_ID}" \
        -H "Authorization: Bearer $HETZNER_TOKEN" >/dev/null 2>&1 && \
        echo -e "${GREEN}✅ Server destroyed${NC}" || \
        echo -e "${RED}❌ Failed to destroy — do it manually${NC}"
    fi
  fi
}
trap cleanup EXIT

# === Timing ===
T_START=$(date +%s)

# === Check for server name collision ===
echo -e "${CYAN}Checking for existing server '$SERVER_NAME'...${NC}"
EXISTING=$(curl -sf "https://api.hetzner.cloud/v1/servers?name=$SERVER_NAME" \
  -H "Authorization: Bearer $HETZNER_TOKEN" | \
  python3 -c "import json,sys; servers=json.load(sys.stdin)['servers']; print(servers[0]['id'] if servers else '')" 2>/dev/null || echo "")

if [[ -n "$EXISTING" ]]; then
  echo -e "${RED}ERROR: Server '$SERVER_NAME' already exists (ID: $EXISTING)${NC}"
  echo -e "  Destroy first: curl -sf -X DELETE -H 'Authorization: Bearer \$HETZNER_API_TOKEN' https://api.hetzner.cloud/v1/servers/$EXISTING"
  SERVER_ID=""  # Don't trigger cleanup trap
  exit 1
fi

# === Generate user-data (credentials-only injection) ===
# Uses python3 for ALL string handling — no shell quoting issues with special chars
USERDATA=$(python3 -c "
import json, sys

anthropic_key = sys.argv[1]
telegram_token = sys.argv[2]
bot_name = sys.argv[3]
site_url = sys.argv[4]

auth_profiles = json.dumps({
    'version': 1,
    'profiles': {
        'anthropic:tk': {
            'type': 'token',
            'provider': 'anthropic',
            'token': anthropic_key
        }
    },
    'lastGood': {'anthropic': 'anthropic:tk'}
}, indent=2)

# Build the entire cloud-init script
# Golden snapshot already has: config, dirs, apt-daily disabled, linger enabled
script = '''#!/bin/bash
set -euo pipefail
exec > /var/log/openclaw-deploy.log 2>&1
echo \"=== OpenClaw credential injection started at \$(date -u) ===\"

# Step 1: Write auth profiles (Anthropic API key)
cat > /root/.openclaw/agents/main/agent/auth-profiles.json << 'AUTH_EOF'
''' + auth_profiles + '''
AUTH_EOF
chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json
echo \"[\$(date -u)] auth-profiles.json written\"

# Step 2: Write .env (Telegram bot token)
printf '%s\\n' 'TELEGRAM_BOT_TOKEN=''' + telegram_token + '''' > /root/.openclaw/.env
chmod 600 /root/.openclaw/.env
echo \"[\$(date -u)] .env written\"

# Step 2.5: Customize SOUL.md and AGENTS.md with bot name and site URL
sed -i 's/{{BOT_NAME}}/''' + bot_name.replace("'", "'\\''") + '''/g' /root/workspace/SOUL.md 2>/dev/null || true
sed -i 's|{{SITE_URL}}|''' + site_url.replace("'", "'\\''") + '''|g' /root/workspace/AGENTS.md 2>/dev/null || true
sed -i 's/{{BOT_NAME}}/''' + bot_name.replace("'", "'\\''") + '''/g' /root/workspace/AGENTS.md 2>/dev/null || true
sed -i 's/{{PLAN}}/starter/g' /root/workspace/AGENTS.md 2>/dev/null || true
echo \"[\$(date -u)] SOUL.md + AGENTS.md customized (bot_name=''' + bot_name + ''', site=''' + site_url + ''')\"

# Step 3: Ensure user linger is enabled (for systemd --user services as root)
loginctl enable-linger root 2>/dev/null || true

# Step 4: Start gateway
echo \"[\$(date -u)] Starting gateway...\"
export XDG_RUNTIME_DIR=/run/user/0
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/0/bus
openclaw gateway install 2>&1 || {
  echo \"[\$(date -u)] gateway install failed, trying start...\"
  openclaw gateway start 2>&1 || true
}
echo \"[\$(date -u)] Gateway command complete\"

# Step 5: Verify gateway is running
sleep 5
if systemctl --user is-active openclaw-gateway >/dev/null 2>&1; then
  echo \"[\$(date -u)] Gateway is RUNNING\"
  echo \"DEPLOY_SUCCESS\" > /var/log/openclaw-deploy.status
else
  echo \"[\$(date -u)] Gateway may not be running via systemctl, checking process...\"
  if pgrep -f \"openclaw.*gateway\" >/dev/null 2>&1; then
    echo \"[\$(date -u)] Gateway process found\"
    echo \"DEPLOY_SUCCESS\" > /var/log/openclaw-deploy.status
  else
    echo \"[\$(date -u)] GATEWAY NOT RUNNING\"
    journalctl --user -u openclaw-gateway --no-pager -n 30 2>&1 || true
    echo \"DEPLOY_FAILED\" > /var/log/openclaw-deploy.status
  fi
fi

# Step 6: Clean up user-data from metadata cache (contains secrets)
rm -f /var/lib/cloud/instance/user-data.txt 2>/dev/null || true
rm -f /var/lib/cloud/instance/scripts/part-001 2>/dev/null || true
rm -f /var/lib/cloud/instances/*/user-data.txt 2>/dev/null || true
echo \"[\$(date -u)] user-data cache cleaned\"

echo \"=== OpenClaw deploy finished at \$(date -u) ===\"
'''

print(script)
" "$ANTHROPIC_KEY" "$TELEGRAM_TOKEN" "$BOT_NAME" "$SITE_URL")

# === Dry run: print user-data and exit ===
if [[ "$DRY_RUN" == "true" ]]; then
  echo -e "${CYAN}=== DRY RUN — user-data script ===${NC}"
  echo "$USERDATA"
  echo -e "${CYAN}=== END DRY RUN ===${NC}"
  SERVER_ID=""  # Don't trigger cleanup trap
  exit 0
fi

# === Create server with user-data ===
echo -e "${YELLOW}🚀 Creating server '$SERVER_NAME' with user-data...${NC}"
echo -e "   Golden snapshot + credential injection. No SSH needed."
echo ""

HTTP_RESPONSE=$(mktemp)
HTTP_CODE=$(curl -sf -w "%{http_code}" -o "$HTTP_RESPONSE" \
  -X POST "https://api.hetzner.cloud/v1/servers" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(python3 -c "
import json, sys
name = sys.argv[1]
ud = sys.argv[2]
print(json.dumps({
    'name': name,
    'server_type': '$SERVER_TYPE',
    'image': $SNAPSHOT_ID,
    'location': '$LOCATION',
    'ssh_keys': [$SSH_KEY_ID],
    'start_after_create': True,
    'user_data': ud
}))
" "$SERVER_NAME" "$USERDATA")")

if [[ "$HTTP_CODE" != "201" ]]; then
  echo -e "${RED}❌ Hetzner API error (HTTP $HTTP_CODE):${NC}"
  cat "$HTTP_RESPONSE" | python3 -m json.tool 2>/dev/null || cat "$HTTP_RESPONSE"
  rm -f "$HTTP_RESPONSE"
  SERVER_ID=""  # Don't trigger cleanup on API error
  exit 1
fi

SERVER_JSON=$(cat "$HTTP_RESPONSE")
rm -f "$HTTP_RESPONSE"

SERVER_ID=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['id'])")
SERVER_IP=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['public_net']['ipv4']['ip'])")

if [[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]]; then
  echo -e "${RED}❌ Server created but no IP assigned${NC}"
  echo "$SERVER_JSON" | python3 -m json.tool 2>/dev/null || echo "$SERVER_JSON"
  exit 1
fi

T_CREATED=$(date +%s)
echo -e "${GREEN}✅ Server created${NC} (ID: $SERVER_ID, IP: $SERVER_IP) [$(( T_CREATED - T_START ))s]"
echo ""

# === Wait for bot to come alive ===
# Two-phase verification:
#   Phase 1: SSH + check deploy status marker (reliable, direct)
#   Phase 2: Telegram API check (confirms bot is actually reachable)
echo -e "${YELLOW}⏳ Waiting for bot to come alive...${NC}"
echo "   Phase 1: Server boot + cloud-init (~60-90s)"
echo ""

BOT_LIVE=false
BOT_USERNAME=""
DEPLOY_STATUS=""

for attempt in $(seq 1 60); do
  sleep 5
  ELAPSED=$(( $(date +%s) - T_START ))
  printf "\r   [%3ds] Checking..." "$ELAPSED"

  # Phase 1: Check deploy status via SSH
  if [[ -z "$DEPLOY_STATUS" ]]; then
    ssh-keygen -R "$SERVER_IP" 2>/dev/null || true
    DEPLOY_STATUS=$(ssh $SSH_OPTS "root@$SERVER_IP" "cat /var/log/openclaw-deploy.status 2>/dev/null" 2>/dev/null || echo "")
    
    if [[ "$DEPLOY_STATUS" == "DEPLOY_SUCCESS" ]]; then
      T_DEPLOYED=$(date +%s)
      printf "\r${GREEN}   [%3ds] Cloud-init complete ✅${NC}\n" "$ELAPSED"
      echo -e "   Phase 2: Verifying Telegram bot..."
    elif [[ "$DEPLOY_STATUS" == "DEPLOY_FAILED" ]]; then
      printf "\r${RED}   [%3ds] Cloud-init FAILED ❌${NC}\n" "$ELAPSED"
      echo -e "${RED}   Check: ssh -i $SSH_KEY root@$SERVER_IP 'cat /var/log/openclaw-deploy.log'${NC}"
      break
    fi
  fi

  # Phase 2: Verify bot is actually processing Telegram messages
  if [[ "$DEPLOY_STATUS" == "DEPLOY_SUCCESS" ]]; then
    BOT_INFO=$(curl -sf "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getMe" 2>/dev/null || echo "")
    if echo "$BOT_INFO" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['ok']" 2>/dev/null; then
      BOT_USERNAME=$(echo "$BOT_INFO" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['username'])" 2>/dev/null || echo "unknown")
      
      # Confirm gateway is consuming updates by checking process on server
      GW_ALIVE=$(ssh $SSH_OPTS "root@$SERVER_IP" "pgrep -f 'openclaw.*gateway' >/dev/null 2>&1 && echo yes || echo no" 2>/dev/null || echo "unknown")
      
      if [[ "$GW_ALIVE" == "yes" ]]; then
        BOT_LIVE=true
        T_LIVE=$(date +%s)
        printf "\r${GREEN}   [%3ds] Bot is LIVE! (@$BOT_USERNAME) ✅${NC}\n" "$(( T_LIVE - T_START ))"
        break
      fi
    fi
  fi
done

echo ""

# === Show deploy log ===
echo -e "${CYAN}📋 Deploy log:${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "cat /var/log/openclaw-deploy.log 2>/dev/null" 2>/dev/null || echo "(not available)"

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
  echo -e "${YELLOW}⚠️  Bot didn't verify in time. Check server:${NC}"
  echo -e "  Deploy log: ssh -i $SSH_KEY root@$SERVER_IP 'cat /var/log/openclaw-deploy.log'"
  echo -e "  Gateway:    ssh -i $SSH_KEY root@$SERVER_IP 'journalctl --user -u openclaw-gateway --no-pager -n 50'"
fi

echo ""
echo -e "  SSH:     ssh -i $SSH_KEY root@$SERVER_IP"
echo -e "  Logs:    ssh -i $SSH_KEY root@$SERVER_IP 'journalctl --user -u openclaw-gateway -f'"
echo -e "  ${RED}Destroy: curl -sf -X DELETE -H 'Authorization: Bearer \$HETZNER_API_TOKEN' https://api.hetzner.cloud/v1/servers/$SERVER_ID${NC}"

# Success — clear trap
trap - EXIT
echo ""
