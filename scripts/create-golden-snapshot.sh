#!/usr/bin/env bash
# create-golden-snapshot.sh — Build a golden Hetzner snapshot for SEO Agent SaaS
#
# This creates a server, configures EVERYTHING except credentials, snapshots it,
# then deletes the build server. The resulting snapshot is used by deploy-userdata.sh.
#
# What gets baked in:
#   - Ubuntu 24.04 LTS
#   - Node.js 22 LTS
#   - OpenClaw (latest)
#   - Full OpenClaw config (no secrets)
#   - Directory structure (/root/.openclaw/agents/main/agent/, /root/workspace/)
#   - apt-daily disabled + masked
#   - loginctl linger enabled for root
#   - seo-mcp binary (optional, if available)
#
# What does NOT get baked in (injected at deploy time via user-data):
#   - Anthropic API key (auth-profiles.json)
#   - Telegram bot token (.env)
#   - Gateway start (runs after credentials are injected)
#
# Usage:
#   ./create-golden-snapshot.sh [snapshot_name]
#
# Output: Snapshot ID (use as SNAPSHOT_ID in deploy-userdata.sh)

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

SNAPSHOT_NAME="${1:-openclaw-seo-agent-$(date +%Y%m%d-%H%M)}"
SERVER_TYPE="cpx11"
LOCATION="ash"
SSH_KEY_ID="107057789"
SSH_KEY="$HOME/.ssh/id_rsa_hetzner"
HETZNER_TOKEN="${HETZNER_API_TOKEN:?ERROR: Set HETZNER_API_TOKEN env var}"
SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o BatchMode=yes -o LogLevel=ERROR"
BUILD_SERVER_NAME="golden-build-$(date +%s)"

T_START=$(date +%s)

echo -e "${YELLOW}🏗️  Building golden snapshot: $SNAPSHOT_NAME${NC}"
echo ""

