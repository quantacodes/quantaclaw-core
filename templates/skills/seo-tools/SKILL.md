---
name: seo-tools
description: "SEO analysis tools via seomcp.dev API. Run audits, check GSC/GA4, submit to IndexNow, validate schema. Use when the user asks about SEO, traffic, rankings, indexing, or site health."
version: "1.0.0"
---

# SEO Tools Skill

You have access to 37 SEO tools via the seomcp.dev API.

## Configuration

Your API key is stored at `/root/workspace/.config/seomcp.json`:
```json
{
  "seomcp_api_key": "sk_live_...",
  "seomcp_api_url": "https://api.seomcp.dev/mcp"
}
```

## How to Use Tools

Use `exec` to call the API. Read the config first to get the API key:

```bash
# Read config
SEOMCP_CONFIG=$(cat /root/workspace/.config/seomcp.json)
API_KEY=$(echo "$SEOMCP_CONFIG" | python3 -c "import sys,json; print(json.load(sys.stdin)['seomcp_api_key'])")

# Call any tool
curl -s -X POST https://api.seomcp.dev/mcp \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"TOOL_NAME","arguments":{"key":"value"}},"id":1}'
```

## Available Tools (37 total)

### Most Used

| Tool | Use For | Example Args |
|------|---------|-------------|
| `generate_report` | **Full SEO audit** (start here) | `{"site_url":"example.com"}` |
| `crawl_page` | Check specific page | `{"url":"https://example.com/page"}` |
| `gsc_performance` | GSC metrics | `{"site_url":"example.com","start_date":"2026-02-07","end_date":"2026-02-14"}` |
| `gsc_inspect_url` | Check if URL is indexed | `{"site_url":"example.com","inspection_url":"https://example.com/page"}` |
| `indexnow_submit_url` | Submit for indexing | `{"url":"https://example.com/new-page","host":"example.com"}` |
| `core_web_vitals` | Page speed | `{"url":"https://example.com"}` |
| `validate_schema` | Check structured data | `{"url":"https://example.com"}` |

### All Categories

**Crawl:** site_audit, crawl_page, test_robots_txt
**GSC:** gsc_performance, gsc_list_sites, gsc_list_sitemaps, gsc_submit_sitemap, gsc_inspect_url, gsc_bulk_inspect, gsc_search_appearances
**GA4:** ga4_overview, ga4_top_pages, ga4_traffic_sources, ga4_devices, ga4_geography, ga4_report, ga4_realtime, ga4_metadata
**Speed:** core_web_vitals
**Schema:** validate_schema, analyze_robots_txt
**Sitemaps:** sitemap_index_diff
**IndexNow:** indexnow_submit_url, indexnow_batch_submit, indexnow_submit_sitemap, indexnow_submit_file
**Reports:** generate_report

## Key Patterns

- **generate_report** is the one-stop audit — returns health score 0-100 with all issues
- **gsc_performance** with `compare_start_date`/`compare_end_date` gives week-over-week trends
- **ga4_report** has presets: `landing_pages`, `engagement`, `conversions`, `channels`, `content`
- Property auto-resolve: just pass domain name, tools find GSC/GA4 property ID

## Error Handling

- **401**: API key invalid or expired
- **429**: Rate limit exceeded — wait and retry
- **500**: Server error — retry once, then report to user

## Important

- Always summarize results for the user — don't dump raw JSON
- Compare with previous results when available (check `/root/workspace/data/reports/`)
- Store audit results to `/root/workspace/data/reports/YYYY-MM-DD.md` for trending
