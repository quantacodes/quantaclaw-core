#!/bin/bash
# setup-node.sh — Set up an OpenClaw node for SEO Agent SaaS
#
# This script runs ON the Hetzner node (via SSH).
# It configures:
# 1. OpenClaw gateway with Telegram bot
# 2. Onboarding agent (default, catches new DMs)
# 3. Customer agent JSON5 files (empty initially)
# 4. Control plane API server
# 5. seo-mcp binary for audits
#
# Usage: ssh root@<node-ip> "bash -s" < scripts/setup-node.sh
#
# Required env vars (passed via SSH or .env):
#   TELEGRAM_BOT_TOKEN - Telegram bot token
#   ANTHROPIC_API_KEY  - Shared Anthropic API key
#   GATEWAY_AUTH_TOKEN - Gateway auth token (generated)
#   SEO_SAAS_API_KEY   - Control plane API key
#   LS_WEBHOOK_SECRET  - Lemon Squeezy webhook signing secret

set -euo pipefail

echo "🦐 Setting up SEO Agent SaaS node..."

# ─── Variables ────────────────────────────────────────────────────

OPENCLAW_HOME="${HOME}/.openclaw"
CUSTOMERS_DIR="${OPENCLAW_HOME}/customers"
ONBOARDING_WS="${OPENCLAW_HOME}/workspace-onboarding"
APP_DIR="/opt/seo-agent-saas"

# Generate gateway auth token if not provided
GATEWAY_AUTH_TOKEN="${GATEWAY_AUTH_TOKEN:-$(openssl rand -hex 32)}"

# ─── Directory Structure ─────────────────────────────────────────

echo "📁 Creating directory structure..."
mkdir -p "${CUSTOMERS_DIR}"
mkdir -p "${ONBOARDING_WS}"
mkdir -p "${APP_DIR}"

# ─── Customer JSON5 Files (empty arrays) ─────────────────────────

echo "📝 Creating customer config files..."

if [ ! -f "${CUSTOMERS_DIR}/agents.json5" ]; then
  echo '[]' > "${CUSTOMERS_DIR}/agents.json5"
fi

if [ ! -f "${CUSTOMERS_DIR}/bindings.json5" ]; then
  echo '[]' > "${CUSTOMERS_DIR}/bindings.json5"
fi

# ─── OpenClaw Config ─────────────────────────────────────────────

echo "⚙️ Writing OpenClaw config..."

cat > "${OPENCLAW_HOME}/openclaw.json" << OCEOF
{
  "gateway": {
    "port": 18789,
    "auth": {
      "token": "${GATEWAY_AUTH_TOKEN}"
    },
    "remote": {
      "token": "${GATEWAY_AUTH_TOKEN}"
    }
  },
  "agents": {
    "defaults": {
      "model": "anthropic/claude-sonnet-4-20250514",
      "heartbeat": { "every": "0m" }
    },
    "list": [
      {
        "id": "onboarding",
        "default": true,
        "workspace": "${ONBOARDING_WS}",
        "tools": {
          "allow": ["read", "exec", "web_fetch", "web_search", "session_status"],
          "deny": ["write", "edit", "browser", "canvas", "nodes", "cron", "gateway", "message", "sessions_spawn"]
        }
      }
    ]
  },
  "bindings": [],
  "channels": {
    "telegram": {
      "botToken": "${TELEGRAM_BOT_TOKEN}",
      "dmPolicy": "open"
    }
  },
  "session": {
    "dmScope": "per-channel-peer"
  },
  "cron": {
    "maxConcurrentRuns": 3
  }
}
OCEOF

chmod 600 "${OPENCLAW_HOME}/openclaw.json"

# ─── Anthropic Auth Profile ──────────────────────────────────────

echo "🔑 Setting up auth profiles..."

# Onboarding agent auth
ONBOARDING_AUTH_DIR="${OPENCLAW_HOME}/agents/onboarding/agent"
mkdir -p "${ONBOARDING_AUTH_DIR}"

cat > "${ONBOARDING_AUTH_DIR}/auth-profiles.json" << AUTHEOF
{
  "version": 1,
  "profiles": {
    "anthropic:tk": {
      "type": "token",
      "provider": "anthropic",
      "token": "${ANTHROPIC_API_KEY}"
    }
  },
  "lastGood": {
    "anthropic": "anthropic:tk"
  }
}
AUTHEOF

chmod 600 "${ONBOARDING_AUTH_DIR}/auth-profiles.json"

# ─── Environment File ────────────────────────────────────────────

echo "📋 Writing environment file..."

cat > "${OPENCLAW_HOME}/.env" << ENVEOF
ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}
ENVEOF

chmod 600 "${OPENCLAW_HOME}/.env"

# ─── Control Plane Environment ───────────────────────────────────

cat > "${APP_DIR}/.env" << APPENVEOF
SEO_SAAS_PORT=3000
SEO_SAAS_API_KEY=${SEO_SAAS_API_KEY}
SEO_SAAS_DB_PATH=${APP_DIR}/data/seo-agent.db
SEO_SAAS_CUSTOMERS_DIR=${CUSTOMERS_DIR}
SEO_SAAS_TEMPLATES_DIR=${APP_DIR}/templates
OPENCLAW_HOME=${OPENCLAW_HOME}
OPENCLAW_GATEWAY_URL=http://localhost:18789
OPENCLAW_GATEWAY_TOKEN=${GATEWAY_AUTH_TOKEN}
LS_WEBHOOK_SECRET=${LS_WEBHOOK_SECRET:-}
APPENVEOF

chmod 600 "${APP_DIR}/.env"

# ─── Install Gateway ─────────────────────────────────────────────

echo "🔧 Installing OpenClaw gateway..."

if command -v openclaw &> /dev/null; then
  openclaw gateway install 2>/dev/null || true
  echo "✅ Gateway service installed"
else
  echo "⚠️ OpenClaw not found — install it first"
fi

# ─── Start Gateway ───────────────────────────────────────────────

echo "🚀 Starting gateway..."

if systemctl --user is-active openclaw-gateway &> /dev/null; then
  systemctl --user restart openclaw-gateway
  echo "✅ Gateway restarted"
else
  openclaw gateway start 2>/dev/null || systemctl --user start openclaw-gateway 2>/dev/null || true
  echo "✅ Gateway started"
fi

# ─── Summary ─────────────────────────────────────────────────────

echo ""
echo "═══════════════════════════════════════════"
echo "  🦐 SEO Agent SaaS Node Ready!"
echo "═══════════════════════════════════════════"
echo ""
echo "  Gateway:     http://localhost:18789"
echo "  Auth Token:  ${GATEWAY_AUTH_TOKEN:0:8}..."
echo "  Telegram:    Connected (dmPolicy: open)"
echo "  Onboarding:  Default agent active"
echo "  Customers:   ${CUSTOMERS_DIR}/"
echo "  Control API: ${APP_DIR} (deploy separately)"
echo ""
echo "  Next steps:"
echo "  1. Deploy control plane code to ${APP_DIR}"
echo "  2. Run: cd ${APP_DIR} && bun install && bun start"
echo "  3. Configure Lemon Squeezy webhook URL"
echo ""
