# QuantaClaw Infrastructure Test Report

**Date:** 2026-02-14 (Sat 06:03-06:39 IST)  
**Test Server:** `seo-agent-test-1` (Hetzner CPX11)  
**Objective:** Validate end-to-end bot deployment infrastructure for SEO Agent SaaS

---

## Executive Summary

✅ **Infrastructure works end-to-end.** We can provision a fully functional OpenClaw instance in **~3 minutes** from API call to running gateway.

**Key Findings:**
1. `cx22` server type is deprecated — must use `cpx11` instead
2. OpenClaw config format has changed — need to update provisioning scripts
3. Total deployment time: **~172 seconds** (under 3 minutes)
4. Cost: **$4.99/month** (CPX11 in Ashburn)

---

## Timing Breakdown

| Step | Duration | Timestamp |
|------|----------|-----------|
| **API Call to Create Server** | 1s | 1771029223 → 1771029224 |
| **Server Boot + SSH Ready** | 41s | 1771029223 → 1771029264 |
| **Node.js v22 Install** | 38s | 1771029264 → 1771029302 |
| **OpenClaw Install (npm)** | 68s | 1771029307 → 1771029375 |
| **Configuration** | 4s | 1771029384 → 1771029388 |
| **Gateway Start & Running** | ~20s | 1771029388 → ~1771029408 |
| **Total Time** | **~172s (~3 min)** | |

### Pool Strategy Impact

With pre-provisioned pool servers (already booted + Node.js installed):
- Skip: Server boot (41s) + Node.js install (38s) = **79s saved**
- **Effective deploy time with pool: ~93s (~1.5 min)**

---

## Server Details

```json
{
  "id": 120963291,
  "name": "seo-agent-test-1",
  "type": "cpx11",
  "specs": {
    "cores": 2,
    "memory": "2 GB",
    "disk": "40 GB SSD"
  },
  "location": "ash (Ashburn, VA)",
  "ip": "5.161.112.61",
  "image": "ubuntu-24.04",
  "pricing": {
    "hourly": "$0.008",
    "monthly": "$4.99",
    "included_traffic": "1 TB"
  }
}
```

---

## Issues Discovered

### 1. ❌ Server Type Deprecated
**Problem:** `cx22` (requested) returns error:
```json
{"error":{"code":"invalid_input","message":"server type 104 is deprecated"}}
```

**Fix Required:** Update provisioning code from `cx22` → `cpx11`

**Affected Files:**
- `src/lib/provisioning.ts` — `getServerTypeForPlan()` function
- `src/lib/pool-manager.ts` — default `serverType = "cx22"`

### 2. ❌ OpenClaw Config Format Changed
**Problem:** Old config format with `llm.default` key is invalid:
```json
{"error": "Unrecognized key: \"llm\""}
```

**New Required Setup:**
```bash
# Set gateway mode (required)
openclaw config set gateway.mode local

# Set auth token (required)
openclaw config set gateway.auth.token <TOKEN>

# Install service (required)
openclaw gateway install

# Start
systemctl --user start openclaw-gateway
```

**Fix Required:** Update setup script in `getSetupScript()`:
- Remove old JSON config generation
- Use `openclaw config set` commands instead
- Use `openclaw gateway install` instead of manual systemd file
- Enable user lingering: `loginctl enable-linger root`

### 3. ⚠️ ARM Servers Not Available in US
**Problem:** `cax11` (ARM, $3.99/mo) not available in `ash` location:
```json
{"error":{"code":"invalid_input","message":"unsupported location for server type"}}
```

**Impact:** Must use x86 (`cpx11`) in US regions. ARM only in EU (fsn1, nbg1, hel1).

---

## Cost Analysis

