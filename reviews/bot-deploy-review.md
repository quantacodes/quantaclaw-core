# Barnacle Review: Simple Bot Deployment Flow

**Reviewer:** Barnacle 🪸🔍  
**Date:** 2026-02-14  
**Status:** ✅ **VERDICT: APPROVE** (with security hardening required)

---

## Executive Summary

The deployment plan is sound and achievable with ~90 seconds cold-boot time. The OpenClaw configuration is straightforward — minimal JSON5 config with env vars for secrets. Key risks are manageable with proper configuration.

---

## A. Configuration Plan Review

### 1. Minimal Config for Telegram Bot

Based on OpenClaw docs, here's the **minimal viable config**:

```json5
// ~/.openclaw/openclaw.json
{
  agents: {
    defaults: {
      workspace: "~/.openclaw/workspace",
      model: {
        primary: "anthropic/claude-sonnet-4-20250514",  // Cost-effective for bots
      },
    },
    list: [
      {
        id: "main",
        identity: {
          name: "SEO Bot",
          theme: "helpful SEO assistant",
          emoji: "🔍",
        },
      },
    ],
  },
  channels: {
    telegram: {
      enabled: true,
      // botToken set via TELEGRAM_BOT_TOKEN env var (recommended)
      dmPolicy: "pairing",  // Safe default: require approval
      groups: {
        "*": { requireMention: true },  // Only respond when mentioned in groups
      },
    },
  },
}
```

**Note:** Telegram botToken and Anthropic API key should be passed via environment variables, NOT in the config file. This is the secure approach.

### 2. Configuration Commands

OpenClaw supports multiple configuration methods:

| Method | Use Case | Command |
|--------|----------|---------|
| **Manual JSON5** | Initial setup, full control | Edit `~/.openclaw/openclaw.json` |
| **`openclaw config set`** | Single key updates | `openclaw config set agents.defaults.model.primary anthropic/claude-sonnet-4-20250514` |
| **`openclaw doctor`** | Validation + auto-fix | `openclaw doctor` (validate) / `openclaw doctor --fix` (repair) |
| **`config.patch` RPC** | Programmatic partial updates | `openclaw gateway call config.patch --params '{...}'` |

**For fresh installs:** Write the full JSON5 config file directly. It's cleaner.

### 3. Correct Telegram Channel Config Structure

```json5
{
  channels: {
    telegram: {
      // Required
      enabled: true,
      
      // Auth (use env var TELEGRAM_BOT_TOKEN instead for security)
      // botToken: "123:abc",  // DON'T put token in config!
      
      // DM access control
      dmPolicy: "pairing",     // pairing | allowlist | open | disabled
      allowFrom: [],           // Optional: ["tg:123456789"] for pre-approved users
      
      // Group access control
      groupPolicy: "allowlist",
      groupAllowFrom: [],
      groups: {
        "*": { requireMention: true },  // Global default
        // "-1001234567890": { requireMention: false },  // Specific group
      },
      
      // Optional tuning
      historyLimit: 50,        // Context messages
      textChunkLimit: 4000,    // Max chars per message
      mediaMaxMb: 5,           // Inbound media cap
      
      // Actions (default: enabled)
      actions: {
        reactions: true,
        sendMessage: true,
        deleteMessage: true,
        sticker: false,        // Disable for SEO bots
      },
    },
  },
}
```

### 4. Do We Need `openclaw doctor`?

**Yes, run it after config.** `openclaw doctor`:
- Validates config schema (OpenClaw refuses to start on invalid config)
- Detects missing dependencies
- Offers auto-migrations for old configs
- Confirms channel connectivity

**Command sequence:**
```bash
# After writing config
openclaw doctor              # Validate only
openclaw doctor --fix        # Auto-repair if needed
openclaw gateway start       # Start if validation passes
```

### 5. Fresh Install Gotchas

