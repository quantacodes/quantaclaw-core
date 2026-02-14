#!/usr/bin/env bash
# Sitemap diff + IndexNow submission.
#
# Compares current sitemap with last known sitemap to detect new/changed URLs.
# Submits discovered URLs via IndexNow for faster search engine indexing.
#
# Usage: bash skills/seo-agent/scripts/submit-indexnow.sh

set -euo pipefail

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

mkdir -p reports/sitemaps

SITEMAP_CURRENT="reports/sitemaps/current.txt"
SITEMAP_PREVIOUS="reports/sitemaps/previous.txt"
NEW_URLS_FILE="reports/sitemaps/new-urls.txt"

# Fetch current sitemap URLs
echo "Fetching sitemap for ${SITE_URL}..."
SITEMAP_URL="https://${SITE_URL}/sitemap.xml"

# Try to fetch and extract URLs from sitemap
curl -sL "$SITEMAP_URL" 2>/dev/null | grep -oP '(?<=<loc>).*?(?=</loc>)' | sort > "$SITEMAP_CURRENT" || {
  echo "Could not fetch sitemap from ${SITEMAP_URL}"
  echo "Trying sitemap_index.xml..."
  curl -sL "https://${SITE_URL}/sitemap_index.xml" 2>/dev/null | grep -oP '(?<=<loc>).*?(?=</loc>)' | sort > "$SITEMAP_CURRENT" || {
    echo "No sitemap found. Cannot detect new pages automatically."
    exit 0
  }
}

URL_COUNT=$(wc -l < "$SITEMAP_CURRENT" | tr -d ' ')
echo "Found ${URL_COUNT} URLs in sitemap"

# Compare with previous sitemap
if [ -f "$SITEMAP_PREVIOUS" ]; then
  comm -13 "$SITEMAP_PREVIOUS" "$SITEMAP_CURRENT" > "$NEW_URLS_FILE"
  NEW_COUNT=$(wc -l < "$NEW_URLS_FILE" | tr -d ' ')
  
  if [ "$NEW_COUNT" -eq 0 ]; then
    echo "No new URLs found since last check."
    # Update previous for next run
    cp "$SITEMAP_CURRENT" "$SITEMAP_PREVIOUS"
    exit 0
  fi
  
  echo "Found ${NEW_COUNT} new URLs:"
  cat "$NEW_URLS_FILE"
  echo ""
  
  # Submit via seo-mcp or direct IndexNow
  URLS=$(paste -sd',' "$NEW_URLS_FILE")
  
  if command -v mcporter &>/dev/null; then
    echo "Submitting to IndexNow via mcporter..."
    mcporter call seo-mcp indexnow_submit "site_url=${SITE_URL}" "urls=${URLS}" 2>&1
  elif [ -x "$SEO_MCP" ]; then
    echo "Submitting to IndexNow via seo-mcp..."
    "$SEO_MCP" indexnow_submit --site "$SITE_URL" --urls "$URLS" 2>&1
  else
    echo "WARNING: Cannot submit — neither mcporter nor seo-mcp found"
  fi
  
  echo "✅ Submitted ${NEW_COUNT} URLs for indexing"
else
  echo "First run — saving sitemap baseline. Will detect changes on next run."
fi

# Save current as previous for next comparison
cp "$SITEMAP_CURRENT" "$SITEMAP_PREVIOUS"
