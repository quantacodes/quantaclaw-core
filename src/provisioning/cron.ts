/**
 * Cron job management for customer audit schedules.
 *
 * Uses `openclaw cron add/remove` CLI commands.
 * Implements staggered scheduling to avoid thundering herd.
 */

import { exec as execCb } from "child_process";
import { promisify } from "util";

const execAsync = promisify(execCb);

// ─── Staggering Algorithm ────────────────────────────────────────

/**
 * Simple string hash that produces a deterministic integer.
 * Used for distributing cron times across 24h.
 */
function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash);
}

/**
 * Generate a staggered cron expression for daily audits (Starter plan).
 * Distributes audit times evenly across 24 hours based on customer ID.
 *
 * @param customerId - Customer ID used as hash seed
 * @returns Cron expression like "23 14 * * *" (2:23 PM UTC daily)
 */
export function starterCronExpr(customerId: string): string {
  const hash = hashCode(customerId);
  const hour = hash % 24;
  const minute = (hash >> 5) % 60;
  return `${minute} ${hour} * * *`;
}

/**
 * Generate a staggered cron expression for 6-hourly audits (Pro plan).
 *
 * @param customerId - Customer ID used as hash seed
 * @returns Cron expression like "23 2/6 * * *" (every 6h starting at 02:23 UTC)
 */
export function proCronExpr(customerId: string): string {
  const hash = hashCode(customerId);
  const baseHour = hash % 6;
  const minute = (hash >> 5) % 60;
  return `${minute} ${baseHour}/6 * * *`;
}

/**
 * Generate a staggered cron expression for 4-hourly audits (Agency plan).
 *
 * @param customerId - Customer ID used as hash seed
 * @returns Cron expression like "23 1/4 * * *" (every 4h starting at 01:23 UTC)
 */
export function agencyCronExpr(customerId: string): string {
  const hash = hashCode(customerId);
  const baseHour = hash % 4;
  const minute = (hash >> 5) % 60;
  return `${minute} ${baseHour}/4 * * *`;
}

/**
 * Get the appropriate cron expression for a customer's plan.
 */
export function getCronExprForPlan(
  customerId: string,
  plan: string,
): string {
  switch (plan) {
    case "pro":
      return proCronExpr(customerId);
    case "agency":
      return agencyCronExpr(customerId);
    default:
      // trial and starter both get daily
      return starterCronExpr(customerId);
  }
}

// ─── Cron CRUD ───────────────────────────────────────────────────

interface CronAddResult {
  success: boolean;
  jobId: string | null;
  output: string;
}

/**
 * Create an audit cron job for a customer.
 *
 * @param agentId - The customer's OpenClaw agent ID (e.g., "cust-abc123")
 * @param customerId - Customer ID (for naming and scheduling)
 * @param chatId - Telegram chat ID for delivery
 * @param plan - Customer's plan (affects frequency)
 * @returns Result with job ID on success
 */
export async function createAuditCron(
  agentId: string,
  customerId: string,
  chatId: string,
  plan: string,
): Promise<CronAddResult> {
  const cronExpr = getCronExprForPlan(customerId, plan);
  const cronName = `audit-${agentId}`;

  const command = [
    "openclaw cron add",
    `--name "${cronName}"`,
    `--cron "${cronExpr}"`,
    '--tz "UTC"',
    "--session isolated",
    `--message "Run daily SEO audit. Read config/site-config.json for site details. Use seo-mcp generate_report. Write report to reports/. If critical issues found, summarize them concisely."`,
    `--agent ${agentId}`,
    "--announce",
    "--channel telegram",
    `--to "${chatId}"`,
  ].join(" ");

  try {
    const { stdout, stderr } = await execAsync(command);
    const output = stdout.trim() || stderr.trim();

    // Try to extract job ID from output
    // OpenClaw typically returns the job name as the ID
    const jobId = cronName;

    return { success: true, jobId, output };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Unknown error creating cron";
    return { success: false, jobId: null, output: msg };
  }
}

/**
 * Remove an audit cron job.
 *
 * @param cronJobId - The cron job ID/name to remove
 * @returns true if removed, false on error
 */
export async function removeAuditCron(cronJobId: string): Promise<boolean> {
  try {
    await execAsync(`openclaw cron remove "${cronJobId}"`);
    return true;
  } catch (error) {
    console.error(
      `Failed to remove cron ${cronJobId}:`,
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

/**
 * Update a cron job's schedule (e.g., on plan upgrade).
 * Removes the old one and creates a new one.
 *
 * @param agentId - The customer's agent ID
 * @param customerId - Customer ID
 * @param chatId - Telegram chat ID
 * @param oldCronId - Old cron job ID to remove
 * @param newPlan - New plan (affects frequency)
 * @returns New cron add result
 */
export async function updateAuditCronSchedule(
  agentId: string,
  customerId: string,
  chatId: string,
  oldCronId: string,
  newPlan: string,
): Promise<CronAddResult> {
  // Remove old cron
  await removeAuditCron(oldCronId);

  // Create new cron with updated schedule
  return createAuditCron(agentId, customerId, chatId, newPlan);
}
