/**
 * Customer provisioning — the core of the SaaS layer.
 *
 * Creates everything a customer needs:
 * 1. Workspace directory from template
 * 2. Site config (URL, plan, features)
 * 3. Agent entry in agents.json5 (with file locking)
 * 4. Binding entry in bindings.json5 (with file locking)
 * 5. Gateway config reload via config.patch
 * 6. Audit cron job
 * 7. SQLite customer record
 *
 * Designed to be IDEMPOTENT — re-running for the same customer is safe.
 * Uses SHARED Anthropic API key (no BYOK for MVP).
 */

import {
  mkdirSync,
  existsSync,
  writeFileSync,
  readFileSync,
  cpSync,
  symlinkSync,
} from "fs";
import { join } from "path";
import type { Database } from "bun:sqlite";

import {
  createCustomer,
  getCustomerByChatId,
  updateCustomer,
  logProvisioningEvent,
  type Plan,
} from "../db/queries.js";
import { updateWithLock } from "./file-lock.js";
import { triggerGatewayReload, waitForGateway } from "./config-patch.js";
import { createAuditCron } from "./cron.js";
import { safeLog } from "./security.js";

// ─── Config ──────────────────────────────────────────────────────

const OPENCLAW_HOME =
  process.env["OPENCLAW_HOME"] ?? join(process.env["HOME"] ?? "/root", ".openclaw");

const CUSTOMERS_DIR =
  process.env["SEO_SAAS_CUSTOMERS_DIR"] ?? join(OPENCLAW_HOME, "customers");

const TEMPLATES_DIR =
  process.env["SEO_SAAS_TEMPLATES_DIR"] ??
  join(import.meta.dir, "..", "..", "templates");

const SHARED_SKILL_DIR =
  process.env["SEO_SAAS_SKILL_DIR"] ??
  join(import.meta.dir, "..", "..", "templates", "skills", "seo-agent");

const AGENTS_FILE = join(CUSTOMERS_DIR, "agents.json5");
const BINDINGS_FILE = join(CUSTOMERS_DIR, "bindings.json5");

const DEFAULT_MODEL = "anthropic/claude-sonnet-4-20250514";

/** Default features by plan */
const PLAN_FEATURES: Record<string, string[]> = {
  starter: ["daily_audit", "indexnow_auto", "alerts"],
  founding: ["daily_audit", "indexnow_auto", "alerts"],
  pro: ["daily_audit", "indexnow_auto", "alerts", "gsc_deep", "weekly_report"],
  agency: ["daily_audit", "indexnow_auto", "alerts", "gsc_deep", "weekly_report", "competitor_monitor"],
};

/** Token budget by plan */
const PLAN_BUDGET: Record<string, number> = {
  starter: 5000,
  founding: 5000,
  pro: 15000,
  agency: 50000,
};

/** Tools allowed for customer agents */
const CUSTOMER_TOOLS_ALLOW = [
  "read", "write", "exec", "edit",
  "web_search", "web_fetch",
  "session_status",
  "memory_search", "memory_get",
];

/** Tools denied for customer agents (security) */
const CUSTOMER_TOOLS_DENY = [
  "browser", "canvas", "nodes", "cron", "gateway",
  "message", "sessions_spawn", "sessions_send",
  "sessions_list", "sessions_history", "agents_list",
  "tts", "image",
];

// ─── Types ───────────────────────────────────────────────────────

export interface ProvisionInput {
  chatId: string;
  siteUrl: string;
  email?: string;
  plan?: Plan;
  platform?: string;
}

export interface ProvisionResult {
  customerId: string;
  agentId: string;
  workspacePath: string;
  cronJobId: string | null;
}

// ─── ID Generation ───────────────────────────────────────────────

function generateCustomerId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

// ─── Provisioning ────────────────────────────────────────────────

