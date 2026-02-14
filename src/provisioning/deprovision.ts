/**
 * Customer deprovisioning — clean teardown of all resources.
 *
 * Reverse of provisioning:
 * 1. Remove cron job
 * 2. Remove agent from agents.json5
 * 3. Remove binding from bindings.json5
 * 4. Trigger gateway reload
 * 5. Archive workspace (keep 30 days)
 * 6. Update SQLite status to 'cancelled'
 * 7. Log event
 */

import { existsSync, renameSync, mkdirSync } from "fs";
import { join } from "path";
import type { Database } from "bun:sqlite";

import {
  getCustomerById,
  updateCustomer,
  logProvisioningEvent,
} from "../db/queries.js";
import { updateWithLock } from "./file-lock.js";
import { triggerGatewayReload, waitForGateway } from "./config-patch.js";
import { removeAuditCron } from "./cron.js";
import { safeLog } from "./security.js";

// ─── Config ──────────────────────────────────────────────────────

const OPENCLAW_HOME =
  process.env["OPENCLAW_HOME"] ?? join(process.env["HOME"] ?? "~", ".openclaw");

const CUSTOMERS_DIR =
  process.env["SEO_SAAS_CUSTOMERS_DIR"] ?? join(OPENCLAW_HOME, "customers");

const ARCHIVE_DIR =
  process.env["SEO_SAAS_ARCHIVE_DIR"] ?? join(OPENCLAW_HOME, "archive");

const AGENTS_FILE = join(CUSTOMERS_DIR, "agents.json5");
const BINDINGS_FILE = join(CUSTOMERS_DIR, "bindings.json5");

// ─── Types ───────────────────────────────────────────────────────

export interface DeprovisionResult {
  customerId: string;
  agentId: string;
  archivedTo: string | null;
  cronRemoved: boolean;
  agentRemoved: boolean;
  bindingRemoved: boolean;
}

// ─── Deprovisioning ─────────────────────────────────────────────

/**
 * Deprovision a customer, removing all their resources.
 *
 * @param db - Database connection
 * @param customerId - Customer ID to deprovision
 * @returns Deprovision result with status of each step
 * @throws If customer not found
 */
export async function deprovisionCustomer(
  db: Database,
  customerId: string,
): Promise<DeprovisionResult> {
  const customer = getCustomerById(db, customerId);
  if (!customer) {
    throw new Error(`Customer ${customerId} not found`);
  }

  // Already cancelled? Return early (idempotent)
  if (customer.status as string === "cancelled") {
    safeLog.info(
      `Customer ${customerId} already cancelled, skipping deprovision`,
    );
    return {
      customerId,
      agentId: customer.agent_id,
      archivedTo: null,
      cronRemoved: true,
      agentRemoved: true,
      bindingRemoved: true,
    };
  }

  safeLog.info(
    `Deprovisioning customer ${customerId} (agent: ${customer.agent_id})`,
  );

  const result: DeprovisionResult = {
    customerId,
    agentId: customer.agent_id,
    archivedTo: null,
    cronRemoved: false,
    agentRemoved: false,
    bindingRemoved: false,
  };

  // Step 1: Remove cron job
  if (customer.audit_cron_id) {
    safeLog.info(`Removing cron job: ${customer.audit_cron_id}`);
    result.cronRemoved = await removeAuditCron(customer.audit_cron_id);
    if (!result.cronRemoved) {
      safeLog.warn(
        `Failed to remove cron ${customer.audit_cron_id} — may need manual cleanup`,
      );
    }
  } else {
    result.cronRemoved = true; // Nothing to remove
  }

  // Step 2: Remove agent from agents.json5
  try {
    await updateWithLock(AGENTS_FILE, (content) => {
      const agents = parseJson5Array(content);
      const filtered = agents.filter(
        (a: Record<string, unknown>) => a.id !== customer.agent_id,
      );

      if (filtered.length < agents.length) {
        result.agentRemoved = true;
      }

      return JSON.stringify(filtered, null, 2) + "\n";
    });
    safeLog.info(`Removed agent ${customer.agent_id} from agents.json5`);
  } catch (error) {
    safeLog.error(
      `Failed to remove agent from agents.json5:`,
      error instanceof Error ? error.message : String(error),
    );
  }

  // Step 3: Remove binding from bindings.json5
  try {
    await updateWithLock(BINDINGS_FILE, (content) => {
      const bindings = parseJson5Array(content);
      const filtered = bindings.filter(
        (b: Record<string, unknown>) => b.agentId !== customer.agent_id,
      );

      if (filtered.length < bindings.length) {
        result.bindingRemoved = true;
      }

      return JSON.stringify(filtered, null, 2) + "\n";
    });
    safeLog.info(
      `Removed binding for ${customer.agent_id} from bindings.json5`,
    );
  } catch (error) {
    safeLog.error(
      `Failed to remove binding from bindings.json5:`,
      error instanceof Error ? error.message : String(error),
    );
  }

  // Step 4: Trigger gateway reload
  try {
    safeLog.info("Triggering gateway reload...");
    await triggerGatewayReload(1000);
    await waitForGateway(15000);
    safeLog.info("Gateway reloaded successfully");
  } catch (error) {
    safeLog.warn(
      `Gateway reload failed (non-fatal):`,
      error instanceof Error ? error.message : String(error),
    );
  }

  // Step 5: Archive workspace
  const workspacePath = join(OPENCLAW_HOME, `workspace-${customer.agent_id}`);
  if (existsSync(workspacePath)) {
    mkdirSync(ARCHIVE_DIR, { recursive: true });
    const archivePath = join(
      ARCHIVE_DIR,
      `${customer.agent_id}-${Date.now()}`,
    );

    try {
      renameSync(workspacePath, archivePath);
      result.archivedTo = archivePath;
      safeLog.info(`Archived workspace to ${archivePath}`);
    } catch (error) {
      safeLog.error(
        `Failed to archive workspace:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  // Step 6: Update database
  updateCustomer(db, customerId, { status: "cancelled" });
  safeLog.info(`Updated customer ${customerId} status to cancelled`);

  // Step 7: Log event
  logProvisioningEvent(db, customerId, "deprovision", {
    agent_id: customer.agent_id,
    archived_to: result.archivedTo,
    cron_removed: result.cronRemoved,
    agent_removed: result.agentRemoved,
    binding_removed: result.bindingRemoved,
  });

  safeLog.info(`✅ Deprovision complete for customer ${customerId}`);
  return result;
}

// ─── Helpers ─────────────────────────────────────────────────────

/**
 * Parse a JSON5 array from file content.
 */
function parseJson5Array(content: string): Record<string, unknown>[] {
  const trimmed = content.trim();
  if (!trimmed || trimmed === "[]" || trimmed === "[\n]") {
    return [];
  }
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
