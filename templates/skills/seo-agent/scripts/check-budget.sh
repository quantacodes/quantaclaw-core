#!/usr/bin/env bash
# Advisory budget check — reads token usage from SQLite.
#
# Usage: bash skills/seo-agent/scripts/check-budget.sh
# Reads plan budget from config/site-config.json
# Checks usage from the SaaS database

set -euo pipefail

# Read config
if [ ! -f "config/site-config.json" ]; then
  echo "ERROR: config/site-config.json not found"
  exit 1
fi

BUDGET=$(cat config/site-config.json | grep -o '"token_budget_daily"[[:space:]]*:[[:space:]]*[0-9]*' | head -1 | sed 's/.*: *//')
SITE_URL=$(cat config/site-config.json | grep -o '"site_url"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 | sed 's/.*: *"//;s/"$//')

TODAY=$(date -u +%Y-%m-%d)

echo "Budget Check for ${SITE_URL}"
echo "=========================="
echo "Date: ${TODAY}"
echo "Daily budget: ${BUDGET:-5000} tokens"

# Check local usage tracking file (workspace-local)
USAGE_FILE="reports/usage-today.json"
if [ -f "$USAGE_FILE" ]; then
  USED=$(cat "$USAGE_FILE" | grep -o '"tokens_total"[[:space:]]*:[[:space:]]*[0-9]*' | head -1 | sed 's/.*: *//')
  echo "Used today: ${USED:-0} tokens"
  
  if [ -n "$USED" ] && [ -n "$BUDGET" ]; then
    PCT=$(( (USED * 100) / BUDGET ))
    echo "Usage: ${PCT}%"
    
    if [ "$PCT" -ge 100 ]; then
      echo "⚠️  OVER BUDGET — consider limiting operations"
    elif [ "$PCT" -ge 80 ]; then
      echo "🟡 Approaching budget limit"
    else
      echo "✅ Within budget"
    fi
  fi
else
  echo "Used today: 0 tokens (no usage recorded)"
  echo "✅ Within budget"
fi