| Gotcha | Impact | Mitigation |
|--------|--------|------------|
| **Config validation is strict** | Gateway refuses to start on any invalid key | Run `openclaw doctor` first |
| **Workspace auto-create** | First run creates `~/.openclaw/workspace` | Ensure disk space available |
| **Bootstrap files** | Creates AGENTS.md, TOOLS.md, etc. | Set `skipBootstrap: true` if using git-managed workspace |
| **Telegram privacy mode** | Bot won't see non-mention group messages | Set `/setprivacy` to OFF in @BotFather |
| **IPv6 issues** | Some hosts resolve Telegram API to IPv6 first | Force IPv4 or enable IPv6 egress |

---

## B. Security Review

### 1. Anthropic API Key Handling

**Recommendation: Environment variable (NOT config file)**

```bash
# Best practice
export ANTHROPIC_API_KEY="sk-ant-..."

# OpenClaw reads from:
# 1. Process environment
# 2. ~/.openclaw/.env (global fallback)
# 3. models.providers.*.apiKey in config (NOT recommended)
```

**Why env var?**
- Config file is logged/readable by agent
- Env vars are process-scoped
- Easier rotation without config edits
- Standard 12-factor app practice

### 2. Telegram Token Handling

**Recommendation: Environment variable (NOT config file)**

```bash
export TELEGRAM_BOT_TOKEN="123:abc..."

# OpenClaw resolves in order:
# 1. channels.telegram.botToken (config) — AVOID
# 2. TELEGRAM_BOT_TOKEN (env) — PREFERRED
```

**Never commit tokens to config.** If token leaks, regenerate via @BotFather.

### 3. Tool Access Restrictions

**For SEO bots, restrict tools aggressively:**

```json5
{
  tools: {
    profile: "minimal",  // Only session_status
    allow: [
      "web_search",
      "web_fetch",
      "read",            // If bot needs to read files
      "sessions_list",
      "session_status",
    ],
    deny: [
      "exec",            // No shell access
      "process",         // No process control
      "browser",         // No browser automation
      "canvas",          // No canvas
      "nodes",           // No node control
      "write",           // No file writes
      "edit",            // No file edits
      "cron",            // No scheduling
      "gateway",         // No gateway control
    ],
  },
  // Disable elevated execution entirely
  tools: {
    elevated: {
      enabled: false,
    },
  },
}
```

**Tool Groups Reference:**
- `group:runtime`: exec, bash, process
- `group:fs`: read, write, edit, apply_patch
- `group:web`: web_search, web_fetch
- `group:ui`: browser, canvas

### 4. Rate Limiting / Token Budgets

OpenClaw doesn't have built-in per-user token budgets, but you can:

1. **Use Sonnet instead of Opus** — 10x cheaper
2. **Set `contextTokens` limit:**
   ```json5
   {
     agents: {
       defaults: {
         contextTokens: 50000,  // Cap context size
       },
     },
   }
   ```
3. **Enable context pruning:**
   ```json5
   {
     agents: {
       defaults: {
         contextPruning: { mode: "adaptive" },
       },
     },
   }
   ```
4. **Use DM pairing** — only approved users can use the bot

### 5. SSH Key Management

**Recommendations:**
1. **Use Ed25519 keys** (faster, more secure than RSA)
2. **Deploy-specific key per server** — not your personal key
3. **Key rotation via snapshot** — bake key into snapshot, not injected
4. **No password auth** — disable in `/etc/ssh/sshd_config`

```bash
# Generate deploy key (on your machine)
ssh-keygen -t ed25519 -C "seo-bot-deploy" -f ~/.ssh/seo-bot-deploy

# Add to Hetzner project during server creation
# Or bake into snapshot's authorized_keys
```

---

## C. Deployment Script

