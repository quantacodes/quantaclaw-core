/**
 * Typed CRUD operations for the SEO Agent SaaS database.
 *
 * Uses bun:sqlite (synchronous).
 * Errors propagate — no silent failures.
 */

import type { Database } from "bun:sqlite";

// ─── Types ───────────────────────────────────────────────────────

export type Plan = "starter" | "pro" | "agency" | "founding";
export type CustomerStatus =
  | "pending"
  | "provisioning"
  | "active"
  | "suspended"
  | "cancelled";

export interface Customer {
  id: string;
  telegram_chat_id: string;
  agent_id: string;
  site_url: string;
  email: string | null;
  plan: Plan;
  status: CustomerStatus;
  node_id: string;
  audit_cron_id: string | null;
  platform: string;
  ls_customer_id: string | null;
  ls_subscription_id: string | null;
  gsc_property: string | null;
  ga4_property: string | null;
  created_at: string;
  updated_at: string;
  provisioned_at: string | null;
  cancelled_at: string | null;
}

export interface AuditRecord {
  id: number;
  customer_id: string;
  run_at: string;
  health_score: number | null;
  previous_score: number | null;
  issues_found: number | null;
  critical_issues: number | null;
  report_path: string | null;
  tokens_used: number | null;
  duration_ms: number | null;
  source: string;
  status: string;
}

export interface UsageRecord {
  id: number;
  customer_id: string;
  date: string;
  tokens_input: number;
  tokens_output: number;
  tokens_total: number;
  turns: number;
  updated_at: string;
}

export interface ProvisioningEvent {
  id: number;
  customer_id: string;
  action: string;
  details: string | null;
  platform: string;
  created_at: string;
}

export interface CreateCustomerInput {
  id: string;
  telegram_chat_id: string;
  agent_id: string;
  site_url: string;
  email?: string;
  plan?: Plan;
  status?: CustomerStatus;
  platform?: string;
}

export interface UpdateCustomerInput {
  site_url?: string;
  email?: string;
  plan?: Plan;
  status?: CustomerStatus;
  audit_cron_id?: string | null;
  platform?: string;
  ls_customer_id?: string | null;
  ls_subscription_id?: string | null;
  gsc_property?: string | null;
  ga4_property?: string | null;
  node_id?: string;
  provisioned_at?: string | null;
  cancelled_at?: string | null;
}

// ─── Customer CRUD ──────────────────────────────────────────────

export function createCustomer(
  db: Database,
  input: CreateCustomerInput,
): Customer {
  const stmt = db.prepare(`
    INSERT INTO customers (id, telegram_chat_id, agent_id, site_url, email, plan, status, platform)
    VALUES ($id, $telegram_chat_id, $agent_id, $site_url, $email, $plan, $status, $platform)
  `);

  stmt.run({
    $id: input.id,
    $telegram_chat_id: input.telegram_chat_id,
    $agent_id: input.agent_id,
    $site_url: input.site_url,
    $email: input.email ?? null,
    $plan: input.plan ?? "starter",
    $status: input.status ?? "pending",
    $platform: input.platform ?? "unknown",
  });

  const customer = getCustomerById(db, input.id);
  if (!customer) {
    throw new Error(`Failed to create customer ${input.id}`);
  }
  return customer;
}

export function getCustomerById(
  db: Database,
  id: string,
): Customer | null {
  const stmt = db.prepare("SELECT * FROM customers WHERE id = ?");
  return (stmt.get(id) as Customer | undefined) ?? null;
}

export function getCustomerByChatId(
  db: Database,
  chatId: string,
): Customer | null {
  const stmt = db.prepare(
    "SELECT * FROM customers WHERE telegram_chat_id = ?",
  );
  return (stmt.get(chatId) as Customer | undefined) ?? null;
}

export function getCustomerByAgentId(
  db: Database,
  agentId: string,
): Customer | null {
  const stmt = db.prepare("SELECT * FROM customers WHERE agent_id = ?");
  return (stmt.get(agentId) as Customer | undefined) ?? null;
}

