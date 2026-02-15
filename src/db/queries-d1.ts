/**
 * Typed CRUD operations for the SEO Agent SaaS database (D1 version).
 *
 * Uses Cloudflare D1 (async SQLite).
 * All functions accept D1Database as first parameter.
 */

import type { D1Database } from '@cloudflare/workers-types';
import { query, queryOne, execute } from './d1.js';

// ─── Types ───────────────────────────────────────────────────────

export type CustomerStatus =
  | 'pending'
  | 'provisioning'
  | 'active'
  | 'suspended'
  | 'cancelled';

export interface Customer {
  id: string;
  telegram_chat_id: string;
  agent_id: string;
  site_url: string;
  email: string | null;
  plan: string;  // Free-form plan name (e.g., 'growth', 'pro', 'agency')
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
  site_url?: string;  // Optional - core doesn't care
  email?: string;
  plan: string;
  status?: CustomerStatus;
  platform?: string;
}

export interface UpdateCustomerInput {
  site_url?: string;
  email?: string;
  plan?: string;  // Any plan name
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

export async function createCustomer(
  db: D1Database,
  input: CreateCustomerInput
): Promise<Customer> {
  await execute(
    db,
    `INSERT INTO customers (id, telegram_chat_id, agent_id, site_url, email, plan, status, platform)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.telegram_chat_id,
      input.agent_id,
      input.site_url ?? '',
      input.email ?? null,
      input.plan,
      input.status ?? 'pending',
      input.platform ?? 'unknown',
    ]
  );

  const customer = await getCustomerById(db, input.id);
  if (!customer) {
    throw new Error(`Failed to create customer ${input.id}`);
  }
  return customer;
}

export async function getCustomerById(
  db: D1Database,
  id: string
): Promise<Customer | null> {
  return queryOne<Customer>(
    db,
    'SELECT * FROM customers WHERE id = ?',
    [id]
  );
}

export async function getCustomerByChatId(
  db: D1Database,
  chatId: string
): Promise<Customer | null> {
  return queryOne<Customer>(
    db,
    'SELECT * FROM customers WHERE telegram_chat_id = ?',
    [chatId]
  );
}

export async function getCustomerByAgentId(
  db: D1Database,
  agentId: string
): Promise<Customer | null> {
  return queryOne<Customer>(
    db,
    'SELECT * FROM customers WHERE agent_id = ?',
    [agentId]
  );
}

export async function getCustomerByLsCustomerId(
  db: D1Database,
  lsCustomerId: string
): Promise<Customer | null> {
  return queryOne<Customer>(
    db,
    'SELECT * FROM customers WHERE ls_customer_id = ?',
    [lsCustomerId]
  );
}

// Whitelist of allowed columns for updates
const ALLOWED_CUSTOMER_COLUMNS = [
  'site_url', 'email', 'plan', 'status', 'audit_cron_id', 'platform',
  'ls_customer_id', 'ls_subscription_id', 'gsc_property', 'ga4_property',
  'node_id', 'provisioned_at', 'cancelled_at'
] as const;

export async function updateCustomer(
  db: D1Database,
  id: string,
  input: UpdateCustomerInput
): Promise<Customer> {
  const sets: string[] = [];
  const values: unknown[] = [];

  for (const [key, value] of Object.entries(input)) {
    if (ALLOWED_CUSTOMER_COLUMNS.includes(key as any) && value !== undefined) {
      sets.push(`${key} = ?`);
      values.push(value);
    }
  }

  if (sets.length === 0) {
    const existing = await getCustomerById(db, id);
    if (!existing) throw new Error(`Customer ${id} not found`);
    return existing;
  }

  sets.push('updated_at = datetime("now")');
  values.push(id);

  await execute(
    db,
    `UPDATE customers SET ${sets.join(', ')} WHERE id = ?`,
    values
  );

  const customer = await getCustomerById(db, id);
  if (!customer) throw new Error(`Customer ${id} not found after update`);
  return customer;
}

export async function deleteCustomer(
  db: D1Database,
  id: string
): Promise<boolean> {
  const result = await execute(
    db,
    'DELETE FROM customers WHERE id = ?',
    [id]
  );
  return result > 0;
}

export async function listCustomers(
  db: D1Database,
  filters?: {
    status?: CustomerStatus;
    plan?: string;  // Any plan name
    platform?: string;
  }
): Promise<Customer[]> {
  let sql = 'SELECT * FROM customers WHERE 1=1';
  const params: unknown[] = [];

  if (filters?.status) {
    sql += ' AND status = ?';
    params.push(filters.status);
  }
  if (filters?.plan) {
    sql += ' AND plan = ?';
    params.push(filters.plan);
  }
  if (filters?.platform) {
    sql += ' AND platform = ?';
    params.push(filters.platform);
  }

  sql += ' ORDER BY created_at DESC';
  return query<Customer>(db, sql, params);
}

export async function countCustomers(
  db: D1Database,
  filters?: {
    status?: CustomerStatus;
    plan?: string;
  }
): Promise<number> {
  let sql = 'SELECT COUNT(*) as count FROM customers WHERE 1=1';
  const params: unknown[] = [];

  if (filters?.status) {
    sql += ' AND status = ?';
    params.push(filters.status);
  }
  if (filters?.plan) {
    sql += ' AND plan = ?';
    params.push(filters.plan);
  }

  const result = await queryOne<{ count: number }>(db, sql, params);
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

export async function createAuditRecord(
  db: D1Database,
  input: CreateAuditInput
): Promise<number> {
  await execute(
    db,
    `INSERT INTO audit_history (customer_id, health_score, previous_score, issues_found, critical_issues, report_path, tokens_used, duration_ms, source, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.customer_id,
      input.health_score ?? null,
      input.previous_score ?? null,
      input.issues_found ?? null,
      input.critical_issues ?? null,
      input.report_path ?? null,
      input.tokens_used ?? null,
      input.duration_ms ?? null,
      input.source ?? 'cron',
      input.status ?? 'completed',
    ]
  );
  
  const result = await queryOne<{ id: number }>(
    db,
    'SELECT last_insert_rowid() as id'
  );
  return result?.id ?? 0;
}

export async function getAuditHistory(
  db: D1Database,
  customerId: string,
  limit = 30
): Promise<AuditRecord[]> {
  return query<AuditRecord>(
    db,
    'SELECT * FROM audit_history WHERE customer_id = ? ORDER BY run_at DESC LIMIT ?',
    [customerId, limit]
  );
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

export async function upsertUsage(
  db: D1Database,
  input: UpsertUsageInput
): Promise<void> {
  await execute(
    db,
    `INSERT INTO usage_log (customer_id, date, tokens_input, tokens_output, tokens_total, turns)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(customer_id, date) DO UPDATE SET
       tokens_input = tokens_input + excluded.tokens_input,
       tokens_output = tokens_output + excluded.tokens_output,
       tokens_total = tokens_total + excluded.tokens_total,
       turns = turns + excluded.turns,
       updated_at = datetime('now')`,
    [
      input.customer_id,
      input.date,
      input.tokens_input ?? 0,
      input.tokens_output ?? 0,
      input.tokens_total ?? 0,
      input.turns ?? 0,
    ]
  );
}

// ─── Provisioning Log ───────────────────────────────────────────

export async function logProvisioningEvent(
  db: D1Database,
  customerId: string,
  action: string,
  details?: Record<string, unknown>,
  platform?: string
): Promise<void> {
  await execute(
    db,
    'INSERT INTO provisioning_log (customer_id, action, details, platform) VALUES (?, ?, ?, ?)',
    [customerId, action, details ? JSON.stringify(details) : null, platform ?? 'unknown']
  );
}

// ─── Events ─────────────────────────────────────────────────────

export async function logEvent(
  db: D1Database,
  customerId: string,
  eventType: string,
  eventData?: Record<string, unknown>
): Promise<void> {
  await execute(
    db,
    'INSERT INTO events (customer_id, event_type, event_data) VALUES (?, ?, ?)',
    [customerId, eventType, eventData ? JSON.stringify(eventData) : null]
  );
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

export async function insertDeployment(
  db: D1Database,
  input: CreateDeploymentInput
): Promise<Deployment> {
  await execute(
    db,
    `INSERT INTO deployments (id, server_id, server_name, state, timeout_at, bot_name, site_url, platform)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.serverId,
      input.serverName,
      input.state ?? 'creating',
      input.timeoutAt,
      input.botName ?? null,
      input.siteUrl ?? null,
      input.platform ?? 'unknown',
    ]
  );

  const deployment = await getDeploymentById(db, input.id);
  if (!deployment) throw new Error(`Failed to create deployment ${input.id}`);
  return deployment;
}

export async function updateDeploymentState(
  db: D1Database,
  id: string,
  state: string
): Promise<Deployment> {
  await execute(
    db,
    'UPDATE deployments SET state = ?, updated_at = datetime("now") WHERE id = ?',
    [state, id]
  );

  const deployment = await getDeploymentById(db, id);
  if (!deployment) throw new Error(`Deployment ${id} not found after update`);
  return deployment;
}

export async function getDeploymentById(
  db: D1Database,
  id: string
): Promise<Deployment | null> {
  return queryOne<Deployment>(
    db,
    'SELECT * FROM deployments WHERE id = ?',
    [id]
  );
}

export async function getDeploymentByServerId(
  db: D1Database,
  serverId: number
): Promise<Deployment | null> {
  return queryOne<Deployment>(
    db,
    'SELECT * FROM deployments WHERE server_id = ?',
    [serverId]
  );
}

export async function listStaleDeployments(db: D1Database): Promise<Deployment[]> {
  return query<Deployment>(db, `
    SELECT * FROM deployments
    WHERE state IN ('creating', 'initializing')
      AND timeout_at < datetime('now')
      AND updated_at < datetime('now', '-30 seconds')
    ORDER BY created_at ASC
  `);
}

export async function listDeploymentsByState(
  db: D1Database,
  ...states: string[]
): Promise<Deployment[]> {
  if (states.length === 0) return [];
  
  const placeholders = states.map(() => '?').join(',');
  return query<Deployment>(
    db,
    `SELECT * FROM deployments WHERE state IN (${placeholders}) ORDER BY created_at DESC`,
    states
  );
}

// ─── Webhook Idempotency ────────────────────────────────────────

export interface ProcessedEvent {
  event_id: string;
  event_name: string;
  processed_at: string;
  result: string | null;
}

export async function isEventProcessed(
  db: D1Database,
  eventId: string
): Promise<boolean> {
  const result = await queryOne(
    db,
    'SELECT 1 FROM processed_events WHERE event_id = ?',
    [eventId]
  );
  return result !== null;
}

export async function recordEventProcessed(
  db: D1Database,
  eventId: string,
  eventName: string,
  result?: string
): Promise<void> {
  await execute(
    db,
    `INSERT INTO processed_events (event_id, event_name, result)
     VALUES (?, ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET
       result = COALESCE(excluded.result, processed_events.result)`,
    [eventId, eventName, result ?? null]
  );
}

export async function getRecentProcessedEvents(
  db: D1Database,
  limit = 100
): Promise<ProcessedEvent[]> {
  return query<ProcessedEvent>(db, `
    SELECT * FROM processed_events 
    ORDER BY processed_at DESC 
    LIMIT ?
  `, [limit]);
}