# === Step 1: Create build server from Ubuntu 24.04 ===
echo -e "${CYAN}[1/7] Creating build server...${NC}"
PAYLOAD=$(python3 -c "
import json, sys
print(json.dumps({
    'name': sys.argv[1],
    'server_type': sys.argv[2],
    'image': 'ubuntu-24.04',
    'location': sys.argv[3],
    'ssh_keys': [int(sys.argv[4])],
    'start_after_create': True
}))
" "$BUILD_SERVER_NAME" "$SERVER_TYPE" "$LOCATION" "$SSH_KEY_ID")

SERVER_JSON=$(curl -sf -X POST "https://api.hetzner.cloud/v1/servers" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD")

SERVER_ID=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['id'])")
SERVER_IP=$(echo "$SERVER_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['server']['public_net']['ipv4']['ip'])")

echo -e "  Server: $BUILD_SERVER_NAME (ID: $SERVER_ID, IP: $SERVER_IP)"

# Cleanup trap — destroy build server on failure
cleanup() {
  echo -e "\n${RED}🗑️  Destroying build server $SERVER_ID...${NC}"
  curl -sf -X DELETE "https://api.hetzner.cloud/v1/servers/$SERVER_ID" \
    -H "Authorization: Bearer $HETZNER_TOKEN" >/dev/null 2>&1 || true
}
trap cleanup ERR

# === Step 2: Wait for SSH ===
echo -e "${CYAN}[2/7] Waiting for SSH...${NC}"
for i in $(seq 1 60); do
  ssh $SSH_OPTS "root@$SERVER_IP" "true" 2>/dev/null && break
  [[ $i -eq 60 ]] && { echo -e "${RED}SSH timeout${NC}"; exit 1; }
  sleep 2
done
ssh-keygen -R "$SERVER_IP" 2>/dev/null || true
echo -e "  SSH ready"

# === Step 3: Install Node.js 22 ===
echo -e "${CYAN}[3/7] Installing Node.js 22...${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "
set -euo pipefail
# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
node --version
npm --version
"
echo -e "  Node.js installed"

# === Step 4: Install OpenClaw ===
echo -e "${CYAN}[4/7] Installing OpenClaw...${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "
set -euo pipefail
npm install -g openclaw
openclaw --version
"
echo -e "  OpenClaw installed"

# === Step 5: Configure everything (no secrets) ===
echo -e "${CYAN}[5/7] Pre-configuring OpenClaw (no secrets)...${NC}"

# Generate config JSON locally, scp it over
CONFIG_JSON=$(python3 -c "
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

TMPDIR_BUILD=$(mktemp -d)
echo "$CONFIG_JSON" > "$TMPDIR_BUILD/openclaw.json"

ssh $SSH_OPTS "root@$SERVER_IP" "
mkdir -p /root/.openclaw/agents/main/agent /root/workspace
chmod 700 /root/.openclaw
"

SCP_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o LogLevel=ERROR"
scp $SCP_OPTS "$TMPDIR_BUILD/openclaw.json" "root@$SERVER_IP:/root/.openclaw/openclaw.json"
ssh $SSH_OPTS "root@$SERVER_IP" "chmod 600 /root/.openclaw/openclaw.json"

# Copy SOUL.md and AGENTS.md templates into workspace
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_DIR="$SCRIPT_DIR/../templates"

if [[ -f "$TEMPLATE_DIR/SOUL.md" ]]; then
  scp $SCP_OPTS "$TEMPLATE_DIR/SOUL.md" "root@$SERVER_IP:/root/workspace/SOUL.md"
  echo -e "  SOUL.md template copied"
fi
if [[ -f "$TEMPLATE_DIR/AGENTS.md" ]]; then
  scp $SCP_OPTS "$TEMPLATE_DIR/AGENTS.md" "root@$SERVER_IP:/root/workspace/AGENTS.md"
  echo -e "  AGENTS.md template copied"
fi

rm -rf "$TMPDIR_BUILD"
echo -e "  Config + templates written (no secrets)"

# === Step 6: Harden — disable apt-daily, enable linger, clean up ===
echo -e "${CYAN}[6/7] Hardening snapshot...${NC}"
ssh $SSH_OPTS "root@$SERVER_IP" "
set -euo pipefail

# Disable apt-daily (causes daemon-reexec which kills user services)
systemctl disable apt-daily-upgrade.timer apt-daily.timer 2>/dev/null || true
systemctl stop apt-daily-upgrade.timer apt-daily.timer apt-daily-upgrade.service 2>/dev/null || true
systemctl mask apt-daily-upgrade.service apt-daily.service 2>/dev/null || true

# Enable linger for root (systemd user services survive without login session)
loginctl enable-linger root

# Ensure XDG_RUNTIME_DIR exists for root user services
mkdir -p /run/user/0
chown root:root /run/user/0

# Clean up for smaller snapshot
apt-get clean
rm -rf /var/lib/apt/lists/*
rm -rf /tmp/*
rm -f /var/log/*.log
journalctl --vacuum-size=10M 2>/dev/null || true

echo 'Hardening complete'
"
echo -e "  Hardened + cleaned"

# === Step 7: Stop server and create snapshot ===
echo -e "${CYAN}[7/7] Creating snapshot (this takes 1-3 minutes)...${NC}"

# Power off cleanly
ssh $SSH_OPTS "root@$SERVER_IP" "sync && poweroff" 2>/dev/null || true
sleep 10

# Wait for server to be off
for i in $(seq 1 30); do
  STATUS=$(curl -sf "https://api.hetzner.cloud/v1/servers/$SERVER_ID" \
    -H "Authorization: Bearer $HETZNER_TOKEN" | \
    python3 -c "import json,sys; print(json.load(sys.stdin)['server']['status'])")
  [[ "$STATUS" == "off" ]] && break
  sleep 5
done

# Create snapshot
SNAP_JSON=$(curl -sf -X POST "https://api.hetzner.cloud/v1/servers/$SERVER_ID/actions/create_image" \
  -H "Authorization: Bearer $HETZNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"description\":\"$SNAPSHOT_NAME\",\"type\":\"snapshot\"}")

SNAP_ID=$(echo "$SNAP_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['image']['id'])")
ACTION_ID=$(echo "$SNAP_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['action']['id'])")

echo -e "  Snapshot ID: ${GREEN}$SNAP_ID${NC} (creating...)"

# Wait for snapshot to complete
for i in $(seq 1 60); do
  ACTION_STATUS=$(curl -sf "https://api.hetzner.cloud/v1/actions/$ACTION_ID" \
    -H "Authorization: Bearer $HETZNER_TOKEN" | \
    python3 -c "import json,sys; print(json.load(sys.stdin)['action']['status'])")
  [[ "$ACTION_STATUS" == "success" ]] && break
  [[ "$ACTION_STATUS" == "error" ]] && { echo -e "${RED}Snapshot failed!${NC}"; exit 1; }
  sleep 5
done

echo -e "  Snapshot complete ✅"

# === Destroy build server ===
echo -e "${CYAN}Destroying build server...${NC}"
curl -sf -X DELETE "https://api.hetzner.cloud/v1/servers/$SERVER_ID" \
  -H "Authorization: Bearer $HETZNER_TOKEN" >/dev/null
trap - ERR  # Clear cleanup trap
echo -e "  Build server destroyed"

# === Done ===
T_END=$(date +%s)
echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo -e "${GREEN}✅ Golden snapshot created!${NC}"
echo -e "${GREEN}═══════════════════════════════════════════════════${NC}"
echo ""
echo -e "  Snapshot ID:   ${GREEN}$SNAP_ID${NC}"
echo -e "  Snapshot name: $SNAPSHOT_NAME"
echo -e "  Build time:    $(( T_END - T_START ))s"
echo ""
echo -e "  Use in deploy-userdata.sh:"
echo -e "    ${CYAN}SNAPSHOT_ID=$SNAP_ID ./deploy-userdata.sh my-bot 'tg-token' 'anthropic-key'${NC}"
echo ""
echo -e "  Or update the default in deploy-userdata.sh:"
echo -e "    ${CYAN}SNAPSHOT_ID=\"$SNAP_ID\"${NC}"
echo ""