export function getCustomerByLsCustomerId(
  db: Database,
  lsCustomerId: string,
): Customer | null {
  const stmt = db.prepare("SELECT * FROM customers WHERE ls_customer_id = ?");
  return (stmt.get(lsCustomerId) as Customer | undefined) ?? null;
}

export function updateCustomer(
  db: Database,
  id: string,
  updates: UpdateCustomerInput,
): Customer {
  const fields: string[] = [];
  const values: Record<string, unknown> = { $id: id };

  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) {
      fields.push(`${key} = $${key}`);
      values[`$${key}`] = value;
    }
  }

  if (fields.length === 0) {
    const existing = getCustomerById(db, id);
    if (!existing) throw new Error(`Customer ${id} not found`);
    return existing;
  }

  fields.push("updated_at = datetime('now')");

  const sql = `UPDATE customers SET ${fields.join(", ")} WHERE id = $id`;
  const stmt = db.prepare(sql);
  const result = stmt.run(values as any);

  if (result.changes === 0) {
    throw new Error(`Customer ${id} not found`);
  }

  const customer = getCustomerById(db, id);
  if (!customer) throw new Error(`Customer ${id} disappeared after update`);
  return customer;
}

export function deleteCustomer(db: Database, id: string): boolean {
  const stmt = db.prepare("DELETE FROM customers WHERE id = ?");
  const result = stmt.run(id);
  return result.changes > 0;
}

export function listCustomers(
  db: Database,
  filters?: { status?: CustomerStatus; plan?: Plan; platform?: string },
): Customer[] {
  let sql = "SELECT * FROM customers";
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters?.status) {
    conditions.push("status = ?");
    params.push(filters.status);
  }
  if (filters?.plan) {
    conditions.push("plan = ?");
    params.push(filters.plan);
  }
  if (filters?.platform) {
    conditions.push("platform = ?");
    params.push(filters.platform);
  }

  if (conditions.length > 0) {
    sql += " WHERE " + conditions.join(" AND ");
  }

  sql += " ORDER BY created_at DESC";
  const stmt = db.prepare(sql);
  return stmt.all(...(params as any[])) as Customer[];
}

export function countCustomers(
  db: Database,
  filters?: { status?: CustomerStatus },
): number {
  let sql = "SELECT COUNT(*) as count FROM customers";
  const params: any[] = [];

  if (filters?.status) {
    sql += " WHERE status = ?";
    params.push(filters.status);
  }

  const stmt = db.prepare(sql);
  const result = stmt.get(...params) as { count: number } | undefined;
  return result?.count ?? 0;
}

// ─── Audit History ──────────────────────────────────────────────

export interface CreateAuditInput {
  customer_id: string;
  health_score?: number;
  previous_score?: number;
  issues_found?: number;
  critical_issues?: number;
  report_path?: string;
  tokens_used?: number;
  duration_ms?: number;
  source?: string;
  status?: string;
}

export function createAuditRecord(
  db: Database,
  input: CreateAuditInput,
): number {
  const stmt = db.prepare(`
    INSERT INTO audit_history (customer_id, health_score, previous_score, issues_found, critical_issues, report_path, tokens_used, duration_ms, source, status)
    VALUES ($customer_id, $health_score, $previous_score, $issues_found, $critical_issues, $report_path, $tokens_used, $duration_ms, $source, $status)
  `);

  const result = stmt.run({
    $customer_id: input.customer_id,
    $health_score: input.health_score ?? null,
    $previous_score: input.previous_score ?? null,
    $issues_found: input.issues_found ?? null,
    $critical_issues: input.critical_issues ?? null,
    $report_path: input.report_path ?? null,
    $tokens_used: input.tokens_used ?? null,
    $duration_ms: input.duration_ms ?? null,
    $source: input.source ?? "cron",
    $status: input.status ?? "completed",
  });

  return Number(result.lastInsertRowid);
}

