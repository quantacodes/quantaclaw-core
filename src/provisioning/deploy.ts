/**
 * Deploy an SEO Agent bot to Hetzner Cloud.
 *
 * Golden image philosophy: snapshot has EVERYTHING pre-baked.
 * User-data ONLY injects:
 *   1. Anthropic API key (auth-profiles.json)
 *   2. Telegram bot token (.env)
 *   3. Bot name / site URL into SOUL.md + AGENTS.md templates
 *
 * Then starts the gateway and cleans up secrets from metadata cache.
 */

import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  createServer,
  findServerByName,
  getServer,
  deleteServer,
  type HetznerServer,
} from "./hetzner.js";
import { safeLog, isValidKeyFormat } from "./security.js";
import { getDb } from "../db/db.js";
import {
  insertDeployment,
  updateDeploymentState,
  getDeploymentByServerId,
} from "../db/queries.js";

// ─── Template Loading ────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = join(__dirname, "..", "..", "templates");

function loadTemplate(name: string): string {
  try {
    return readFileSync(join(TEMPLATES_DIR, name), "utf-8");
  } catch {
    return "";
  }
}

// ─── Input Validation ────────────────────────────────────────────

/** Telegram bot tokens: numeric_id:alphanumeric_secret */
const TELEGRAM_TOKEN_RE = /^\d{8,15}:[A-Za-z0-9_-]{30,50}$/;

/** Bot names: letters, numbers, spaces, dots, hyphens, underscores only */
const BOT_NAME_RE = /^[a-zA-Z0-9 ._-]{1,64}$/;

/** Site URLs: basic URL characters only */
const SITE_URL_RE = /^[a-zA-Z0-9:/._%?&=-]{1,256}$/;

function validateDeployInput(input: DeployInput): void {
  if (!TELEGRAM_TOKEN_RE.test(input.telegramToken)) {
    throw new Error("Invalid Telegram token format. Expected: <numeric_id>:<alphanumeric_secret>");
  }

  if (!isValidKeyFormat("anthropic", input.anthropicKey)) {
    throw new Error("Invalid Anthropic key format. Expected: sk-ant-...");
  }

  if (input.botName && !BOT_NAME_RE.test(input.botName)) {
    throw new Error("Invalid bot name. Use letters, numbers, spaces, dots, hyphens only (max 64 chars).");
  }

  if (input.siteUrl && !SITE_URL_RE.test(input.siteUrl)) {
    throw new Error("Invalid site URL. Contains disallowed characters.");
  }
}

// ─── Types ───────────────────────────────────────────────────────

export interface DeployInput {
  /** Server name on Hetzner (must be unique) */
  name: string;
  /** Telegram bot token */
  telegramToken: string;
  /** Anthropic API key */
  anthropicKey: string;
  /** Display name for the bot (shown in SOUL.md) */
  botName?: string;
  /** Site URL the agent monitors */
  siteUrl?: string;
  /** Platform that initiated the deployment */
  platform?: string;
  /** seomcp.dev API key — agent uses this to call seo-mcp tools via api.seomcp.dev/mcp */
  seomcpApiKey?: string;
}

export interface DeployResult {
  deployId: string;
  serverId: number;
  serverIp: string;
  serverName: string;
  status: string;
  botName: string;
  siteUrl: string;
  createdAt: string;
}

// ─── User-Data Generation ────────────────────────────────────────

