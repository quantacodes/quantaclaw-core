# Deploy Hardening Roadmap

## Phase 1: Critical Security (est. 30 min)
- [ ] 1.1 Remove default API key fallback in auth middleware — 503 if unset + constant-time comparison
- [ ] 1.2 Remove Telegram token from verify endpoint — just check Hetzner server status
- [ ] 1.3 LS webhook signature bypass — `return false` when secret unset
- [ ] 1.4 Discard `rootPassword` from Hetzner response

## Phase 2: Important Hardening (est. 1.5 hr)
- [ ] 2.1 Base64 encode authProfiles JSON (like other values)
- [ ] 2.2 Add `AbortSignal.timeout(30_000)` to all Hetzner API calls
- [ ] 2.3 Add Telegram token pattern to `REDACT_PATTERNS` in security.ts
- [ ] 2.4 Make SSH key ID + server type + location configurable via env vars
- [ ] 2.5 Add Hetzner labels on created servers (`managed-by: seo-agent-saas`)
- [ ] 2.6 Validate required env vars at startup (fail fast)
- [ ] 2.7 Persist iptables + disable cloud-init re-run in user-data
- [ ] 2.8 Scrub deploy log of potential secrets after completion
- [ ] 2.9 Add server list pagination (>50 servers)
- [ ] 2.10 Add basic rate limit / max server count on deploy

## Phase 3: Optimization (est. 1.5 hr)
- [ ] 3.1 Remove `sleep 5` — poll gateway with 1s intervals
- [ ] 3.2 Pre-bake `gateway install` in snapshot, user-data only does `gateway start`
- [ ] 3.3 Return `202 Accepted` + poll URL for async deploy
- [ ] 3.4 Add gateway watchdog cron in user-data
- [ ] 3.5 Deploy correlation IDs for tracking
- [ ] 3.6 Check CX22/CAX11 pricing compatibility
- [ ] 3.7 Multi-region env var support