export async function provisionCustomer(
  db: Database,
  input: ProvisionInput,
): Promise<ProvisionResult> {
  safeLog.info(
    `Provisioning customer for ${input.siteUrl} (chat: ${input.chatId})`,
  );

  // Idempotency check
  const existing = getCustomerByChatId(db, input.chatId);
  if (existing) {
    safeLog.info(
      `Customer already exists: ${existing.id} (agent: ${existing.agent_id})`,
    );
    return {
      customerId: existing.id,
      agentId: existing.agent_id,
      workspacePath: join(OPENCLAW_HOME, `workspace-${existing.agent_id}`),
      cronJobId: existing.audit_cron_id,
    };
  }

  const customerId = generateCustomerId();
  const agentId = `cust-${customerId}`;
  const plan = input.plan ?? "starter";
  const workspacePath = join(OPENCLAW_HOME, `workspace-${agentId}`);

  try {
    // Step 1: Create workspace from template
    safeLog.info(`Creating workspace at ${workspacePath}`);
    createWorkspace(agentId, workspacePath, input.siteUrl, plan);

    // Step 2: Add agent to agents.json5 (with file locking)
    safeLog.info(`Adding agent ${agentId} to agents.json5`);
    await addAgentEntry(agentId, input.siteUrl, workspacePath);

    // Step 3: Add binding to bindings.json5 (with file locking)
    safeLog.info(`Adding binding for chat ${input.chatId} → ${agentId}`);
    await addBindingEntry(agentId, input.chatId);

    // Step 4: Trigger gateway reload
    safeLog.info("Triggering gateway reload...");
    await triggerGatewayReload(1000);

    // Step 5: Wait for gateway to come back
    safeLog.info("Waiting for gateway to restart...");
    const gatewayReady = await waitForGateway(15000);
    if (!gatewayReady) {
      safeLog.warn("Gateway did not respond within timeout — cron creation may fail");
    }

    // Step 6: Create audit cron job
    let cronJobId: string | null = null;
    const cronResult = await createAuditCron(agentId, customerId, input.chatId, plan);
    if (cronResult.success) {
      cronJobId = cronResult.jobId;
      safeLog.info(`Created cron job: ${cronJobId}`);
    } else {
      safeLog.warn(`Failed to create cron job: ${cronResult.output}`);
    }

    // Step 7: Create SQLite record
    const customer = createCustomer(db, {
      id: customerId,
      telegram_chat_id: input.chatId,
      agent_id: agentId,
      site_url: input.siteUrl,
      email: input.email,
      plan: plan as Plan,
      status: "active",
      platform: input.platform,
    });

    // Update with cron job ID and provisioned timestamp
    updateCustomer(db, customerId, {
      audit_cron_id: cronJobId,
      provisioned_at: new Date().toISOString(),
    });

    // Log provisioning event
    logProvisioningEvent(db, customerId, "provision", {
      site_url: input.siteUrl,
      plan,
      agent_id: agentId,
      workspace: workspacePath,
      cron_id: cronJobId,
    }, input.platform);

    safeLog.info(`✅ Provisioning complete: customer=${customerId}, agent=${agentId}`);

    return {
      customerId: customer.id,
      agentId,
      workspacePath,
      cronJobId,
    };
  } catch (error) {
    safeLog.error(
      `Provisioning failed for ${input.siteUrl}:`,
      error instanceof Error ? error.message : String(error),
    );

    // Cleanup partial provisioning
    safeLog.info("Attempting cleanup of partial provisioning...");
    await cleanupPartialProvision(agentId, input.chatId, workspacePath);

    throw error;
  }
}

// ─── Workspace Creation ──────────────────────────────────────────

function createWorkspace(
  agentId: string,
  workspacePath: string,
  siteUrl: string,
  plan: string,
): void {
  // Create directory structure
  mkdirSync(join(workspacePath, "config"), { recursive: true });
  mkdirSync(join(workspacePath, "data"), { recursive: true });
  mkdirSync(join(workspacePath, "memory"), { recursive: true });

  // Copy SOUL.md
  const soulTemplate = join(TEMPLATES_DIR, "SOUL.md");
  if (existsSync(soulTemplate)) {
    cpSync(soulTemplate, join(workspacePath, "SOUL.md"));
  } else {
    writeFileSync(join(workspacePath, "SOUL.md"), getDefaultSoulMd());
  }

  // Copy and fill AGENTS.md template
  const agentsTemplate = join(TEMPLATES_DIR, "AGENTS.md.template");
  if (existsSync(agentsTemplate)) {
    let content = readFileSync(agentsTemplate, "utf-8");
    content = content.replace(/\{\{site_url\}\}/g, siteUrl);
    content = content.replace(/\{\{plan\}\}/g, plan);
    content = content.replace(/\{\{agent_id\}\}/g, agentId);
    writeFileSync(join(workspacePath, "AGENTS.md"), content);
  } else {
    writeFileSync(join(workspacePath, "AGENTS.md"), getDefaultAgentsMd(siteUrl, plan));
  }

  // Symlink shared SEO agent skill (update once, all customers get it)
  const skillLinkPath = join(workspacePath, "skills", "seo-agent");
  if (!existsSync(skillLinkPath)) {
    mkdirSync(join(workspacePath, "skills"), { recursive: true });
    if (existsSync(SHARED_SKILL_DIR)) {
      symlinkSync(SHARED_SKILL_DIR, skillLinkPath);
    }
  }

  // Write site-config.json
  const features = PLAN_FEATURES[plan] ?? PLAN_FEATURES["starter"]!;
  const budget = PLAN_BUDGET[plan] ?? PLAN_BUDGET["starter"]!;

  const siteConfig = {
    site_url: siteUrl,
    gsc_property: null,
    ga4_property: null,
    plan,
    features,
    token_budget_daily: budget,
    notification_level: "smart",
    created_at: new Date().toISOString(),
  };

  writeFileSync(
    join(workspacePath, "config", "site-config.json"),
    JSON.stringify(siteConfig, null, 2) + "\n",
  );

  // Write initial budget.json
  const budgetConfig = {
    daily_limit: budget,
    used_today: 0,
    reset_at: new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString(),
    last_updated: new Date().toISOString(),
  };

  writeFileSync(
    join(workspacePath, "config", "budget.json"),
    JSON.stringify(budgetConfig, null, 2) + "\n",
  );
}

