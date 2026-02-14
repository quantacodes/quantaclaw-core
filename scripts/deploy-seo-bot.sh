#!/usr/bin/env bash
# deploy-seo-bot.sh — Deploy SEO bot from Hetzner golden snapshot
# Usage: ./deploy-seo-bot.sh <server_name> <anthropic_key> <telegram_token> <bot_name>
#
# Deploys OpenClaw from pre-baked snapshot with security hardening.
# Records timing for every step.

set -euo pipefail

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 <server_name> <anthropic_key> <telegram_token> <bot_name>}"
ANTHROPIC_KEY="${2:?Missing Anthropic API key}"
TELEGRAM_TOKEN="${3:?Missing Telegram bot token}"
BOT_NAME="${4:-SEO Bot}"

# === Config ===
HETZNER_TOKEN="0gXWtj8abFRHXWCk4zY732zDtSpAq8irt1oq0VJu5oZdt7umLtoO9Gjb7YT6TzNb"
SNAPSHOT_ID="358098874"
SERVER_TYPE="cpx11"    # 2 vCPU, 2GB RAM — sufficient for single bot
LOCATION="ash"         # Ashburn US East
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
SSH_OPTS="-i $SSH_KEY -o ConnectTimeout=5 -o StrictHostKeyChecking=no -o BatchMode=yes"

# === Validation ===
echo "🔍 Validating inputs..."

