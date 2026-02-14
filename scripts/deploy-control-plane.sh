#!/bin/bash
# deploy-control-plane.sh — Deploy the control plane API to a Hetzner node
#
# Tars up the source, SCPs to node, installs deps, starts service.
#
# Usage: bash scripts/deploy-control-plane.sh <node-ip>

set -euo pipefail

NODE_IP="${1:?Usage: deploy-control-plane.sh <node-ip>}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_rsa_hetzner}"
APP_DIR="/opt/seo-agent-saas"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "🦐 Deploying control plane to ${NODE_IP}..."

# ─── Package ──────────────────────────────────────────────────────

echo "📦 Packaging..."
DEPLOY_TAR="/tmp/seo-agent-saas-deploy.tar.gz"

tar czf "${DEPLOY_TAR}" \
  --exclude=node_modules \
  --exclude=.git \
  --exclude=data \
  --exclude=reviews \
  --exclude=research \
  --exclude=specs \
  --exclude=waitlist \
  --exclude='*.test.ts' \
  --exclude=bun.lock \
  -C "${PROJECT_DIR}" \
  src/ templates/ scripts/ package.json tsconfig.json

echo "   $(du -h ${DEPLOY_TAR} | cut -f1) packaged"

# ─── Upload ───────────────────────────────────────────────────────

echo "📤 Uploading to ${NODE_IP}..."
scp -i "${SSH_KEY}" -o StrictHostKeyChecking=no \
  "${DEPLOY_TAR}" "root@${NODE_IP}:/tmp/"

# ─── Install ─────────────────────────────────────────────────────

echo "🔧 Installing on node..."
ssh -i "${SSH_KEY}" -o StrictHostKeyChecking=no "root@${NODE_IP}" bash -s << 'REMOTE'
set -euo pipefail

APP_DIR="/opt/seo-agent-saas"
mkdir -p "${APP_DIR}/data"

cd "${APP_DIR}"
tar xzf /tmp/seo-agent-saas-deploy.tar.gz
rm /tmp/seo-agent-saas-deploy.tar.gz

# Install deps
if command -v bun &> /dev/null; then
  bun install --production 2>/dev/null
  echo "✅ Dependencies installed"
else
  echo "⚠️ Bun not found — install it: curl -fsSL https://bun.sh/install | bash"
  exit 1
fi

# Create systemd service
cat > /etc/systemd/system/seo-agent-api.service << 'SVCEOF'
[Unit]
Description=SEO Agent SaaS Control Plane
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/seo-agent-saas
EnvironmentFile=/opt/seo-agent-saas/.env
ExecStart=/root/.bun/bin/bun run src/api/server.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
SVCEOF

systemctl daemon-reload
systemctl enable seo-agent-api
systemctl restart seo-agent-api

echo "✅ Control plane API running"
REMOTE

# ─── Verify ──────────────────────────────────────────────────────

echo "🔍 Verifying..."
sleep 3

HEALTH=$(ssh -i "${SSH_KEY}" -o StrictHostKeyChecking=no "root@${NODE_IP}" \
  "curl -s http://localhost:3000/health" 2>/dev/null || echo '{"status":"error"}')

if echo "${HEALTH}" | grep -q '"ok"'; then
  echo ""
  echo "═══════════════════════════════════════════"
  echo "  ✅ Control Plane Deployed!"
  echo "═══════════════════════════════════════════"
  echo "  Health: ${HEALTH}"
  echo "  URL:    http://${NODE_IP}:3000"
  echo ""
else
  echo "⚠️ Health check failed: ${HEALTH}"
  echo "   Check logs: ssh root@${NODE_IP} journalctl -u seo-agent-api -f"
fi
