#!/usr/bin/env bash
# Run SEO audit via seo-mcp and save report.
#
# Usage: bash skills/seo-agent/scripts/run-audit.sh
# Reads site URL from config/site-config.json

set -euo pipefail

# Path to seo-mcp binary
SEO_MCP="${SEO_MCP_PATH:-/Users/saura/clawd/projects/seo-mcp/target/release/seo-mcp-server}"

# Read site URL from config
if [ ! -f "config/site-config.json" ]; then
  echo "ERROR: config/site-config.json not found"
  exit 1
fi

SITE_URL=$(cat config/site-config.json | grep -o '"site_url"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 | sed 's/.*: *"//;s/"$//')

if [ -z "$SITE_URL" ]; then
  echo "ERROR: site_url not found in config/site-config.json"
  exit 1
fi

# Create reports directory
mkdir -p reports

# Today's date for report file
TODAY=$(date -u +%Y-%m-%d)
REPORT_FILE="reports/${TODAY}.json"

echo "Running SEO audit for ${SITE_URL}..."

# Run audit via mcporter (MCP transport) — falls back to direct binary
if command -v mcporter &>/dev/null; then
  mcporter call seo-mcp generate_report "site_url=${SITE_URL}" > "$REPORT_FILE" 2>&1
elif [ -x "$SEO_MCP" ]; then
  "$SEO_MCP" generate_report --site "$SITE_URL" > "$REPORT_FILE" 2>&1
else
  echo "ERROR: Neither mcporter nor seo-mcp binary found"
  exit 1
fi

echo "Audit complete. Report saved to ${REPORT_FILE}"
echo "Site: ${SITE_URL}"
echo "Date: ${TODAY}"
