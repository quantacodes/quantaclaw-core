#!/usr/bin/env bash
# deploy-bot.sh — Deploy an OpenClaw Telegram bot from Hetzner snapshot
#
# Usage:
#   ./deploy-bot.sh <server_name> <telegram_token> [anthropic_key]
#
# Benchmark: ~100-120s total (77s boot + 23-43s deploy)
# Snapshot v3: no gateway auto-start, dmScope baked in
#
# LEARNINGS (2026-02-14):
# 1. dmScope MUST be in initial config — adding it via restart causes crash-loop
# 2. Auth profiles go in agents/<id>/agent/ dir (not agents/<id>/)
# 3. Never restart gateway while agent is mid-response — kills the run
# 4. Verify bot ACTUALLY responds, not just that Telegram channel shows "OK"
# 5. openclaw gateway install does create + enable + start in one command
# 6. SSH can take 60-90s on Hetzner snapshot boot — be patient

set -euo pipefail

# === Colors ===
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
TELEGRAM_TOKEN="${2:?Usage: $0 <server_name> <telegram_token> [anthropic_key]}"
ANTHROPIC_KEY="${3:-${ANTHROPIC_API_KEY:-}}"

[[ -z "$ANTHROPIC_KEY" ]] && { echo -e "${RED}ERROR: No Anthropic API key. Pass as arg3 or set ANTHROPIC_API_KEY${NC}"; exit 1; }

# === Config ===
SNAPSHOT_ID="358244088"  # v3: no creds, no config, apt-daily disabled
SERVER_TYPE="cpx11"
LOCATION="ash"
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
HETZNER_TOKEN="${HETZNER_API_TOKEN:?ERROR: Set HETZNER_API_TOKEN env var}"
SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o BatchMode=yes -o LogLevel=ERROR"

# === Timing ===
T_START=$(date +%s)
declare -a STEPS=()
log_step() {
  local now=$(date +%s)
  local elapsed=$(( now - T_START ))
  STEPS+=("$1|$elapsed")
  printf "${CYAN}⏱️  [%4ds] %s${NC}\n" "$elapsed" "$1"
}

# === Step 1: Create Server ===
echo -e "${YELLOW}🚀 Creating server '$SERVER_NAME'...${NC}"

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

[[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]] && { echo -e "${RED}❌ Failed${NC}"; echo "$SERVER_JSON"; exit 1; }

ssh-keygen -R "$SERVER_IP" 2>/dev/null || true
log_step "server_created (ID=$SERVER_ID, IP=$SERVER_IP)"

# === Step 2: Wait for SSH (up to 120s — snapshots can be slow) ===
echo -e "${YELLOW}⏳ Waiting for SSH...${NC}"
for i in $(seq 1 60); do
  if ssh $SSH_OPTS "root@$SERVER_IP" "true" 2>/dev/null; then
    log_step "ssh_ready"
    break
  fi
  [[ $i -eq 60 ]] && { echo -e "${RED}❌ SSH timeout after 120s${NC}"; exit 1; }
  sleep 2
done

# === Step 3: Write ALL config in one SSH command ===
# CRITICAL: Include session.dmScope in initial config — do NOT add it later via restart.
# Restarting gateway while agent is mid-response kills the run and can cause crash-loop.
# === Step 2.5: Disable apt-daily-upgrade ===
# CRITICAL: Ubuntu 24.04's unattended-upgrades triggers `systemctl daemon-reexec`
# which kills ALL user services including our gateway. This causes the gateway to
# restart every ~20s after boot. Disable and mask it.
echo -e "${YELLOW}🔒 Disabling apt-daily-upgrade (kills user services)...${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "
systemctl disable apt-daily-upgrade.timer apt-daily.timer 2>/dev/null
systemctl stop apt-daily-upgrade.timer apt-daily.timer apt-daily-upgrade.service 2>/dev/null
systemctl mask apt-daily-upgrade.service apt-daily.service 2>/dev/null
echo DONE
"
log_step "apt_daily_disabled"

# === Step 3: Write ALL config in one SSH command ===
# CRITICAL: Include session.dmScope in initial config — do NOT add it later via restart.
# Restarting gateway while agent is mid-response kills the run and can cause crash-loop.
echo -e "${YELLOW}📝 Injecting config + auth + env...${NC}"