| Server Type | Location | Monthly Cost | Specs |
|-------------|----------|--------------|-------|
| **cpx11** (x86) | ash (US) | $4.99 | 2 vCPU, 2GB RAM, 40GB |
| cpx11 (x86) | EU | $4.49 | Same |
| cax11 (ARM) | EU only | $3.99 | 2 vCPU, 4GB RAM, 40GB |
| cpx21 (x86) | ash | $9.99 | 3 vCPU, 4GB RAM, 80GB |

**Recommendation:** 
- US customers → `cpx11` at $4.99/mo
- EU customers → `cax11` at $3.99/mo (ARM, better value)
- Pro tier → `cpx21` at $9.99/mo (more RAM for larger contexts)

---

## Updated Setup Script

Replace current `getSetupScript()` with:

```bash
#!/bin/bash
set -euo pipefail

echo "=== QuantaClaw OpenClaw Setup ==="
echo "Starting at $(date)"

# System updates (quiet)
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -qq

# Install Node.js 22 LTS
if ! command -v node &> /dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# Install OpenClaw
if ! command -v openclaw &> /dev/null; then
  npm install -g openclaw
fi

# Create working directory
mkdir -p /opt/openclaw
cd /opt/openclaw

# Configure gateway mode
openclaw config set gateway.mode local

# Set auth token
TOKEN=$(openssl rand -hex 16)
openclaw config set gateway.auth.token "$TOKEN"
echo "Gateway token: $TOKEN"

# Configure model (using openclaw configure or API)
# Note: API key should be set via environment variable or secure config

# Install systemd service
openclaw gateway install

# Enable user lingering for root
loginctl enable-linger root

# Start service
systemctl --user start openclaw-gateway
sleep 3

# Verify
if systemctl --user is-active --quiet openclaw-gateway; then
  echo "=== Setup complete at $(date) ==="
  echo "OpenClaw gateway is running"
  openclaw gateway status
else
  echo "=== WARNING: openclaw service did not start ==="
  journalctl --user -u openclaw-gateway --no-pager -n 20
  exit 1
fi
```

---

## Recommendations

### Immediate Actions (Before Next Deploy)

1. **Update server type mapping** in `provisioning.ts`:
   ```typescript
   const SERVER_TYPES = {
     free: 'cpx11',    // Was: cx22
     pro: 'cpx21',     // Was: cx22
     business: 'cpx31' // New tier
   };
   ```

2. **Update setup script** to use new OpenClaw config commands

3. **Add region-aware server selection:**
   - US regions → `cpx11` 
   - EU regions → `cax11` (cheaper ARM)

### Pool Strategy

Pre-provisioned servers should have:
- Ubuntu 24.04 booted
- Node.js 22 installed
- OpenClaw installed (but not configured)
- Ready for instant user-specific config injection

**Pool savings:** ~79 seconds per deploy

### Monitoring

Add health checks:
```bash
# Check gateway is responding
curl -s http://127.0.0.1:18789/health || exit 1

# Check systemd service
systemctl --user is-active openclaw-gateway
```

---

## Test Verification

| Check | Status |
|-------|--------|
| Server created via API | ✅ |
| SSH accessible | ✅ (41s boot time) |
| Node.js installed | ✅ v22.22.0 |
| OpenClaw installed | ✅ v2026.2.12 |
| Gateway configured | ✅ |
| Gateway running | ✅ PID 2917 |
| RPC probe | ✅ ok |
| Server DELETED | ✅ |

---

## Conclusion

The infrastructure is fundamentally sound but needs updates for:
1. Deprecated server types
2. Changed OpenClaw config format

With these fixes, we can deploy SEO Agent instances in **~3 minutes** (or **~90 seconds** with pre-provisioned pool).

**Action Items:**
- [ ] Update `provisioning.ts` server type mapping
- [ ] Update `getSetupScript()` with new config commands
- [ ] Add ARM support for EU regions
- [ ] Test pool manager with updated config
- [ ] Add health check endpoints

---

*Report generated: 2026-02-14T00:40:00Z*  
*Test duration: ~6 minutes*  
*Server billed time: ~6 minutes (~$0.0008)*
