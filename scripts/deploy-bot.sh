#!/usr/bin/env bash
# deploy-bot.sh — Deploy an OpenClaw Telegram bot from Hetzner snapshot
#
# Usage:
#   ./deploy-bot.sh <server_name> <telegram_token> [anthropic_key]
#
# If anthropic_key is not provided, uses ANTHROPIC_API_KEY env var.
#
# Requires: curl, ssh, jq or python3
# SSH key: ~/.ssh/id_rsa_hetzner (Hetzner key ID 107057789)
#
# Timings (expected):
#   Server create:  ~5s API call
#   Boot + SSH:     ~60-80s
#   Config inject:  ~3s
#   Gateway start:  ~8s
#   Telegram live:  ~5s
#   TOTAL:          ~90-100s

set -euo pipefail

# === Colors ===
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
TELEGRAM_TOKEN="${2:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
ANTHROPIC_KEY="${3:-${ANTHROPIC_API_KEY:-}}"

if [[ -z "$ANTHROPIC_KEY" ]]; then
  echo -e "${RED}ERROR: No Anthropic API key provided. Pass as arg3 or set ANTHROPIC_API_KEY${NC}"
  exit 1
fi

# === Config ===
SNAPSHOT_ID="358098874"        # openclaw-base-v1: Ubuntu 24.04 + Node 22 + OpenClaw 2026.2.12
SERVER_TYPE="cpx11"            # 2 vCPU, 2GB RAM, $4.99/mo (AMD shared)
LOCATION="ash"                 # Ashburn, VA (US East)
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
HETZNER_TOKEN="${HETZNER_API_TOKEN:-0gXWtj8abFRHXWCk4zY732zDtSpAq8irt1oq0VJu5oZdt7umLtoO9Gjb7YT6TzNb}"
SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 -o BatchMode=yes -o LogLevel=ERROR"
GW_TOKEN="gw-$(head -c 16 /dev/urandom | xxd -p)"

# === Timing (macOS compatible — seconds, not ms) ===
T_START=$(date +%s)
step_times=()
step_names=()

log_step() {
  local name="$1"
  local now=$(date +%s)
  local elapsed=$(( now - T_START ))
  step_names+=("$name")
  step_times+=("$elapsed")
  printf "${CYAN}⏱️  [%4ds] %s${NC}\n" "$elapsed" "$name"
}

# === Step 1: Create Server ===
echo -e "${YELLOW}🚀 Creating server '$SERVER_NAME' from snapshot...${NC}"

SERVER_JSON=$(curl -sf -X POST "https://api.hetzner.cloud/v1/servers" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"$SERVER_NAME\",
    \"server_type\": \"$SERVER_TYPE\",
    \"image\": $SNAPSHOT_ID,
    \"location\": \"$LOCATION\",
    \"ssh_keys\": [$SSH_KEY_ID],
    \"start_after_create\": true
  }")

SERVER_ID=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['id'])")
SERVER_IP=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['public_net']['ipv4']['ip'])")

if [[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]]; then
  echo -e "${RED}❌ Failed to create server${NC}"
  echo "$SERVER_JSON"
  exit 1
fi

# Remove old host key if exists (snapshot reuse = different host keys)
ssh-keygen -R "$SERVER_IP" 2>/dev/null || true

log_step "server_created (ID=$SERVER_ID, IP=$SERVER_IP)"

# === Step 2: Wait for SSH ===
echo -e "${YELLOW}⏳ Waiting for SSH...${NC}"

for i in $(seq 1 60); do
  if ssh $SSH_OPTS "root@$SERVER_IP" "true" 2>/dev/null; then
    log_step "ssh_ready"
    break
  fi
  if [[ $i -eq 60 ]]; then
    echo -e "${RED}❌ SSH not ready after 60 attempts${NC}"
    exit 1
  fi
  sleep 2
done

# === Step 3: Write OpenClaw Config ===
echo -e "${YELLOW}📝 Injecting config...${NC}"

ssh $SSH_OPTS "root@$SERVER_IP" "cat > /root/.openclaw/openclaw.json" << CFGEOF
{
  "auth": {
    "profiles": {
      "anthropic:tk": {
        "provider": "anthropic",
        "mode": "token"
      }
    }
  },
  "agents": {
    "defaults": {
      "model": {
        "primary": "anthropic/claude-sonnet-4-20250514"
      },
      "workspace": "/root/workspace",
      "userTimezone": "UTC",
      "heartbeat": { "every": "30m" },
      "maxConcurrent": 4
    },
    "list": [
      { "id": "main", "default": true }
    ]
  },
  "channels": {
    "telegram": {
      "enabled": true,
      "dmPolicy": "open",
      "allowFrom": ["*"],
      "groupPolicy": "allowlist",
      "streamMode": "partial"
    }
  },
  "plugins": {
    "entries": {
      "telegram": { "enabled": true }
    }
  },
  "gateway": {
    "port": 18789,
    "mode": "local",
    "bind": "loopback",
    "auth": {
      "mode": "token",
      "token": "$GW_TOKEN"
    },
    "remote": {
      "url": "ws://127.0.0.1:18789",
      "token": "$GW_TOKEN"
    }
  }
}
CFGEOF

