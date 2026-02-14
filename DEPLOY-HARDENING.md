# Deploy Hardening Roadmap

## Phase 1: Critical Security ✅ (Barnacle APPROVED)
- [x] 1.1 Remove default API key fallback — 503 if unset + constant-time comparison
- [x] 1.2 Remove Telegram token from verify endpoint
- [x] 1.3 LS webhook signature bypass — return false when secret unset
- [x] 1.4 Discard rootPassword from Hetzner response

## Phase 2: Important Hardening ✅ (Barnacle APPROVED)
- [x] 2.1 Base64 encode authProfiles JSON
- [x] 2.2 AbortSignal.timeout(30s) on all Hetzner API calls
- [x] 2.3 Add Telegram token pattern to REDACT_PATTERNS
- [x] 2.4 SSH key ID + server type + location configurable via env vars
- [x] 2.5 Hetzner labels on created servers (managed-by: seo-agent-saas)
- [x] 2.6 Validate required env vars at startup (fail fast)
- [x] 2.7 Persistent iptables + disable cloud-init re-run
- [x] 2.8 Scrub deploy log of potential secrets
- [x] 2.9 Server list pagination (>50 servers)
- [x] 2.10 Server limit check (max 50, configurable) on deploy endpoint

## Phase 3: Optimization ✅ (Barnacle APPROVED)
- [x] 3.1 Replace sleep 5 with 1s polling loop (saves ~4s)
- [x] 3.3 Return 202 Accepted + poll_url for async deploy
- [x] 3.4 Gateway watchdog cron (auto-restart every 5 min)
- [x] 3.5 Deploy correlation IDs for traceability

## Deferred (future)
- [ ] Pre-bake `gateway install` in snapshot (saves 10-20s)
- [ ] Check CX22/CAX11 ARM pricing compatibility
- [ ] LS HMAC constant-time comparison
- [ ] Crash counter + backoff for watchdog
- [ ] Inject deployId into VM-side logs