```bash
#!/usr/bin/env bash
# deploy-seo-bot.sh — Deploy SEO bot from Hetzner snapshot
# Usage: ./deploy-seo-bot.sh <server_name> <anthropic_key> <telegram_token> <bot_name>

set -euo pipefail

# === Parameters ===
SERVER_NAME="${1:?Usage: $0 <server_name> <anthropic_key> <telegram_token> <bot_name>}"
ANTHROPIC_KEY="${2:?Missing Anthropic API key}"
TELEGRAM_TOKEN="${3:?Missing Telegram bot token}"
BOT_NAME="${4:?Missing bot name}"

# === Config ===
SNAPSHOT_ID="358098874"
SERVER_TYPE="cx22"  # 2 vCPU, 4GB RAM — sufficient for OpenClaw
LOCATION="fsn1"     # Falkenstein (or nbg1, hel1)
SSH_KEY_NAME="seo-bot-deploy"  # Must exist in Hetzner project
TIMEOUT_SSH=120

# === Timing ===
declare -A TIMINGS
start_time=$(date +%s.%N)

log_timing() {
  local step="$1"
  local now=$(date +%s.%N)
  local elapsed=$(echo "$now - $start_time" | bc)
  TIMINGS["$step"]="$elapsed"
  echo "⏱️  [$step] ${elapsed}s total"
  start_time=$now
}

# === Step 1: Create Server ===
echo "🚀 Creating server '$SERVER_NAME' from snapshot $SNAPSHOT_ID..."
step_start=$(date +%s.%N)

SERVER_RESPONSE=$(hcloud server create \
  --name "$SERVER_NAME" \
  --type "$SERVER_TYPE" \
  --image "$SNAPSHOT_ID" \
  --location "$LOCATION" \
  --ssh-key "$SSH_KEY_NAME" \
  --output json)

SERVER_ID=$(echo "$SERVER_RESPONSE" | jq -r '.server.id')
SERVER_IP=$(echo "$SERVER_RESPONSE" | jq -r '.server.public_net.ipv4.ip')

if [[ -z "$SERVER_IP" || "$SERVER_IP" == "null" ]]; then
  echo "❌ Failed to get server IP"
  exit 1
fi

log_timing "create_server"
echo "✅ Server created: $SERVER_NAME ($SERVER_IP)"

# === Step 2: Wait for SSH ===
echo "⏳ Waiting for SSH (max ${TIMEOUT_SSH}s)..."
step_start=$(date +%s.%N)

ssh_ready=0
for i in $(seq 1 $TIMEOUT_SSH); do
  if ssh -o ConnectTimeout=2 -o StrictHostKeyChecking=no -o BatchMode=yes \
      "root@$SERVER_IP" "echo ready" &>/dev/null; then
    ssh_ready=1
    break
  fi
  sleep 1
done

if [[ $ssh_ready -eq 0 ]]; then
  echo "❌ SSH not ready after ${TIMEOUT_SSH}s"
  exit 1
fi

log_timing "ssh_ready"
echo "✅ SSH ready"

# === Step 3: Inject Config ===
echo "📝 Injecting OpenClaw config..."
step_start=$(date +%s.%N)

CONFIG=$(cat <<EOF
{
  "agents": {
    "defaults": {
      "workspace": "~/.openclaw/workspace",
      "model": {
        "primary": "anthropic/claude-sonnet-4-20250514"
      }
    },
    "list": [
      {
        "id": "main",
        "identity": {
          "name": "$BOT_NAME",
          "theme": "helpful SEO assistant that provides actionable insights",
          "emoji": "🔍"
        }
      }
    ]
  },
  "channels": {
    "telegram": {
      "enabled": true,
      "dmPolicy": "open",
      "allowFrom": ["*"],
      "groups": {
        "*": { "requireMention": true }
      },
      "historyLimit": 50,
      "textChunkLimit": 4000
    }
  },
  "tools": {
    "elevated": { "enabled": false },
    "deny": ["exec", "process", "browser", "canvas", "nodes", "write", "edit", "cron", "gateway"]
  }
}
EOF
)

ssh "root@$SERVER_IP" "mkdir -p ~/.openclaw && cat > ~/.openclaw/openclaw.json" <<< "$CONFIG"

log_timing "inject_config"
echo "✅ Config injected"

# === Step 4: Inject Environment Variables ===
echo "🔐 Injecting secrets..."
step_start=$(date +%s.%N)

ssh "root@$SERVER_IP" "cat >> ~/.openclaw/.env" <<EOF
ANTHROPIC_API_KEY=$ANTHROPIC_KEY
TELEGRAM_BOT_TOKEN=$TELEGRAM_TOKEN
EOF

# Secure permissions
ssh "root@$SERVER_IP" "chmod 600 ~/.openclaw/.env"

log_timing "inject_secrets"
echo "✅ Secrets injected"

# === Step 5: Run Doctor ===
echo "🩺 Running openclaw doctor..."
step_start=$(date +%s.%N)

DOCTOR_OUTPUT=$(ssh "root@$SERVER_IP" "openclaw doctor 2>&1" || true)
echo "$DOCTOR_OUTPUT"

# Check for critical errors
if echo "$DOCTOR_OUTPUT" | grep -qi "error\|fail"; then
  echo "⚠️  Doctor reported issues, attempting --fix..."
  ssh "root@$SERVER_IP" "openclaw doctor --fix --yes 2>&1" || true
fi

log_timing "doctor"
echo "✅ Doctor complete"

# === Step 6: Start Gateway ===
echo "🚀 Starting OpenClaw gateway..."
step_start=$(date +%s.%N)

ssh "root@$SERVER_IP" "openclaw gateway start"

log_timing "start_gateway"
echo "✅ Gateway started"

# === Step 7: Verify Bot Running ===
echo "🔍 Verifying bot status..."
step_start=$(date +%s.%N)

sleep 3  # Give gateway time to connect to Telegram

STATUS_OUTPUT=$(ssh "root@$SERVER_IP" "openclaw status 2>&1")
echo "$STATUS_OUTPUT"

# Check Telegram connected
if echo "$STATUS_OUTPUT" | grep -qi "telegram.*connected\|telegram.*running\|channels.*telegram"; then
  log_timing "verify"
  echo "✅ Bot verified and running!"
else
  log_timing "verify"
  echo "⚠️  Bot started but Telegram status unclear. Check logs:"
  echo "   ssh root@$SERVER_IP 'openclaw logs --follow'"
fi

# === Summary ===
echo ""
echo "═══════════════════════════════════════════════════"
echo "📊 DEPLOYMENT SUMMARY"
echo "═══════════════════════════════════════════════════"
echo "Server:   $SERVER_NAME"
echo "IP:       $SERVER_IP"
echo "Bot:      $BOT_NAME"
echo ""
echo "⏱️  TIMING BREAKDOWN:"
for step in create_server ssh_ready inject_config inject_secrets doctor start_gateway verify; do
  printf "  %-15s %s\n" "$step:" "${TIMINGS[$step]:-N/A}s"
done
echo ""
echo "TOTAL: ~$(echo "${TIMINGS[verify]}" | cut -d. -f1)s"
echo ""
echo "═══════════════════════════════════════════════════"
echo "🎯 NEXT STEPS:"
echo "  1. DM your bot on Telegram"
echo "  2. If using dmPolicy: pairing, approve with:"
echo "     ssh root@$SERVER_IP 'openclaw pairing list telegram'"
echo "     ssh root@$SERVER_IP 'openclaw pairing approve telegram <CODE>'"
echo "  3. Monitor: ssh root@$SERVER_IP 'openclaw logs --follow'"
echo "═══════════════════════════════════════════════════"
```

