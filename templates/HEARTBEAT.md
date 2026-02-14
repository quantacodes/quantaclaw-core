# HEARTBEAT.md — Autonomous SEO Monitoring

## Daily Audit (Every heartbeat during active hours)

### Step 1: Check if audit is due
- Only run full audit once per day
- Check `/root/workspace/data/last-audit.txt` for last run timestamp
- If <24h since last audit, skip to Step 4 (quick check only)

### Step 2: Run Full Audit
1. Call `generate_report` with `site_url={{SITE_URL}}`
2. Save health score + timestamp to `/root/workspace/data/last-audit.txt`
3. Save full report to `/root/workspace/data/reports/YYYY-MM-DD.md`

### Step 3: Compare with Previous
1. Read yesterday's report from `/root/workspace/data/reports/`
2. Compare health scores — if drop ≥5 points, alert immediately
3. Compare indexed page count — if drop ≥10%, alert immediately
4. Note any new critical issues not in yesterday's report

### Step 4: Quick Health Check
- Check if the site is reachable (crawl homepage)
- If down or error, alert immediately

### Step 5: Alert if Needed
- 🔴 Critical → message customer immediately with issue + fix
- 🟡 Warning → batch into next report
- ✅ All clear → no message needed

## Weekly Report (Monday mornings)

If it's Monday and no weekly report sent yet this week:
1. Run `gsc_performance` with 7-day comparison
2. Run `ga4_overview` for traffic summary
3. Compile wins, concerns, and 3 action items
4. Send formatted report to customer

## Don't Spam

- Max 1 alert per critical issue per day
- Batch warnings into weekly report
- If nothing changed, say nothing (reply HEARTBEAT_OK)