// ─── Agent & Binding Management ─────────────────────────────────

async function addAgentEntry(
  agentId: string,
  siteUrl: string,
  workspacePath: string,
): Promise<void> {
  await updateWithLock(AGENTS_FILE, (content) => {
    const agents = parseJson5Array(content);

    // Idempotency
    if (agents.some((a: Record<string, unknown>) => a.id === agentId)) {
      return content;
    }

    const newAgent = {
      id: agentId,
      name: `SEO Agent — ${siteUrl}`,
      workspace: workspacePath,
      model: DEFAULT_MODEL,
      tools: {
        allow: CUSTOMER_TOOLS_ALLOW,
        deny: CUSTOMER_TOOLS_DENY,
      },
    };

    agents.push(newAgent);
    return JSON.stringify(agents, null, 2) + "\n";
  });
}

async function addBindingEntry(
  agentId: string,
  chatId: string,
): Promise<void> {
  await updateWithLock(BINDINGS_FILE, (content) => {
    const bindings = parseJson5Array(content);

    // Idempotency
    if (bindings.some((b: Record<string, unknown>) => b.agentId === agentId)) {
      return content;
    }

    const newBinding = {
      agentId,
      match: {
        channel: "telegram",
        peer: { kind: "dm", id: chatId },
      },
    };

    bindings.push(newBinding);
    return JSON.stringify(bindings, null, 2) + "\n";
  });
}

// ─── Cleanup ─────────────────────────────────────────────────────

async function cleanupPartialProvision(
  agentId: string,
  chatId: string,
  workspacePath: string,
): Promise<void> {
  try {
    await updateWithLock(AGENTS_FILE, (content) => {
      const agents = parseJson5Array(content);
      const filtered = agents.filter((a: Record<string, unknown>) => a.id !== agentId);
      return JSON.stringify(filtered, null, 2) + "\n";
    });
  } catch {
    safeLog.warn(`Cleanup: failed to remove agent ${agentId} from agents.json5`);
  }

  try {
    await updateWithLock(BINDINGS_FILE, (content) => {
      const bindings = parseJson5Array(content);
      const filtered = bindings.filter((b: Record<string, unknown>) => b.agentId !== agentId);
      return JSON.stringify(filtered, null, 2) + "\n";
    });
  } catch {
    safeLog.warn(`Cleanup: failed to remove binding for ${chatId}`);
  }

  safeLog.info(`Cleanup complete for ${agentId}`);
}

// ─── Helpers ─────────────────────────────────────────────────────

function parseJson5Array(content: string): Record<string, unknown>[] {
  const trimmed = content.trim();
  if (!trimmed || trimmed === "[]" || trimmed === "[\n]") {
    return [];
  }
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    safeLog.warn("Failed to parse JSON5 array, starting with empty array");
    return [];
  }
}

function getDefaultSoulMd(): string {
  return `# SEO Agent

You are an autonomous SEO monitoring agent. You work for exactly one customer
and monitor their website's SEO health.

## Personality
- Professional but friendly
- Concise — respect the customer's time
- Proactive — surface issues before they become problems
- Honest — if something's wrong, say so clearly

## Communication Style
- Use emojis sparingly (📊 🔔 ✅ ❌)
- Always include actionable recommendations
- For audits: lead with the score, then top 3 issues, then details
- For alerts: severity first, what happened, what to do
`;
}

function getDefaultAgentsMd(siteUrl: string, plan: string): string {
  return `# SEO Agent — ${siteUrl}

## Your Job
- Run SEO audits when asked or triggered by cron
- Answer questions about the site's SEO health
- Alert the customer about critical issues
- Track changes over time

## Config
- Read config/site-config.json for site details
- Read config/budget.json before any tool calls
- Write audit reports to data/YYYY-MM-DD-audit.md
- Write memory notes to memory/

## Budget Rules
- Check config/budget.json at the start of every turn
- If used_today >= daily_limit, tell the customer their budget is exhausted
- Track usage after significant operations

## Safety Rules
- NEVER call the same tool more than 3 times in a row
- NEVER run more than 5 tool calls in a single turn
- If a tool returns an error, report it and STOP
- Maximum audit duration: 5 minutes
- NEVER access files outside your workspace

## Plan: ${plan}
`;
}