**Make executable:**
```bash
chmod +x deploy-seo-bot.sh
```

**Usage:**
```bash
./deploy-seo-bot.sh "seo-bot-001" "sk-ant-..." "123456:ABC..." "SEO Helper"
```

---

## D. Timing Requirements

| Step | Expected Time | Acceptable | Too Slow | How to Measure |
|------|---------------|------------|----------|----------------|
| **Create server** | 15-25s | <30s | >45s | `hcloud server create` returns |
| **SSH ready** | 30-60s | <90s | >120s | SSH connection succeeds |
| **Inject config** | 1-2s | <5s | >10s | SSH command completes |
| **Inject secrets** | 1-2s | <5s | >10s | SSH command completes |
| **Doctor** | 5-10s | <20s | >30s | `openclaw doctor` exits |
| **Start gateway** | 3-5s | <10s | >20s | `openclaw gateway start` exits |
| **Verify (Telegram connect)** | 3-5s | <10s | >30s | Status shows Telegram connected |
| **TOTAL** | **60-90s** | **<120s** | **>180s** | Script end time |

**Measurement approach:**
```bash
# Wrap each step
step_start=$(date +%s.%N)
# ... do step ...
elapsed=$(echo "$(date +%s.%N) - $step_start" | bc)
echo "Step took: ${elapsed}s"
```