export function getAuditHistory(
  db: Database,
  customerId: string,
  limit = 30,
): AuditRecord[] {
  const stmt = db.prepare(
    "SELECT * FROM audit_history WHERE customer_id = ? ORDER BY run_at DESC LIMIT ?",
  );
  return stmt.all(customerId, limit) as AuditRecord[];
}

// ─── Usage Log ──────────────────────────────────────────────────

export interface UpsertUsageInput {
  customer_id: string;
  date: string;
  tokens_input?: number;
  tokens_output?: number;
  tokens_total?: number;
  turns?: number;
}

export function upsertUsage(
  db: Database,
  input: UpsertUsageInput,
): void {
  const stmt = db.prepare(`
    INSERT INTO usage_log (customer_id, date, tokens_input, tokens_output, tokens_total, turns)
    VALUES ($customer_id, $date, $tokens_input, $tokens_output, $tokens_total, $turns)
    ON CONFLICT(customer_id, date) DO UPDATE SET
      tokens_input = tokens_input + $tokens_input,
      tokens_output = tokens_output + $tokens_output,
      tokens_total = tokens_total + $tokens_total,
      turns = turns + $turns,
      updated_at = datetime('now')
  `);

  stmt.run({
    $customer_id: input.customer_id,
    $date: input.date,
    $tokens_input: input.tokens_input ?? 0,
    $tokens_output: input.tokens_output ?? 0,
    $tokens_total: input.tokens_total ?? 0,
    $turns: input.turns ?? 0,
  });
}

export function getUsage(
  db: Database,
  customerId: string,
  date: string,
): UsageRecord | null {
  const stmt = db.prepare(
    "SELECT * FROM usage_log WHERE customer_id = ? AND date = ?",
  );
  return (stmt.get(customerId, date) as UsageRecord | undefined) ?? null;
}

export function getUsageHistory(
  db: Database,
  customerId: string,
  limit = 30,
): UsageRecord[] {
  const stmt = db.prepare(
    "SELECT * FROM usage_log WHERE customer_id = ? ORDER BY date DESC LIMIT ?",
  );
  return stmt.all(customerId, limit) as UsageRecord[];
}

// ─── Provisioning Log ───────────────────────────────────────────

export function logProvisioningEvent(
  db: Database,
  customerId: string,
  action: string,
  details?: Record<string, unknown>,
  platform?: string,
): void {
  const stmt = db.prepare(`
    INSERT INTO provisioning_log (customer_id, action, details, platform)
    VALUES (?, ?, ?, ?)
  `);

  stmt.run(customerId, action, details ? JSON.stringify(details) : null, platform ?? "unknown");
}

export function getProvisioningLog(
  db: Database,
  customerId: string,
): ProvisioningEvent[] {
  const stmt = db.prepare(
    "SELECT * FROM provisioning_log WHERE customer_id = ? ORDER BY id DESC",
  );
  return stmt.all(customerId) as ProvisioningEvent[];
}

// ─── Events ─────────────────────────────────────────────────────

export function logEvent(
  db: Database,
  customerId: string,
  eventType: string,
  eventData?: Record<string, unknown>,
): void {
  const stmt = db.prepare(`
    INSERT INTO events (customer_id, event_type, event_data)
    VALUES (?, ?, ?)
  `);

  stmt.run(customerId, eventType, eventData ? JSON.stringify(eventData) : null);
}

// ─── Deployment Tracking ────────────────────────────────────────

export interface Deployment {
  id: string;
  server_id: number;
  server_name: string;
  state: string;
  created_at: string;
  updated_at: string;
  timeout_at: string;
  bot_name: string | null;
  site_url: string | null;
  platform: string;
}

export interface CreateDeploymentInput {
  id: string;
  serverId: number;
  serverName: string;
  state?: string;
  timeoutAt: string;
  botName?: string;
  siteUrl?: string;
  platform?: string;
}

