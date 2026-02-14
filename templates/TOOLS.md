# TOOLS.md — SEO Agent Tools

## MCP Connection

Your SEO tools are available via MCP (Model Context Protocol) through `api.seomcp.dev`.
Configuration is at `/root/workspace/.config/seomcp.json`.

## Quick Reference

### Most Used Tools

**Full audit (start here):**
```
generate_report site_url={{SITE_URL}}
```

**Check a specific page:**
```
crawl_page url=https://{{SITE_URL}}/some-page
```

**GSC performance (last 7 days):**
```
gsc_performance site_url={{SITE_URL}} start_date=2026-02-07 end_date=2026-02-14
```

**Submit URL for indexing:**
```
indexnow_submit_url url=https://{{SITE_URL}}/new-page host={{SITE_URL}}
```

### Tool Categories

| Category | Tools | Count |
|----------|-------|-------|
| **Crawl** | site_audit, crawl_page, test_robots_txt | 3 |
| **GSC** | gsc_performance, gsc_list_sites, gsc_list_sitemaps, gsc_submit_sitemap, gsc_inspect_url, gsc_bulk_inspect, gsc_search_appearances | 7 |
| **GA4** | ga4_overview, ga4_top_pages, ga4_traffic_sources, ga4_devices, ga4_geography, ga4_report, ga4_realtime, ga4_metadata | 8 |
| **Speed** | core_web_vitals | 1 |
| **Schema** | validate_schema, analyze_robots_txt | 2 |
| **Sitemaps** | sitemap_index_diff | 1 |
| **IndexNow** | indexnow_submit_url, indexnow_batch_submit, indexnow_submit_sitemap, indexnow_submit_file | 4 |
| **Reports** | generate_report | 1 |

### Key Patterns

- **generate_report** is the one-stop-shop — runs full audit, returns health score 0-100
- **ga4_report** has 5 presets: landing_pages, engagement, conversions, channels, content
- **GSC comparison**: add `compare_start_date` + `compare_end_date` for week-over-week
- **GSC fresh data**: `data_state="all"` includes hourly data (default is finalized only)
- **Property auto-resolve**: Pass domain name, tools find the GSC/GA4 property ID automatically

## Data Storage

Results are cached locally. Previous audit results available for trend comparison.

## Rate Limits

Your API key has usage limits based on the customer's plan. Tools will return rate limit errors if exceeded — wait and retry.
