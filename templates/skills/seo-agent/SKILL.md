---
name: seo-agent
description: SEO audit, monitoring, and indexing tools for {{site_url}}
metadata: {"openclaw": {"always": true}}
---

# SEO Agent Skill

Automated SEO monitoring and optimization for **{{site_url}}**.

## Available Commands

### 1. Run Full Audit
```bash
bash skills/seo-agent/scripts/run-audit.sh
```
Runs a comprehensive SEO audit via seo-mcp. Results are saved to `reports/YYYY-MM-DD.json`.

**When to use:** Daily cron trigger, or when customer asks "how's my site?"

### 2. Check Indexing Status
```bash
seo-mcp check_indexing --site {{site_url}}
```
Reports pages indexed vs submitted in search engines.

**When to use:** Customer asks about indexing, or after submitting new pages.

### 3. Submit to IndexNow
```bash
bash skills/seo-agent/scripts/submit-indexnow.sh
```
Detects new/changed pages and submits them to search engines for faster indexing via IndexNow protocol.

**When to use:** After audit detects unindexed pages, or customer asks to submit pages.

### 4. Check Budget
```bash
bash skills/seo-agent/scripts/check-budget.sh
```
Advisory check on token usage for the current day.

**When to use:** Before heavy operations, or periodically during conversations.

## Audit Workflow (Cron)

When triggered by cron:
1. Run full audit: `bash skills/seo-agent/scripts/run-audit.sh`
2. Read the report from `reports/`
3. Compare with previous reports in `reports/` for trends
4. Apply smart notification rules:
   - 🔴 **Critical issues found** → Send full details + recommended actions
   - 🟡 **Warnings only** → Brief summary + "Want me to investigate?"
   - 🔵 **Minor changes** → Bundle into weekly summary (don't send daily)
   - ✅ **No changes** → Single line: "✅ {{site_url}} looks good today."
5. If new unindexed pages detected, auto-submit via IndexNow
6. Log audit results to memory

## Audit Workflow (Manual)

When the customer asks for an audit:
1. Run full audit
2. Present complete results (no filtering — they asked for it)
3. Highlight top 3 actionable improvements
4. Offer to fix what's fixable (e.g., submit pages, update meta)

## Conversation Guidelines

- Answer SEO questions about {{site_url}} using latest audit data
- Reference specific numbers from reports
- Compare with previous audits when relevant
- Suggest concrete next steps (not generic SEO advice)
- If asked about something outside your monitoring scope, be honest about limitations

## Circuit Breakers

- Same tool called >5 times in sequence → stop and explain
- Same error >3 times → stop retrying, explain the issue
- These protect the customer's API key from runaway costs