export function insertDeployment(
  db: Database,
  input: CreateDeploymentInput,
): Deployment {
  const stmt = db.prepare(`
    INSERT INTO deployments (id, server_id, server_name, state, timeout_at, bot_name, site_url, platform)
    VALUES ($id, $server_id, $server_name, $state, $timeout_at, $bot_name, $site_url, $platform)
  `);

  stmt.run({
    $id: input.id,
    $server_id: input.serverId,
    $server_name: input.serverName,
    $state: input.state ?? 'creating',
    $timeout_at: input.timeoutAt,
    $bot_name: input.botName ?? null,
    $site_url: input.siteUrl ?? null,
    $platform: input.platform ?? "unknown",
  });

  const deployment = getDeploymentById(db, input.id);
  if (!deployment) {
    throw new Error(`Failed to create deployment ${input.id}`);
  }
  return deployment;
}

export function updateDeploymentState(
  db: Database,
  id: string,
  state: string,
): Deployment {
  const stmt = db.prepare(`
    UPDATE deployments SET state = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  
  const result = stmt.run(state, id);
  if (result.changes === 0) {
    throw new Error(`Deployment ${id} not found`);
  }

  const deployment = getDeploymentById(db, id);
  if (!deployment) throw new Error(`Deployment ${id} disappeared after update`);
  return deployment;
}

export function getDeploymentByServerId(
  db: Database,
  serverId: number,
): Deployment | null {
  const stmt = db.prepare("SELECT * FROM deployments WHERE server_id = ?");
  return (stmt.get(serverId) as Deployment | undefined) ?? null;
}

export function getDeploymentById(
  db: Database,
  id: string,
): Deployment | null {
  const stmt = db.prepare("SELECT * FROM deployments WHERE id = ?");
  return (stmt.get(id) as Deployment | undefined) ?? null;
}

export function listStaleDeployments(
  db: Database,
): Deployment[] {
  const stmt = db.prepare(`
    SELECT * FROM deployments
    WHERE state IN ('creating', 'initializing')
      AND timeout_at < datetime('now')
      AND updated_at < datetime('now', '-30 seconds')
    ORDER BY created_at ASC
  `);
  return stmt.all() as Deployment[];
}

export function listDeploymentsByState(
  db: Database,
  ...states: string[]
): Deployment[] {
  if (states.length === 0) return [];
  
  const placeholders = states.map(() => '?').join(',');
  const stmt = db.prepare(`
    SELECT * FROM deployments
    WHERE state IN (${placeholders})
    ORDER BY created_at DESC
  `);
  return stmt.all(...states) as Deployment[];
}

// ─── Webhook Idempotency ────────────────────────────────────────

export interface ProcessedEvent {
  event_id: string;
  event_name: string;
  processed_at: string;
  result: string | null;
}

/**
 * Check if a webhook event has already been processed.
 * Used for idempotency — prevents double-processing LS webhooks.
 */
export function isEventProcessed(
  db: Database,
  eventId: string,
): boolean {
  const stmt = db.prepare("SELECT 1 FROM processed_events WHERE event_id = ?");
  const result = stmt.get(eventId);
  return result !== undefined;
}

/**
 * Record a webhook event as processed.
 * Call this AFTER successfully processing the event.
 */
export function recordEventProcessed(
  db: Database,
  eventId: string,
  eventName: string,
  result?: string,
): void {
  const stmt = db.prepare(`
    INSERT INTO processed_events (event_id, event_name, result)
    VALUES (?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      result = COALESCE(excluded.result, processed_events.result)
  `);
  
  stmt.run(eventId, eventName, result ?? null);
}

/**
 * Get recent processed events for debugging.
 */
export function getRecentProcessedEvents(
  db: Database,
  limit = 100,
): ProcessedEvent[] {
  const stmt = db.prepare(`
    SELECT * FROM processed_events 
    ORDER BY processed_at DESC 
    LIMIT ?
  `);
  return stmt.all(limit) as ProcessedEvent[];
}