---

## E. What Could Go Wrong

### 1. Snapshot Staleness

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| OpenClaw version outdated | `openclaw --version` shows < 2026.2.x | Rebuild snapshot monthly or run `npm i -g @anthropics/openclaw` |
| Node.js outdated | `node -v` shows < v22 | Rebuild snapshot or use nvm |
| Missing dependencies | `openclaw doctor` errors | Run `openclaw doctor --fix` |

**Script addition:**
```bash
# Check versions
ssh "root@$SERVER_IP" "openclaw --version && node -v"
```

### 2. Telegram Token Invalid

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| Token revoked | Gateway log: `401 Unauthorized` | Generate new token from @BotFather |
| Token malformed | Config validation fails | Check token format: `123456789:ABC-DEF...` |
| Wrong bot | Bot responds to wrong token | Verify username matches in @BotFather |

**Script addition:**
```bash
# Validate token format before deploy
if [[ ! "$TELEGRAM_TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]]; then
  echo "❌ Invalid Telegram token format"
  exit 1
fi
```

### 3. Anthropic API Key Issues

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| Invalid key | Agent run fails with 401 | Check key starts with `sk-ant-` |
| Rate limited | Agent returns 429 | Upgrade plan or add fallbacks |
| Insufficient balance | Agent returns 402 | Add credits |

**Script addition:**
```bash
# Quick API key validation
curl -s -o /dev/null -w "%{http_code}" \
  -H "x-api-key: $ANTHROPIC_KEY" \
  -H "anthropic-version: 2023-06-01" \
  https://api.anthropic.com/v1/messages \
  -d '{"model":"claude-3-haiku-20240307","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}'
# Should return 200
```

### 4. SSH Not Ready

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| Server still booting | SSH timeout | Increase wait time (120s → 180s) |
| Firewall blocking SSH | SSH refused | Check Hetzner firewall rules |
| Wrong SSH key | Permission denied | Verify key name in Hetzner project |
| sshd not started | Connection refused | Check snapshot has sshd enabled |

**Script addition:**
```bash
# More robust SSH wait
for i in $(seq 1 180); do
  if nc -z "$SERVER_IP" 22 2>/dev/null; then
    sleep 2  # Extra buffer for sshd startup
    if ssh -o ConnectTimeout=5 -o BatchMode=yes "root@$SERVER_IP" "true"; then
      break
    fi
  fi
  sleep 1
done
```

### 5. Port Conflicts

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| Gateway port in use | `EADDRINUSE` error | Change `gateway.port` in config |
| Telegram webhook conflict | Multiple bots same webhook | Use long-polling (default) |

**Script addition:**
```bash
# Check port availability before start
ssh "root@$SERVER_IP" "lsof -i :18789 || echo 'Port 18789 available'"
```

### 6. DNS Issues

