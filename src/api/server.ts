/**
 * SaaS Control Plane API Server.
 *
 * Bun/Hono server that handles:
 * - Customer provisioning (called by onboarding agent or LS webhook)
 * - Customer deprovisioning
 * - Customer info + usage queries
 * - Lemon Squeezy webhook events
 * - Health checks
 *
 * Internal API — not exposed to customers directly.
 */

import { Hono } from "hono";
import { logger } from "hono/logger";

import { getDb, initializeDb } from "../db/db.js";
import {
  getCustomerById,
  getCustomerByChatId,
  getCustomerByLsCustomerId,
  updateCustomer,
  listCustomers,
  countCustomers,
  getUsageHistory,
  getAuditHistory,
  logProvisioningEvent,
  logEvent,
  getDeploymentByServerId,
  updateDeploymentState,
  listDeploymentsByState,
  isEventProcessed,
  recordEventProcessed,
} from "../db/queries.js";
import type { Plan, Deployment } from "../db/queries.js";
import { provisionCustomer } from "../provisioning/provision.js";
import { deprovisionCustomer } from "../provisioning/deprovision.js";
import { updateAuditCronSchedule } from "../provisioning/cron.js";
import { redactApiKeys, safeLog } from "../provisioning/security.js";
import { deployBot, destroyBot } from "../provisioning/deploy.js";
import { getServer, deleteServer, listServers, checkServerLimit } from "../provisioning/hetzner.js";
import { startReaper } from "../provisioning/reaper.js";
import { apiKeyAuth } from "./middleware/auth.js";
import { alertReconciliationIssues } from "../services/alerts.js";

// ─── App Setup ───────────────────────────────────────────────────

const app = new Hono();

app.use(
  "*",
  logger((message) => {
    console.log(redactApiKeys(message));
  }),
);

// Initialize database
const db = getDb();
initializeDb(db);

// ─── Startup Validation ──────────────────────────────────────────
// Fail fast if required env vars are missing (in production mode)

if (import.meta.main) {
  const required = ["HETZNER_API_TOKEN"];
  const missing = required.filter((k) => !process.env[k]);
  
  const hasApiKey = process.env["SEO_SAAS_API_KEY"] || process.env["SEO_SAAS_API_KEYS"];
  if (!hasApiKey) {
    missing.push("SEO_SAAS_API_KEY or SEO_SAAS_API_KEYS");
  }
  
  if (missing.length > 0) {
    console.error(`FATAL: Missing required env vars: ${missing.join(", ")}`);
    process.exit(1);
  }
}

// ─── Health Check ────────────────────────────────────────────────

app.get("/health", (c) => {
  const activeCustomers = countCustomers(db, { status: "active" });
  return c.json({
    status: "ok",
    service: "seo-agent-saas",
    customers: activeCustomers,
    timestamp: new Date().toISOString(),
  });
});

// ─── Protected API Routes ────────────────────────────────────────

const api = new Hono();
api.use("*", apiKeyAuth);

// ─── Provision ───────────────────────────────────────────────────

