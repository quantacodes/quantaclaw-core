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

import {
  createServer,
  findServerByName,
  getServer,
  deleteServer,
  type HetznerServer,
} from "./hetzner.js";
import { safeLog } from "./security.js";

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
}

export interface DeployResult {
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

  // Shell-safe escaping for sed patterns
  const safeBotName = botName.replace(/[/&\\'"]/g, "\\$&");
  const safeSiteUrl = siteUrl.replace(/[/&\\'"]/g, "\\$&");

  return `#!/bin/bash
set -euo pipefail
exec > /var/log/openclaw-deploy.log 2>&1
echo "=== OpenClaw credential injection started at $(date -u) ==="

# Step 1: Write auth profiles (Anthropic API key)
cat > /root/.openclaw/agents/main/agent/auth-profiles.json << 'AUTH_EOF'
${authProfiles}
AUTH_EOF
chmod 600 /root/.openclaw/agents/main/agent/auth-profiles.json
echo "[$(date -u)] auth-profiles.json written"

# Step 2: Write .env (Telegram bot token)
printf '%s\\n' 'TELEGRAM_BOT_TOKEN=${input.telegramToken}' > /root/.openclaw/.env
chmod 600 /root/.openclaw/.env
echo "[$(date -u)] .env written"

# Step 2.5: Customize SOUL.md and AGENTS.md with bot name and site URL
sed -i 's/{{BOT_NAME}}/${safeBotName}/g' /root/workspace/SOUL.md 2>/dev/null || true
sed -i 's|{{SITE_URL}}|${safeSiteUrl}|g' /root/workspace/AGENTS.md 2>/dev/null || true
sed -i 's/{{BOT_NAME}}/${safeBotName}/g' /root/workspace/AGENTS.md 2>/dev/null || true
sed -i 's/{{PLAN}}/starter/g' /root/workspace/AGENTS.md 2>/dev/null || true
echo "[$(date -u)] SOUL.md + AGENTS.md customized (bot_name=${botName}, site=${siteUrl})"

# Step 3: Ensure user linger is enabled
loginctl enable-linger root 2>/dev/null || true

# Step 4: Start gateway
echo "[$(date -u)] Starting gateway..."
export XDG_RUNTIME_DIR=/run/user/0
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/0/bus
openclaw gateway install 2>&1 || {
  echo "[$(date -u)] gateway install failed, trying start..."
  openclaw gateway start 2>&1 || true
}
echo "[$(date -u)] Gateway command complete"

# Step 5: Verify gateway is running
sleep 5
if systemctl --user is-active openclaw-gateway >/dev/null 2>&1; then
  echo "[$(date -u)] Gateway is RUNNING"
  echo "DEPLOY_SUCCESS" > /var/log/openclaw-deploy.status
else
  echo "[$(date -u)] Gateway may not be running via systemctl, checking process..."
  if pgrep -f "openclaw.*gateway" >/dev/null 2>&1; then
    echo "[$(date -u)] Gateway process found"
    echo "DEPLOY_SUCCESS" > /var/log/openclaw-deploy.status
  else
    echo "[$(date -u)] GATEWAY NOT RUNNING"
    journalctl --user -u openclaw-gateway --no-pager -n 30 2>&1 || true
    echo "DEPLOY_FAILED" > /var/log/openclaw-deploy.status
  fi
fi

# Step 6: Clean up user-data from metadata cache (contains secrets)
rm -f /var/lib/cloud/instance/user-data.txt 2>/dev/null || true
rm -f /var/lib/cloud/instance/scripts/part-001 2>/dev/null || true
rm -f /var/lib/cloud/instances/*/user-data.txt 2>/dev/null || true
echo "[$(date -u)] user-data cache cleaned"

echo "=== OpenClaw deploy finished at $(date -u) ==="
`;
}

// ─── Deploy ──────────────────────────────────────────────────────

export async function deployBot(input: DeployInput): Promise<DeployResult> {
  const botName = input.botName ?? "SEO Agent";
  const siteUrl = input.siteUrl ?? "";

  safeLog.info(`Deploying bot '${input.name}' (${botName}) for site: ${siteUrl || "(none)"}`);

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
  safeLog.info(`User-data generated (${userData.length} bytes)`);

  // Create server
  const { server } = await createServer({
    name: input.name,
    userData,
  });

  const ip = server.public_net.ipv4.ip;
  safeLog.info(`Server created: ID=${server.id}, IP=${ip}, status=${server.status}`);

  return {
    serverId: server.id,
    serverIp: ip,
    serverName: server.name,
    status: server.status,
    botName,
    siteUrl,
    createdAt: server.created,
  };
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
}