log_step "config_written"

# === Step 4: Write Auth Profiles ===
ssh $SSH_OPTS "root@$SERVER_IP" "mkdir -p /root/.openclaw/agents/main/agent && cat > /root/.openclaw/agents/main/agent/auth-profiles.json && chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json" << AUTHEOF
{
  "version": 1,
  "profiles": {
    "anthropic:tk": {
      "type": "token",
      "provider": "anthropic",
      "token": "$ANTHROPIC_KEY"
    }
  },
  "lastGood": { "anthropic": "anthropic:tk" }
}
AUTHEOF

log_step "auth_written"

# === Step 5: Write Env (Telegram token) ===
ssh $SSH_OPTS "root@$SERVER_IP" "cat > /root/.openclaw/.env && chmod 600 /root/.openclaw/.env" << ENVEOF
TELEGRAM_BOT_TOKEN=$TELEGRAM_TOKEN
ENVEOF

log_step "env_written"

# === Step 6: Create workspace + secure permissions ===
ssh $SSH_OPTS "root@$SERVER_IP" "mkdir -p /root/workspace && chmod 700 /root/.openclaw"

log_step "workspace_ready"

# === Step 7: Start Gateway ===
echo -e "${YELLOW}🚀 Starting gateway...${NC}"

ssh $SSH_OPTS "root@$SERVER_IP" "openclaw gateway restart 2>&1" || true

log_step "gateway_started"

# === Step 8: Wait for Telegram to connect ===
echo -e "${YELLOW}🔍 Verifying Telegram connection...${NC}"

sleep 5

TG_STATUS=$(ssh $SSH_OPTS "root@$SERVER_IP" "openclaw status 2>&1 | grep -i 'Telegram'" || echo "NOT FOUND")

if echo "$TG_STATUS" | grep -qi "OK"; then
  log_step "telegram_connected ✅"
  TG_OK=true
else
  log_step "telegram_status_unclear ⚠️"
  TG_OK=false
fi

# === Summary ===
T_END=$(date +%s)
TOTAL_S=$(( T_END - T_START ))

echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo -e "${GREEN}📊 DEPLOYMENT COMPLETE${NC}"
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo ""
echo -e "  Server:     ${CYAN}$SERVER_NAME${NC}"
echo -e "  Server ID:  ${CYAN}$SERVER_ID${NC}"
echo -e "  IP:         ${CYAN}$SERVER_IP${NC}"
echo -e "  Type:       ${CYAN}$SERVER_TYPE ($LOCATION)${NC}"
echo -e "  Telegram:   ${CYAN}$(echo "$TG_STATUS" | head -1)${NC}"
echo ""
echo -e "${YELLOW}⏱️  TIMING BREAKDOWN:${NC}"

prev=0
for i in "${!step_names[@]}"; do
  s=${step_times[$i]}
  delta=$(( s - prev ))
  printf "  %-40s %4ds  (+%ds)\n" "${step_names[$i]}" "$s" "$delta"
  prev=$s
done

echo ""
printf "  ${GREEN}%-40s %4ds${NC}\n" "TOTAL" "$TOTAL_S"
echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"

if [[ "$TG_OK" == "true" ]]; then
  echo -e "${GREEN}✅ Bot is live! DM it on Telegram.${NC}"
else
  echo -e "${YELLOW}⚠️  Bot started but Telegram status unclear.${NC}"
  echo -e "  Check: ssh -i $SSH_KEY root@$SERVER_IP 'openclaw logs --follow'"
fi

echo ""
echo -e "  SSH:    ssh -i $SSH_KEY root@$SERVER_IP"
echo -e "  Logs:   ssh -i $SSH_KEY root@$SERVER_IP 'openclaw logs --follow'"
echo -e "  Status: ssh -i $SSH_KEY root@$SERVER_IP 'openclaw status'"
echo ""

# Output machine-readable JSON
echo "---TIMING_JSON---"
echo "{\"server_id\":$SERVER_ID,\"ip\":\"$SERVER_IP\",\"total_s\":$TOTAL_S,\"steps\":{"
for i in "${!step_names[@]}"; do
  comma=""
  [[ $i -lt $(( ${#step_names[@]} - 1 )) ]] && comma=","
  echo "  \"${step_names[$i]%%\ *}\":${step_times[$i]}$comma"
done
echo "}}"