api.post("/provision", async (c) => {
  try {
    const body = await c.req.json<{
      telegram_chat_id: string;
      site_url: string;
      email?: string;
      plan?: string;
      platform?: string;
    }>();

    if (!body.telegram_chat_id || !body.site_url) {
      return c.json(
        { error: "Missing required fields: telegram_chat_id, site_url" },
        400,
      );
    }

    const result = await provisionCustomer(db, {
      chatId: body.telegram_chat_id,
      siteUrl: body.site_url,
      email: body.email,
      plan: body.plan as Plan | undefined,
      platform: body.platform,
    });

    return c.json(
      {
        success: true,
        customer_id: result.customerId,
        agent_id: result.agentId,
        workspace: result.workspacePath,
        cron_job_id: result.cronJobId,
      },
      201,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Deprovision ─────────────────────────────────────────────────

api.post("/deprovision", async (c) => {
  try {
    const body = await c.req.json<{ customer_id: string }>();

    if (!body.customer_id) {
      return c.json({ error: "Missing required field: customer_id" }, 400);
    }

    const result = await deprovisionCustomer(db, body.customer_id);
    return c.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    if (message.includes("not found")) {
      return c.json({ error: message }, 404);
    }
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Customer Info ───────────────────────────────────────────────

api.get("/customers", (c) => {
  const status = c.req.query("status") as string | undefined;
  const plan = c.req.query("plan") as string | undefined;
  const platform = c.req.query("platform") as string | undefined;

  const customers = listCustomers(db, {
    status: status as any,
    plan: plan as Plan | undefined,
    platform: platform,
  });

  return c.json({ customers, total: customers.length });
});

api.get("/customers/:id", (c) => {
  const id = c.req.param("id");
  const customer = getCustomerById(db, id);

  if (!customer) {
    return c.json({ error: `Customer ${id} not found` }, 404);
  }

  return c.json({ customer });
});

api.get("/customers/:id/usage", (c) => {
  const id = c.req.param("id");
  const limit = parseInt(c.req.query("limit") ?? "30", 10);

  const customer = getCustomerById(db, id);
  if (!customer) {
    return c.json({ error: `Customer ${id} not found` }, 404);
  }

  const usage = getUsageHistory(db, id, limit);
  const audits = getAuditHistory(db, id, limit);

  return c.json({ customer_id: id, usage, audits });
});

// ─── Customer Lookup by Chat ID ──────────────────────────────────

api.get("/lookup/chat/:chatId", (c) => {
  const chatId = c.req.param("chatId");
  const customer = getCustomerByChatId(db, chatId);

  if (!customer) {
    return c.json({ found: false });
  }

  return c.json({ found: true, customer });
});

// ─── Lemon Squeezy Webhooks ──────────────────────────────────────

const LS_WEBHOOK_SECRET = process.env["LS_WEBHOOK_SECRET"] ?? "";

/**
 * Verify Lemon Squeezy webhook signature.
 * LS uses HMAC SHA-256 with the webhook secret.
 */
async function verifyLsSignature(
  body: string,
  signature: string,
): Promise<boolean> {
  if (!LS_WEBHOOK_SECRET) {
    console.error("LS_WEBHOOK_SECRET not set — rejecting webhook");
    return false;
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(LS_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  const expected = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return expected === signature;
}

/** Plan mapping from LS variant names */
const LS_PLAN_MAP: Record<string, Plan> = (() => {
  const raw = process.env["LS_PLAN_MAPPING"];
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      /* fall through */
    }
  }
  // Default fallback for backward compatibility
  return {
    "SEO Agent Starter": "starter",
    "SEO Agent Pro": "pro",
    "SEO Agent Agency": "agency",
    "SEO Agent Founding": "founding",
  };
})();

app.post("/webhooks/lemonsqueezy", async (c) => {
  try {
    const rawBody = await c.req.text();
    const signature = c.req.header("x-signature") ?? "";

    // Verify signature
    const valid = await verifyLsSignature(rawBody, signature);
    if (!valid) {
      return c.json({ error: "Invalid signature" }, 401);
    }

    const event = JSON.parse(rawBody) as {
      meta: {
        event_name: string;
        custom_data?: {
          telegram_chat_id?: string;
          site_url?: string;
        };
      };
      data: {
        id: string;
        attributes: {
          customer_id: number;
          variant_name?: string;
          user_email?: string;
          status?: string;
          [key: string]: unknown;
        };
      };
    };

    const eventName = event.meta.event_name;
    const eventId = event.data.id;
    
    // Idempotency check: have we already processed this event?
    if (isEventProcessed(db, eventId)) {
      safeLog.info(`LS webhook: ${eventName} (id: ${eventId}) already processed — skipping`);
      return c.json({ received: true, action: "already_processed" });
    }
    
    safeLog.info(`LS webhook: ${eventName} (id: ${eventId})`);

    switch (eventName) {
      case "subscription_created": {
        const attrs = event.data.attributes;
        const customData = event.meta.custom_data;
        const chatId = customData?.telegram_chat_id;
        const siteUrl = customData?.site_url;

        if (!chatId || !siteUrl) {
          console.error("LS webhook: missing custom_data (telegram_chat_id or site_url)");
          return c.json({ received: true, warning: "missing custom_data" });
        }

        const variantName = attrs.variant_name ?? "SEO Agent Starter";
        const plan = LS_PLAN_MAP[variantName] ?? "starter";

        // Check if customer already exists (idempotent)
        const existing = getCustomerByChatId(db, chatId);
        if (existing) {
          // Update with LS billing info
          updateCustomer(db, existing.id, {
            ls_customer_id: String(attrs.customer_id),
            ls_subscription_id: String(event.data.id),
            plan,
            status: "active",
          });

          logEvent(db, existing.id, "billing", {
            event: "subscription_created",
            plan,
            ls_subscription_id: event.data.id,
          });

          recordEventProcessed(db, eventId, eventName, "updated_existing");
          return c.json({ received: true, action: "updated_existing", customer_id: existing.id });
        }

        // Provision new customer
        const result = await provisionCustomer(db, {
          chatId,
          siteUrl,
          email: attrs.user_email,
          plan,
        });

        // Update with LS billing info
        updateCustomer(db, result.customerId, {
          ls_customer_id: String(attrs.customer_id),
          ls_subscription_id: String(event.data.id),
        });

        logEvent(db, result.customerId, "billing", {
          event: "subscription_created",
          plan,
          ls_subscription_id: event.data.id,
        });

        recordEventProcessed(db, eventId, eventName, "provisioned");
        return c.json({
          received: true,
          action: "provisioned",
          customer_id: result.customerId,
          plan,
        });
      }

      case "subscription_updated": {
        const attrs = event.data.attributes;
        const lsCustomerId = String(attrs.customer_id);
        const customer = getCustomerByLsCustomerId(db, lsCustomerId);

        if (!customer) {
          return c.json({ received: true, warning: "customer not found" });
        }

        const variantName = attrs.variant_name ?? "";
        const newPlan = LS_PLAN_MAP[variantName];

        if (newPlan && newPlan !== customer.plan) {
          // Plan upgrade/downgrade
          updateCustomer(db, customer.id, { plan: newPlan });

          // Update cron schedule if plan changed
          if (customer.audit_cron_id) {
            const cronResult = await updateAuditCronSchedule(
              customer.agent_id,
              customer.id,
              customer.telegram_chat_id,
              customer.audit_cron_id,
              newPlan,
            );
            if (cronResult.success && cronResult.jobId) {
              updateCustomer(db, customer.id, { audit_cron_id: cronResult.jobId });
            }
          }

          logEvent(db, customer.id, "billing", {
            event: "plan_changed",
            from: customer.plan,
            to: newPlan,
          });
        }

        recordEventProcessed(db, eventId, eventName, "updated");
        return c.json({ received: true, action: "updated" });
      }

      case "subscription_cancelled": {
        const attrs = event.data.attributes;
        const lsCustomerId = String(attrs.customer_id);
        const customer = getCustomerByLsCustomerId(db, lsCustomerId);

        if (!customer) {
          return c.json({ received: true, warning: "customer not found" });
        }

        await deprovisionCustomer(db, customer.id);

        logEvent(db, customer.id, "billing", {
          event: "subscription_cancelled",
          ls_subscription_id: event.data.id,
        });

        recordEventProcessed(db, eventId, eventName, "deprovisioned");
        return c.json({
          received: true,
          action: "deprovisioned",
          customer_id: customer.id,
        });
      }

      case "subscription_payment_failed": {
        const attrs = event.data.attributes;
        const lsCustomerId = String(attrs.customer_id);
        const customer = getCustomerByLsCustomerId(db, lsCustomerId);

        if (customer) {
          updateCustomer(db, customer.id, { status: "suspended" });
          logEvent(db, customer.id, "billing", {
            event: "payment_failed",
          });
        }

        recordEventProcessed(db, eventId, eventName, "suspended");
        return c.json({ received: true, action: "suspended" });
      }

      case "subscription_payment_success": {
        const attrs = event.data.attributes;
        const lsCustomerId = String(attrs.customer_id);
        const customer = getCustomerByLsCustomerId(db, lsCustomerId);

        if (customer && customer.status === "suspended") {
          updateCustomer(db, customer.id, { status: "active" });
          logEvent(db, customer.id, "billing", {
            event: "payment_success_reactivated",
          });
        }

        recordEventProcessed(db, eventId, eventName, "payment_recorded");
        return c.json({ received: true, action: "payment_recorded" });
      }

      default:
        recordEventProcessed(db, eventId, eventName, "ignored");
        return c.json({ received: true, action: "ignored", event: eventName });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("LS webhook error:", redactApiKeys(message));
    return c.json({ error: "Webhook processing failed" }, 500);
  }
});

// ─── Deploy (Hetzner) ────────────────────────────────────────────

api.post("/deploy", async (c) => {
  try {
    const body = await c.req.json<{
      name: string;
      telegram_token: string;
      anthropic_key: string;
      bot_name?: string;
      site_url?: string;
      platform?: string;
      seomcp_api_key?: string;
    }>();

    if (!body.name || !body.telegram_token || !body.anthropic_key) {
      return c.json(
        { error: "Missing required fields: name, telegram_token, anthropic_key" },
        400,
      );
    }

    // Validate server name (Hetzner requirements: a-z, 0-9, hyphens)
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(body.name)) {
      return c.json(
        { error: "Invalid server name. Use lowercase letters, numbers, and hyphens (max 63 chars, must start with letter/number)." },
        400,
      );
    }

    // Check server limit to prevent runaway billing
    const limit = await checkServerLimit();
    if (!limit.ok) {
      return c.json(
        { error: `Server limit reached (${limit.count}/${limit.max}). Contact support.` },
        429,
      );
    }

    const result = await deployBot({
      name: body.name,
      telegramToken: body.telegram_token,
      anthropicKey: body.anthropic_key,
      botName: body.bot_name,
      siteUrl: body.site_url,
      platform: body.platform,
      seomcpApiKey: body.seomcp_api_key,
    });

    return c.json(
      {
        success: true,
        deploy_id: result.deployId,
        server_id: result.serverId,
        server_ip: result.serverIp,
        server_name: result.serverName,
        status: "provisioning",
        bot_name: result.botName,
        site_url: result.siteUrl,
        created_at: result.createdAt,
        estimated_ready_seconds: 90,
        message: `Server '${result.serverName}' created. Bot will be live in ~90s after cloud-init completes.`,
        poll_url: `/api/deploy/${result.serverId}/verify`,
        destroy_url: `/api/deploy/${result.serverId}`,
      },
      202, // Accepted — bot not live yet, caller should poll
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    const status = message.includes("already exists") ? 409 : 500;
    return c.json({ error: redactApiKeys(message) }, status);
  }
});

// ─── List Deployed Servers ───────────────────────────────────────

api.get("/deploy", async (c) => {
  try {
    const servers = await listServers();
    return c.json({
      servers: servers.map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        ip: s.public_net.ipv4.ip,
        type: s.server_type.name,
        location: s.datacenter.location.name,
        created: s.created,
      })),
      total: servers.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Stale Deployments ───────────────────────────────────────────

api.get("/deploy/stale", (c) => {
  const deployments = listDeploymentsByState(
    db,
    "creating",
    "initializing",
    "deploy_failed",
    "deploy_timeout",
  );

  const now = Date.now();
  const results = deployments.map((d) => ({
    id: d.id,
    server_id: d.server_id,
    server_name: d.server_name,
    state: d.state,
    bot_name: d.bot_name,
    site_url: d.site_url,
    created_at: d.created_at,
    timeout_at: d.timeout_at,
    age_seconds: Math.round((now - new Date(d.created_at).getTime()) / 1000),
  }));

  return c.json({ deployments: results, total: results.length });
});

// ─── Cleanup Deployments ─────────────────────────────────────────

api.post("/deploy/cleanup", async (c) => {
  try {
    let force = false;
    try {
      const body = await c.req.json<{ force?: boolean }>();
      force = body?.force === true;
    } catch {
      // No body or invalid JSON — default to non-force
    }

    const now = new Date();
    const targetStates: string[] = ["deploy_timeout", "deploy_failed"];
    if (force) {
      targetStates.push("creating", "initializing");
    }

    const deployments = listDeploymentsByState(db, ...targetStates);
    let destroyed = 0;
    const details: Array<{ id: string; server_id: number; server_name: string; result: string }> = [];

    for (const deploy of deployments) {
      // For force mode with creating/initializing, only clean up if past timeout
      if (
        (deploy.state === "creating" || deploy.state === "initializing") &&
        new Date(deploy.timeout_at) >= now
      ) {
        continue; // Not past timeout yet, skip
      }

      try {
        await deleteServer(deploy.server_id);
        updateDeploymentState(db, deploy.id, "destroyed");
        destroyed++;
        details.push({
          id: deploy.id,
          server_id: deploy.server_id,
          server_name: deploy.server_name,
          result: "destroyed",
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        // If server is already gone (404), mark as destroyed
        if (errMsg.includes("404")) {
          updateDeploymentState(db, deploy.id, "destroyed");
          destroyed++;
          details.push({
            id: deploy.id,
            server_id: deploy.server_id,
            server_name: deploy.server_name,
            result: "already_gone",
          });
        } else {
          details.push({
            id: deploy.id,
            server_id: deploy.server_id,
            server_name: deploy.server_name,
            result: `error: ${redactApiKeys(errMsg)}`,
          });
        }
      }
    }

    return c.json({ destroyed, details });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Verify Deploy ───────────────────────────────────────────────

api.get("/deploy/:serverId/verify", async (c) => {
  try {
    const serverId = parseInt(c.req.param("serverId"), 10);
    if (isNaN(serverId)) {
      return c.json({ error: "Invalid server ID" }, 400);
    }

    const server = await getServer(serverId);
    if (!server) {
      return c.json({ error: "Server not found" }, 404);
    }

    // Check deployment record for timeout detection
    const deployment = getDeploymentByServerId(db, serverId);
    let deployState: string | null = deployment?.state ?? null;
    let timeoutAt: string | null = deployment?.timeout_at ?? null;

    // If deployment is still creating/initializing but timeout has passed, mark as timed out
    if (
      deployment &&
      (deployment.state === "creating" || deployment.state === "initializing") &&
      new Date(deployment.timeout_at) < new Date()
    ) {
      updateDeploymentState(db, deployment.id, "deploy_timeout");
      deployState = "deploy_timeout";
    }

    return c.json({
      server_id: server.id,
      server_name: server.name,
      server_status: server.status,
      server_ip: server.public_net.ipv4.ip,
      ready: server.status === "running",
      deploy_state: deployState,
      timeout_at: timeoutAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Destroy Deploy ──────────────────────────────────────────────

api.delete("/deploy/:serverId", async (c) => {
  try {
    const serverId = parseInt(c.req.param("serverId"), 10);
    if (isNaN(serverId)) {
      return c.json({ error: "Invalid server ID" }, 400);
    }

    await destroyBot(serverId);
    return c.json({ success: true, message: `Server ${serverId} destroyed` });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Reconciliation (Admin) ──────────────────────────────────────

/**
 * Reconcile customers with LS billing state.
 * Reports discrepancies between local DB and expected state.
 * 
 * Query params:
 * - fix: boolean — if true, attempt to auto-fix issues
 */
api.get("/admin/reconcile", async (c) => {
  try {
    const fix = c.req.query("fix") === "true";
    const issues: Array<{
      type: string;
      customer_id: string;
      description: string;
      fixed?: boolean;
    }> = [];

    // 1. Find customers with LS subscription but cancelled locally
    const activeWithLSSub = db.prepare(`
      SELECT * FROM customers 
      WHERE ls_subscription_id IS NOT NULL 
        AND status = 'cancelled'
    `).all() as Customer[];

    for (const customer of activeWithLSSub) {
      issues.push({
        type: "mismatched_status",
        customer_id: customer.id,
        description: `Has LS subscription (${customer.ls_subscription_id}) but status is '${customer.status}'`,
      });

      if (fix) {
        updateCustomer(db, customer.id, { status: "active" });
        issues[issues.length - 1].fixed = true;
      }
    }

    // 2. Find active customers without LS subscription
    const activeNoLS = db.prepare(`
      SELECT * FROM customers 
      WHERE status = 'active' 
        AND ls_subscription_id IS NULL
        AND created_at < datetime('now', '-1 hour')
    `).all() as Customer[];

    for (const customer of activeNoLS) {
      issues.push({
        type: "missing_ls_subscription",
        customer_id: customer.id,
        description: `Active but no LS subscription (created ${customer.created_at})`,
      });
    }

    // 3. Find duplicate telegram_chat_id
    const duplicates = db.prepare(`
      SELECT telegram_chat_id, COUNT(*) as count 
      FROM customers 
      GROUP BY telegram_chat_id 
      HAVING count > 1
    `).all() as { telegram_chat_id: string; count: number }[];

    for (const dup of duplicates) {
      issues.push({
        type: "duplicate_chat_id",
        customer_id: dup.telegram_chat_id,
        description: `Telegram chat ID ${dup.telegram_chat_id} appears ${dup.count} times`,
      });
    }

    // 4. Find customers with deployments but no cron job
    const noCron = db.prepare(`
      SELECT c.* FROM customers c
      LEFT JOIN deployments d ON c.id = d.id
      WHERE d.id IS NOT NULL
        AND c.audit_cron_id IS NULL
        AND c.status = 'active'
    `).all() as Customer[];

    for (const customer of noCron) {
      issues.push({
        type: "missing_cron",
        customer_id: customer.id,
        description: `Has deployment but no audit cron job`,
      });
    }

    // Send alert if issues found (fire-and-forget)
    if (issues.length > 0) {
      alertReconciliationIssues(issues.length, issues).catch((err) => {
        console.error("[reconcile] Failed to send alert:", err);
      });
    }

    return c.json({
      checked_at: new Date().toISOString(),
      total_customers: countCustomers(db),
      issues_found: issues.length,
      auto_fixed: fix ? issues.filter(i => i.fixed).length : 0,
      issues,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return c.json({ error: redactApiKeys(message) }, 500);
  }
});

// ─── Mount Routes ────────────────────────────────────────────────

app.route("/api", api);

// ─── Export & Start ──────────────────────────────────────────────

export { app };

const port = parseInt(process.env["SEO_SAAS_PORT"] ?? "4100", 10);

if (import.meta.main) {
  startReaper();
  console.log(`🦐 SEO Agent SaaS API starting on port ${port}...`);
  Bun.serve({
    fetch: app.fetch,
    port,
  });
  console.log(`✅ Server running at http://localhost:${port}`);
}