function generateUserData(input: DeployInput): string {
  // Validation already happened in deployBot(), but belt-and-suspenders
  const botName = input.botName ?? "SEO Agent";
  const siteUrl = input.siteUrl ?? "";

  // Build auth-profiles.json content
  const authProfiles = JSON.stringify(
    {
      version: 1,
      profiles: {
        "anthropic:tk": {
          type: "token",
          provider: "anthropic",
          token: input.anthropicKey,
        },
      },
      lastGood: { anthropic: "anthropic:tk" },
    },
    null,
    2,
  );

  // Encode ALL values as base64 to completely avoid shell injection.
  // Decoded inside the script — no interpolation into shell context.
  const authProfilesB64 = Buffer.from(authProfiles).toString("base64");
  const tgTokenB64 = Buffer.from(input.telegramToken).toString("base64");
  const botNameB64 = Buffer.from(botName).toString("base64");
  const siteUrlB64 = Buffer.from(siteUrl).toString("base64");
  const seomcpKeyB64 = input.seomcpApiKey
    ? Buffer.from(input.seomcpApiKey).toString("base64")
    : "";

  // Load and encode templates for injection (in case snapshot doesn't have them)
  const toolsMd = loadTemplate("TOOLS.md");
  const heartbeatMd = loadTemplate("HEARTBEAT.md");
  const skillMd = loadTemplate("skills/seo-tools/SKILL.md");
  const ocConfig = loadTemplate("openclaw.json");
  const toolsMdB64 = toolsMd ? Buffer.from(toolsMd).toString("base64") : "";
  const heartbeatMdB64 = heartbeatMd ? Buffer.from(heartbeatMd).toString("base64") : "";
  const skillMdB64 = skillMd ? Buffer.from(skillMd).toString("base64") : "";
  const ocConfigB64 = ocConfig ? Buffer.from(ocConfig).toString("base64") : "";

  return `#!/bin/bash
set -euo pipefail
exec > /var/log/openclaw-deploy.log 2>&1
echo "=== OpenClaw credential injection started at $(date -u) ==="

# Step 1: Write auth profiles (Anthropic API key) — decoded from base64
echo '${authProfilesB64}' | base64 -d > /root/.openclaw/agents/main/agent/auth-profiles.json
chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json
echo "[$(date -u)] auth-profiles.json written"

# Step 2: Write .env (Telegram bot token) — decoded from base64, no shell interpolation
TG_TOKEN=$(echo '${tgTokenB64}' | base64 -d)
printf 'TELEGRAM_BOT_TOKEN=%s\\n' "$TG_TOKEN" > /root/.openclaw/.env
chmod 600 /root/.openclaw/.env
unset TG_TOKEN
echo "[$(date -u)] .env written"

# Step 2.5: Customize SOUL.md and AGENTS.md with bot name and site URL
# Values decoded from base64 — safe against injection
BOT_NAME=$(echo '${botNameB64}' | base64 -d)
SITE_URL=$(echo '${siteUrlB64}' | base64 -d)

# Use python3 for template replacement (no sed injection risk)
python3 -c "
import sys, pathlib
for fpath in ['/root/workspace/SOUL.md', '/root/workspace/AGENTS.md', '/root/workspace/TOOLS.md', '/root/workspace/HEARTBEAT.md']:
    p = pathlib.Path(fpath)
    if p.exists():
        txt = p.read_text()
        txt = txt.replace('{{BOT_NAME}}', sys.argv[1])
        txt = txt.replace('{{SITE_URL}}', sys.argv[2])
        txt = txt.replace('{{PLAN}}', 'starter')
        p.write_text(txt)
" "$BOT_NAME" "$SITE_URL"
unset BOT_NAME SITE_URL
echo "[$(date -u)] SOUL.md + AGENTS.md customized"

# Step 2.55: Create data directories for audit storage
mkdir -p /root/workspace/data/reports
echo "[$(date -u)] Data directories created"

# Step 2.6: Inject additional templates (TOOLS.md, HEARTBEAT.md, skill, config)
TOOLS_B64='${toolsMdB64}'
HEARTBEAT_B64='${heartbeatMdB64}'
SKILL_B64='${skillMdB64}'
OCCONFIG_B64='${ocConfigB64}'

if [ -n "$TOOLS_B64" ]; then
  echo "$TOOLS_B64" | base64 -d > /root/workspace/TOOLS.md
  python3 -c "
import sys, pathlib
p = pathlib.Path('/root/workspace/TOOLS.md')
txt = p.read_text()
txt = txt.replace('{{BOT_NAME}}', sys.argv[1]).replace('{{SITE_URL}}', sys.argv[2]).replace('{{PLAN}}', 'starter')
p.write_text(txt)
" "$(echo '${botNameB64}' | base64 -d)" "$(echo '${siteUrlB64}' | base64 -d)"
  echo "[$(date -u)] TOOLS.md written"
fi

if [ -n "$HEARTBEAT_B64" ]; then
  echo "$HEARTBEAT_B64" | base64 -d > /root/workspace/HEARTBEAT.md
  python3 -c "
import sys, pathlib
p = pathlib.Path('/root/workspace/HEARTBEAT.md')
txt = p.read_text()
txt = txt.replace('{{BOT_NAME}}', sys.argv[1]).replace('{{SITE_URL}}', sys.argv[2]).replace('{{PLAN}}', 'starter')
p.write_text(txt)
" "$(echo '${botNameB64}' | base64 -d)" "$(echo '${siteUrlB64}' | base64 -d)"
  echo "[$(date -u)] HEARTBEAT.md written"
fi

if [ -n "$SKILL_B64" ]; then
  mkdir -p /root/workspace/skills/seo-tools
  echo "$SKILL_B64" | base64 -d > /root/workspace/skills/seo-tools/SKILL.md
  echo "[$(date -u)] SEO tools skill written"
fi

if [ -n "$OCCONFIG_B64" ]; then
  echo "$OCCONFIG_B64" | base64 -d > /root/.openclaw/openclaw.json
  chmod 600 /root/.openclaw/openclaw.json
  echo "[$(date -u)] OpenClaw config written"
fi

unset TOOLS_B64 HEARTBEAT_B64 SKILL_B64 OCCONFIG_B64

# Step 2.8: Write seomcp.dev API key for SEO tool access
SEOMCP_KEY_B64='${seomcpKeyB64}'
if [ -n "$SEOMCP_KEY_B64" ]; then
  SEOMCP_KEY=$(echo "$SEOMCP_KEY_B64" | base64 -d)
  mkdir -p /root/workspace/.config
  printf '{"seomcp_api_key":"%s","seomcp_api_url":"https://api.seomcp.dev/mcp"}' "$SEOMCP_KEY" > /root/workspace/.config/seomcp.json
  chmod 600 /root/workspace/.config/seomcp.json
  unset SEOMCP_KEY
  echo "[$(date -u)] seomcp.json written"
else
  echo "[$(date -u)] No seomcp API key provided, skipping"
fi
unset SEOMCP_KEY_B64

# Step 3: Ensure user linger is enabled
loginctl enable-linger root 2>/dev/null || true

# Step 4: Start gateway
echo "[$(date -u)] Starting gateway..."
export HOME=/root
export USER=root
export XDG_RUNTIME_DIR=/run/user/0
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/0/bus
openclaw gateway install 2>&1 || {
  echo "[$(date -u)] gateway install failed, trying start..."
  openclaw gateway start 2>&1 || true
}
echo "[$(date -u)] Gateway command complete"

# Step 5: Verify gateway is running (poll with 1s intervals, max 15s)
GATEWAY_OK=false
for i in $(seq 1 15); do
  if systemctl --user is-active openclaw-gateway >/dev/null 2>&1; then
    GATEWAY_OK=true
    break
  fi
  if pgrep -f "openclaw.*gateway" >/dev/null 2>&1; then
    GATEWAY_OK=true
    break
  fi
  sleep 1
done

if [ "$GATEWAY_OK" = true ]; then
  echo "[$(date -u)] Gateway is RUNNING"
  echo "DEPLOY_SUCCESS" > /var/log/openclaw-deploy.status
else
  echo "[$(date -u)] GATEWAY NOT RUNNING after 15s"
  journalctl --user -u openclaw-gateway --no-pager -n 30 2>&1 || true
  echo "DEPLOY_FAILED" > /var/log/openclaw-deploy.status
fi

# Step 5.5: Install gateway watchdog (auto-restart if crashed)
cat > /etc/cron.d/openclaw-watchdog << 'WATCHDOG_EOF'
# Check every 5 minutes, restart gateway if not running
*/5 * * * * root export HOME=/root XDG_RUNTIME_DIR=/run/user/0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/0/bus; /usr/bin/systemctl --user -M root@ is-active openclaw-gateway >/dev/null 2>&1 || /usr/bin/systemctl --user -M root@ restart openclaw-gateway
WATCHDOG_EOF
chmod 644 /etc/cron.d/openclaw-watchdog
echo "[$(date -u)] gateway watchdog cron installed"

# Step 6: Clean up user-data from metadata cache (contains secrets)
rm -f /var/lib/cloud/instance/user-data.txt 2>/dev/null || true
rm -f /var/lib/cloud/instance/scripts/part-001 2>/dev/null || true
rm -f /var/lib/cloud/instances/*/user-data.txt 2>/dev/null || true
rm -f /run/cloud-init/.instance-id 2>/dev/null || true

# Block metadata API to prevent secret re-read (persistent across reboots)
iptables -I OUTPUT -d 169.254.169.254 -j DROP 2>/dev/null || true
netfilter-persistent save 2>/dev/null || true
echo "[$(date -u)] metadata API blocked (persistent)"

# Prevent cloud-init from re-running on reboot
touch /etc/cloud/cloud-init.disabled
echo "[$(date -u)] cloud-init disabled for future boots"

# Step 7: Scrub deploy log of any potential secret fragments
sed -i '/TELEGRAM_BOT_TOKEN\\|sk-ant-\\|base64 -d/d' /var/log/openclaw-deploy.log 2>/dev/null || true
echo "[$(date -u)] deploy log scrubbed"

echo "=== OpenClaw deploy finished at $(date -u) ==="
`;
}