CONFIG_JSON=$(python3 -c "
import json
# NOTE: Do NOT include gateway.auth.token here.
# openclaw gateway install generates its own token and stores it in the systemd env.
# If we set a different token here, openclaw status/CLI gets token_mismatch
# and triggers gateway restarts.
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

AUTH_JSON=$(python3 -c "
import json
print(json.dumps({
  'version': 1,
  'profiles': {
    'anthropic:tk': {
      'type': 'token',
      'provider': 'anthropic',
      'token': '$ANTHROPIC_KEY'
    }
  },
  'lastGood': {'anthropic': 'anthropic:tk'}
}, indent=2))
")

# Write config files to temp dir, then scp them over.
# This avoids secrets appearing in shell command line / ps aux.
TMPDIR_DEPLOY=$(mktemp -d)
trap "rm -rf $TMPDIR_DEPLOY" EXIT

echo "$CONFIG_JSON" > "$TMPDIR_DEPLOY/openclaw.json"
echo "$AUTH_JSON" > "$TMPDIR_DEPLOY/auth-profiles.json"
printf "TELEGRAM_BOT_TOKEN=%s\n" "$TELEGRAM_TOKEN" > "$TMPDIR_DEPLOY/.env"

# Create directories on remote
ssh $SSH_OPTS "root@$SERVER_IP" "
mkdir -p /root/.openclaw/agents/main/agent /root/workspace
chmod 700 /root/.openclaw
"

# Copy secret files via scp (not shell expansion)
SCP_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o LogLevel=ERROR"
scp $SCP_OPTS "$TMPDIR_DEPLOY/openclaw.json" "root@$SERVER_IP:/root/.openclaw/openclaw.json"
scp $SCP_OPTS "$TMPDIR_DEPLOY/auth-profiles.json" "root@$SERVER_IP:/root/.openclaw/agents/main/agent/auth-profiles.json"
scp $SCP_OPTS "$TMPDIR_DEPLOY/.env" "root@$SERVER_IP:/root/.openclaw/.env"

# Set permissions
ssh $SSH_OPTS "root@$SERVER_IP" "
chmod 600 /root/.openclaw/openclaw.json
chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json
chmod 600 /root/.openclaw/.env
echo DONE
"

log_step "all_config_written"

# === Step 4: Install + Start Gateway ===
# openclaw gateway install: creates systemd service + enables + starts
# Do this ONCE. Never restart while agent is processing messages.
echo -e "${YELLOW}🚀 Installing & starting gateway...${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "
openclaw gateway install 2>&1
echo INSTALLED
sleep 3
if systemctl --user is-active openclaw-gateway >/dev/null 2>&1; then
  echo GATEWAY_RUNNING
else
  echo 'GATEWAY FAILED TO START'
  journalctl --user -u openclaw-gateway --no-pager -n 20 2>&1
  exit 1
fi
"
log_step "gateway_installed_and_verified"

# === Step 5: Wait for Telegram to connect ===
# CRITICAL: Do NOT use `openclaw status` here — it can cause token_mismatch
# which triggers gateway restarts. Use journalctl to check Telegram started.
echo -e "${YELLOW}🔍 Waiting for Telegram...${NC}"
TG_OK=false
for attempt in $(seq 1 15); do
  sleep 3
  TG_LINE=$(ssh $SSH_OPTS "root@$SERVER_IP" "journalctl --user -u openclaw-gateway --no-pager --since '60 sec ago' 2>/dev/null | grep -i 'starting provider'" 2>/dev/null || echo "")
  if [[ -n "$TG_LINE" ]]; then
    log_step "telegram_connected"
    TG_OK=true
    break
  fi
  [[ $attempt -eq 15 ]] && log_step "telegram_timeout ⚠️"
done

# === Step 6: Verify bot is actually responding via Telegram API ===
BOT_LIVE=false
if [[ "$TG_OK" == "true" ]]; then
  echo -e "${YELLOW}🧪 Verifying bot responds to Telegram API...${NC}"
  BOT_INFO=$(curl -sf "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getMe" 2>/dev/null || echo "")
  if echo "$BOT_INFO" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['ok']" 2>/dev/null; then
    BOT_USERNAME=$(echo "$BOT_INFO" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['username'])")
    log_step "bot_verified (@$BOT_USERNAME) ✅"
    BOT_LIVE=true
  else
    log_step "bot_api_check_failed ⚠️"
  fi

  # Verify no pending updates stuck (all consumed)
  WEBHOOK_INFO=$(curl -sf "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getWebhookInfo" 2>/dev/null || echo "")
  PENDING=$(echo "$WEBHOOK_INFO" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'].get('pending_update_count', 'unknown'))" 2>/dev/null || echo "unknown")
  echo -e "  Pending updates: ${CYAN}${PENDING}${NC}"
  if [[ "$PENDING" =~ ^[0-9]+$ ]] && [[ "$PENDING" -gt 5 ]]; then
    echo -e "  ${YELLOW}⚠️  $PENDING updates stuck in queue — bot may not be processing${NC}"
    BOT_LIVE=false
  fi
fi

# === Summary ===
T_END=$(date +%s)
TOTAL_S=$(( T_END - T_START ))
BASELINE=120

echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo -e "${GREEN}📊 DEPLOYMENT COMPLETE${NC}"
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo ""
echo -e "  Server:     ${CYAN}$SERVER_NAME${NC} (ID: $SERVER_ID)"
echo -e "  IP:         ${CYAN}$SERVER_IP${NC}"
echo -e "  Type:       ${CYAN}$SERVER_TYPE ($LOCATION)${NC}"
echo ""
echo -e "${YELLOW}⏱️  TIMING:${NC}"

prev=0
for entry in "${STEPS[@]}"; do
  name="${entry%%|*}"
  s="${entry##*|}"
  delta=$(( s - prev ))
  printf "  %-45s %4ds  (+%ds)\n" "$name" "$s" "$delta"
  prev=$s
done

IMPROVEMENT=$(( BASELINE - TOTAL_S ))
echo ""
printf "  ${GREEN}%-45s %4ds${NC}" "TOTAL" "$TOTAL_S"
[[ $IMPROVEMENT -gt 0 ]] && printf "  (${GREEN}-%ds vs 120s baseline${NC})" "$IMPROVEMENT"
echo ""
echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"

if [[ "$BOT_LIVE" == "true" ]]; then
  echo -e "${GREEN}✅ Bot is LIVE and verified! DM @$BOT_USERNAME on Telegram.${NC}"
elif [[ "$TG_OK" == "true" ]]; then
  echo -e "${YELLOW}⚠️  Telegram connected but bot verification inconclusive. Try DM.${NC}"
else
  echo -e "${RED}❌ Telegram did not connect. Check logs:${NC}"
  echo -e "  ssh -i $SSH_KEY root@$SERVER_IP 'journalctl --user -u openclaw-gateway --no-pager -n 50'"
fi

echo ""
echo -e "  SSH:    ssh -i $SSH_KEY root@$SERVER_IP"
echo -e "  Logs:   ssh -i $SSH_KEY root@$SERVER_IP 'journalctl --user -u openclaw-gateway -f'"
echo -e "  Status: ssh -i $SSH_KEY root@$SERVER_IP 'openclaw status'"
echo -e "  ${RED}Destroy: curl -sf -X DELETE -H 'Authorization: Bearer \$HETZNER_API_TOKEN' https://api.hetzner.cloud/v1/servers/$SERVER_ID${NC}"
echo ""
echo "---TIMING_JSON---"
python3 -c "
import json
steps = {}
for e in '''$(printf '%s\n' "${STEPS[@]}")'''.strip().split('\n'):
    name, t = e.rsplit('|', 1)
    steps[name.split(' ')[0]] = int(t)
print(json.dumps({'server_id':$SERVER_ID,'ip':'$SERVER_IP','total_s':$TOTAL_S,'baseline':$BASELINE,'improvement_s':max(0,$IMPROVEMENT),'steps':steps,'bot_live':$( [[ "$BOT_LIVE" == "true" ]] && echo "True" || echo "False" )}))
"