if [[ ! "$TELEGRAM_TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]]; then
  echo "❌ Invalid Telegram token format (expected: 123456:ABC-DEF...)"
  exit 1
fi

if [[ ! "$ANTHROPIC_KEY" =~ ^sk-ant- ]]; then
  echo "❌ Invalid Anthropic key format (expected: sk-ant-...)"
  exit 1
fi

echo "✅ Inputs valid"

# === Timing ===
DEPLOY_START=$(date +%s)
declare -A TIMINGS

log_step() {
  local step="$1"
  local step_start="$2"
  local now=$(date +%s)
  local elapsed=$((now - step_start))
  TIMINGS["$step"]="$elapsed"
  echo "⏱️  $step: ${elapsed}s"
}

# === Step 1: Create Server from Snapshot ===
echo ""
echo "🚀 Step 1: Creating server '$SERVER_NAME' from snapshot..."
STEP_START=$(date +%s)

RESPONSE=$(curl -s -X POST "https://api.hetzner.cloud/v1/servers" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"$SERVER_NAME\",
    \"server_type\": \"$SERVER_TYPE\",
    \"image\": $SNAPSHOT_ID,
    \"location\": \"$LOCATION\",
    \"ssh_keys\": [$SSH_KEY_ID]
  }")

SERVER_ID=$(echo "$RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['server']['id'])" 2>/dev/null)
SERVER_IP=$(echo "$RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin)['server']['public_net']['ipv4']['ip'])" 2>/dev/null)

if [[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]]; then
  echo "❌ Failed to create server:"
  echo "$RESPONSE" | python3 -m json.tool 2>/dev/null || echo "$RESPONSE"
  exit 1
fi

log_step "create_server" "$STEP_START"
echo "   Server ID: $SERVER_ID"
echo "   Server IP: $SERVER_IP"

# === Step 2: Wait for SSH ===
echo ""
echo "⏳ Step 2: Waiting for SSH..."
STEP_START=$(date +%s)

for i in $(seq 1 120); do
  if ssh $SSH_OPTS "root@$SERVER_IP" "echo ready" &>/dev/null; then
    break
  fi
  if [[ $i -eq 120 ]]; then
    echo "❌ SSH not ready after 120s"
    echo "   Cleaning up server $SERVER_ID..."
    curl -s -X DELETE "https://api.hetzner.cloud/v1/servers/$SERVER_ID" \
      -H "Authorization: Bearer $HETZNER_TOKEN" >/dev/null
    exit 1
  fi
  sleep 1
done

log_step "ssh_ready" "$STEP_START"

# Verify OpenClaw is on the snapshot
echo "   Checking snapshot contents..."
ssh $SSH_OPTS "root@$SERVER_IP" "node --version && openclaw --version" 2>/dev/null

# === Step 3: Inject Config ===
echo ""
echo "📝 Step 3: Injecting OpenClaw config..."
STEP_START=$(date +%s)

ssh $SSH_OPTS "root@$SERVER_IP" "mkdir -p ~/.openclaw/workspace && cat > ~/.openclaw/openclaw.json" <<CONFIGEOF
{
  "agents": {
    "defaults": {
      "workspace": "~/.openclaw/workspace",
      "model": {
        "primary": "anthropic/claude-sonnet-4-20250514"
      },
      "contextTokens": 50000
    },
    "list": [
      {
        "id": "main",
        "identity": {
          "name": "$BOT_NAME",
          "theme": "helpful SEO assistant providing actionable optimization insights",
          "emoji": "🔍"
        }
      }
    ]
  },
  "channels": {
    "telegram": {
      "enabled": true,
      "dmPolicy": "open",
      "groups": {
        "*": { "requireMention": true }
      },
      "historyLimit": 30,
      "textChunkLimit": 4000
    }
  },
  "tools": {
    "deny": ["exec", "process", "browser", "canvas", "nodes", "write", "edit", "cron", "gateway"],
    "elevated": { "enabled": false }
  }
}
CONFIGEOF

log_step "inject_config" "$STEP_START"

# === Step 4: Inject Secrets ===
echo ""
echo "🔐 Step 4: Injecting secrets (env vars, not config)..."
STEP_START=$(date +%s)

ssh $SSH_OPTS "root@$SERVER_IP" bash <<ENVEOF
cat > ~/.openclaw/.env <<'EOF'
ANTHROPIC_API_KEY=$ANTHROPIC_KEY
TELEGRAM_BOT_TOKEN=$TELEGRAM_TOKEN
EOF
chmod 600 ~/.openclaw/.env
ENVEOF

log_step "inject_secrets" "$STEP_START"

# === Step 5: Setup systemd service ===
echo ""
echo "⚙️  Step 5: Setting up systemd service..."
STEP_START=$(date +%s)

ssh $SSH_OPTS "root@$SERVER_IP" bash <<'SVCEOF'
cat > /etc/systemd/system/openclaw.service <<'EOF'
[Unit]
Description=OpenClaw Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/root/.openclaw/workspace
EnvironmentFile=/root/.openclaw/.env
ExecStart=/usr/bin/openclaw gateway start --foreground
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable openclaw
SVCEOF

log_step "setup_systemd" "$STEP_START"

# === Step 6: Start Gateway ===
echo ""
echo "🚀 Step 6: Starting OpenClaw gateway..."
STEP_START=$(date +%s)

ssh $SSH_OPTS "root@$SERVER_IP" "systemctl start openclaw"

# Give it a moment to connect
sleep 5

log_step "start_gateway" "$STEP_START"

# === Step 7: Verify ===
echo ""
echo "🔍 Step 7: Verifying bot status..."
STEP_START=$(date +%s)

STATUS=$(ssh $SSH_OPTS "root@$SERVER_IP" "openclaw status 2>&1" || true)
echo "$STATUS"

log_step "verify" "$STEP_START"

# === Summary ===
DEPLOY_END=$(date +%s)
TOTAL=$((DEPLOY_END - DEPLOY_START))

echo ""
echo "═══════════════════════════════════════════════════"
echo "📊 DEPLOYMENT COMPLETE"
echo "═══════════════════════════════════════════════════"
echo "Server:     $SERVER_NAME (ID: $SERVER_ID)"
echo "IP:         $SERVER_IP"
echo "Bot Name:   $BOT_NAME"
echo "Model:      claude-sonnet-4"
echo "Security:   tools restricted, secrets in .env, elevated disabled"
echo ""
echo "⏱️  TIMING:"
for step in create_server ssh_ready inject_config inject_secrets setup_systemd start_gateway verify; do
  printf "  %-18s %ss\n" "$step:" "${TIMINGS[$step]:-?}"
done
echo "  ──────────────────────"
printf "  %-18s %ss\n" "TOTAL:" "$TOTAL"
echo ""
echo "🎯 NEXT STEPS:"
echo "  1. DM your bot on Telegram: @<your_bot_username>"
echo "  2. Monitor: ssh $SSH_OPTS root@$SERVER_IP 'journalctl -u openclaw -f'"
echo "  3. To delete: curl -X DELETE https://api.hetzner.cloud/v1/servers/$SERVER_ID -H 'Authorization: Bearer $HETZNER_TOKEN'"
echo "═══════════════════════════════════════════════════"

# === Save timing report ===
REPORT_FILE="$HOME/clawd/projects/seo-agent-saas/research/deploy-timings.md"
echo "" >> "$REPORT_FILE"
echo "## Deploy: $SERVER_NAME — $(date '+%Y-%m-%d %H:%M IST')" >> "$REPORT_FILE"
echo "| Step | Time |" >> "$REPORT_FILE"
echo "|------|------|" >> "$REPORT_FILE"
for step in create_server ssh_ready inject_config inject_secrets setup_systemd start_gateway verify; do
  echo "| $step | ${TIMINGS[$step]:-?}s |" >> "$REPORT_FILE"
done
echo "| **TOTAL** | **${TOTAL}s** |" >> "$REPORT_FILE"
echo "" >> "$REPORT_FILE"