// ─── Deploy ──────────────────────────────────────────────────────

export async function deployBot(input: DeployInput): Promise<DeployResult> {
  const botName = input.botName ?? "SEO Agent";
  const siteUrl = input.siteUrl ?? "";

  // Validate all inputs before touching Hetzner
  validateDeployInput(input);

  const deployId = crypto.randomUUID().slice(0, 8);
  safeLog.info(`[deploy:${deployId}] Deploying bot '${input.name}' (${botName}) for site: ${siteUrl || "(none)"}`);

  // Check for name collision
  const existing = await findServerByName(input.name);
  if (existing) {
    throw new Error(
      `Server '${input.name}' already exists (ID: ${existing.id}, IP: ${existing.public_net.ipv4.ip}). ` +
        `Delete it first or choose a different name.`,
    );
  }

  // Generate user-data script
  const userData = generateUserData(input);
  safeLog.info(`[deploy:${deployId}] User-data generated (${userData.length} bytes)`);

  // Create server — with cleanup on post-creation failure
  let server: HetznerServer | undefined;
  try {
    const result = await createServer({
      name: input.name,
      userData,
    });
    server = result.server;

    const ip = server.public_net.ipv4.ip;
    safeLog.info(`[deploy:${deployId}] Server created: ID=${server.id}, IP=${ip}, status=${server.status}`);

    // Track deployment in DB
    try {
      const db = getDb();
      const timeoutAt = new Date(Date.now() + 300_000).toISOString(); // 5 min
      insertDeployment(db, {
        id: deployId,
        serverId: server.id,
        serverName: server.name,
        state: "initializing",
        timeoutAt,
        botName,
        siteUrl,
        platform: input.platform,
      });
    } catch (dbErr) {
      safeLog.error(`[deploy:${deployId}] Failed to record deployment in DB: ${dbErr}`);
      // Non-fatal — server is created, don't fail the deploy
    }

    return {
      deployId,
      serverId: server.id,
      serverIp: ip,
      serverName: server.name,
      status: server.status,
      botName,
      siteUrl,
      createdAt: server.created,
    };
  } catch (err) {
    // Clean up orphaned server if creation succeeded but something else failed
    if (server) {
      safeLog.error(`[deploy:${deployId}] Cleaning up orphaned server ${server.id} after post-creation failure`);
      await deleteServer(server.id).catch(() => {});

      // Mark deployment as destroyed if we recorded it
      try {
        const db = getDb();
        updateDeploymentState(db, deployId, "destroyed");
      } catch {
        // Best-effort DB update
      }
    }
    throw err;
  }
}