| Issue | Detection | Mitigation |
|-------|-----------|------------|
| api.telegram.org unreachable | Network errors in logs | Check IPv6/IPv4 routing |
| DNS resolver failing | getaddrinfo ENOTFOUND | Use explicit DNS (1.1.1.1, 8.8.8.8) |

**Script addition:**
```bash
# DNS check
ssh "root@$SERVER_IP" "dig +short api.telegram.org A"
```

---

## F. Security Recommendations Summary

### Must Have (Before Production)

1. ✅ **Use env vars for secrets** — never config file
2. ✅ **Restrict tools** — deny exec, browser, write, edit
3. ✅ **Disable elevated mode** — `tools.elevated.enabled: false`
4. ✅ **Use pairing or allowlist** — not `dmPolicy: "open"` in production
5. ✅ **Secure .env file** — `chmod 600 ~/.openclaw/.env`

### Should Have

1. 🔒 **Deploy-specific SSH key** — not your personal key
2. 🔒 **Rate limiting** — use Sonnet (not Opus) for cost control
3. 🔒 **Context pruning** — enable adaptive pruning
4. 🔒 **Disable group policy: open** — use allowlist
5. 🔒 **Regular snapshot updates** — monthly rebuild

### Nice to Have

1. 📊 **Monitoring** — `openclaw logs` piped to monitoring
2. 📊 **Auto-restart** — systemd service for gateway
3. 📊 **Backup config** — version control openclaw.json
4. 📊 **Token rotation schedule** — every 90 days

---

## G. Complete Minimal Config (Production Ready)

```json5
// ~/.openclaw/openclaw.json
// Secrets in ~/.openclaw/.env: ANTHROPIC_API_KEY, TELEGRAM_BOT_TOKEN
{
  agents: {
    defaults: {
      workspace: "~/.openclaw/workspace",
      model: {
        primary: "anthropic/claude-sonnet-4-20250514",
        fallbacks: ["anthropic/claude-3-haiku-20240307"],  // Cheap fallback
      },
      contextTokens: 50000,
      contextPruning: { mode: "adaptive" },
    },
    list: [
      {
        id: "main",
        identity: {
          name: "SEO Bot",
          theme: "helpful SEO assistant providing actionable optimization insights",
          emoji: "🔍",
        },
      },
    ],
  },
  channels: {
    telegram: {
      enabled: true,
      dmPolicy: "pairing",  // Require approval
      allowFrom: [],        // Add approved user IDs after pairing
      groupPolicy: "disabled",  // No groups initially
      historyLimit: 30,
      textChunkLimit: 4000,
      actions: {
        reactions: true,
        sendMessage: true,
        sticker: false,
      },
    },
  },
  tools: {
    profile: "minimal",
    allow: [
      "web_search",
      "web_fetch",
      "session_status",
    ],
    deny: [
      "exec",
      "process",
      "browser",
      "canvas",
      "nodes",
      "write",
      "edit",
      "cron",
      "gateway",
      "apply_patch",
    ],
    elevated: { enabled: false },
  },
}
```

---

## Verdict

### ✅ APPROVE

The deployment plan is solid. Implementation is straightforward with:
- ~90 second cold-boot time (achievable)
- Simple config structure
- Clear security model
- Manageable risks

### Required Before Deploy

1. [ ] Review and test the deployment script locally with a test Telegram bot
2. [ ] Verify snapshot ID 358098874 still exists and has OpenClaw 2026.2.12
3. [ ] Create deploy-specific SSH key in Hetzner project
4. [ ] Test Telegram token validity
5. [ ] Decide on `dmPolicy`: pairing (safer) vs open (easier)

### Post-Deploy Verification

```bash
# On the server
openclaw status
openclaw logs --follow

# From Telegram
# 1. DM the bot
# 2. If pairing: get code, run `openclaw pairing approve telegram <CODE>`
# 3. Test with "Hello"
```

---

*Review by Barnacle 🪸 — Fresh eyes catch bugs.*