// ─── Verify (called separately, optionally) ─────────────────────

export interface VerifyResult {
  serverStatus: string;
  botUsername: string | null;
  gatewayRunning: boolean | null;
  deployStatus: string | null;
}

/**
 * Verify bot is live by checking Telegram API.
 * This is a lightweight check — no SSH needed.
 */
export async function verifyBotTelegram(
  telegramToken: string,
): Promise<{ ok: boolean; username: string | null }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${telegramToken}/getMe`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, username: null };

    const data = (await res.json()) as {
      ok: boolean;
      result?: { username: string };
    };

    return {
      ok: data.ok,
      username: data.result?.username ?? null,
    };
  } catch {
    return { ok: false, username: null };
  }
}

// ─── Destroy ─────────────────────────────────────────────────────

export async function destroyBot(serverId: number): Promise<void> {
  safeLog.info(`Destroying server ${serverId}`);
  await deleteServer(serverId);
  safeLog.info(`Server ${serverId} destroyed`);

  // Update deployment state if record exists
  try {
    const db = getDb();
    const deployment = getDeploymentByServerId(db, serverId);
    if (deployment) {
      updateDeploymentState(db, deployment.id, "destroyed");
    }
  } catch (dbErr) {
    safeLog.error(`Failed to update deployment state for server ${serverId}: ${dbErr}`);
  }
}
