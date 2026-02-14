/**
 * Database CRUD tests.
 * Uses in-memory SQLite for isolation.
 */

import { describe, test, expect, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { createTestDb } from "../src/db/db.js";
import {
  createCustomer,
  getCustomerById,
  getCustomerByChatId,
  getCustomerByAgentId,
  getCustomerByLsCustomerId,
  updateCustomer,
  deleteCustomer,
  listCustomers,
  countCustomers,
  createAuditRecord,
  getAuditHistory,
  upsertUsage,
  getUsage,
  getUsageHistory,
  logProvisioningEvent,
  getProvisioningLog,
  logEvent,
} from "../src/db/queries.js";

let db: Database;

beforeEach(() => {
  db = createTestDb();
});

// ─── Customer CRUD ──────────────────────────────────────────────

describe("Customer CRUD", () => {
  const sampleInput = {
    id: "abc123",
    telegram_chat_id: "999888777",
    agent_id: "cust-abc123",
    site_url: "example.com",
    email: "test@example.com",
    plan: "starter" as const,
    status: "active" as const,
  };

  test("createCustomer creates and returns a customer", () => {
    const customer = createCustomer(db, sampleInput);

    expect(customer.id).toBe("abc123");
    expect(customer.telegram_chat_id).toBe("999888777");
    expect(customer.agent_id).toBe("cust-abc123");
    expect(customer.site_url).toBe("example.com");
    expect(customer.email).toBe("test@example.com");
    expect(customer.plan).toBe("starter");
    expect(customer.status).toBe("active");
    expect(customer.node_id).toBe("primary");
    expect(customer.created_at).toBeDefined();
  });

  test("createCustomer with defaults", () => {
    const customer = createCustomer(db, {
      id: "def456",
      telegram_chat_id: "111222333",
      agent_id: "cust-def456",
      site_url: "another.com",
    });

    expect(customer.plan).toBe("starter");
    expect(customer.status).toBe("pending");
    expect(customer.email).toBeNull();
  });

  test("createCustomer throws on duplicate id", () => {
    createCustomer(db, sampleInput);
    expect(() => createCustomer(db, sampleInput)).toThrow();
  });

  test("createCustomer throws on duplicate telegram_chat_id", () => {
    createCustomer(db, sampleInput);
    expect(() =>
      createCustomer(db, {
        ...sampleInput,
        id: "different-id",
        agent_id: "cust-different",
      }),
    ).toThrow();
  });

  test("getCustomerById returns customer", () => {
    createCustomer(db, sampleInput);
    const customer = getCustomerById(db, "abc123");
    expect(customer).not.toBeNull();
    expect(customer!.id).toBe("abc123");
  });

  test("getCustomerById returns null for missing", () => {
    const customer = getCustomerById(db, "nonexistent");
    expect(customer).toBeNull();
  });

  test("getCustomerByChatId returns customer", () => {
    createCustomer(db, sampleInput);
    const customer = getCustomerByChatId(db, "999888777");
    expect(customer).not.toBeNull();
    expect(customer!.telegram_chat_id).toBe("999888777");
  });

  test("getCustomerByAgentId returns customer", () => {
    createCustomer(db, sampleInput);
    const customer = getCustomerByAgentId(db, "cust-abc123");
    expect(customer).not.toBeNull();
  });

  test("getCustomerByLsCustomerId returns customer", () => {
    createCustomer(db, sampleInput);
    updateCustomer(db, "abc123", { ls_customer_id: "ls_cust_123" });
    const customer = getCustomerByLsCustomerId(db, "ls_cust_123");
    expect(customer).not.toBeNull();
    expect(customer!.id).toBe("abc123");
  });

  test("updateCustomer updates fields", () => {
    createCustomer(db, sampleInput);

    const updated = updateCustomer(db, "abc123", {
      plan: "pro",
      status: "active",
      ls_customer_id: "ls_cust_123",
    });

    expect(updated.plan).toBe("pro");
    expect(updated.status).toBe("active");
    expect(updated.ls_customer_id).toBe("ls_cust_123");
  });

  test("updateCustomer with no changes returns existing", () => {
    const original = createCustomer(db, sampleInput);
    const same = updateCustomer(db, "abc123", {});
    expect(same.id).toBe(original.id);
  });

  test("updateCustomer throws for missing customer", () => {
    expect(() =>
      updateCustomer(db, "nonexistent", { plan: "pro" }),
    ).toThrow("Customer nonexistent not found");
  });

  test("updateCustomer can set nullable fields to null", () => {
    createCustomer(db, sampleInput);
    updateCustomer(db, "abc123", { ls_customer_id: "ls_123" });
    const updated = updateCustomer(db, "abc123", { ls_customer_id: null });
    expect(updated.ls_customer_id).toBeNull();
  });

  test("deleteCustomer removes the customer", () => {
    createCustomer(db, sampleInput);
    const deleted = deleteCustomer(db, "abc123");
    expect(deleted).toBe(true);
    expect(getCustomerById(db, "abc123")).toBeNull();
  });

  test("deleteCustomer returns false for missing", () => {
    expect(deleteCustomer(db, "nonexistent")).toBe(false);
  });

  test("listCustomers returns all", () => {
    createCustomer(db, sampleInput);
    createCustomer(db, {
      id: "def456",
      telegram_chat_id: "111222333",
      agent_id: "cust-def456",
      site_url: "another.com",
    });

    expect(listCustomers(db).length).toBe(2);
  });

  test("listCustomers filters by status", () => {
    createCustomer(db, { ...sampleInput, status: "active" });
    createCustomer(db, {
      id: "def456",
      telegram_chat_id: "111222333",
      agent_id: "cust-def456",
      site_url: "another.com",
      status: "cancelled",
    });

    const active = listCustomers(db, { status: "active" });
    expect(active.length).toBe(1);
    expect(active[0]!.id).toBe("abc123");
  });

  test("countCustomers counts correctly", () => {
    createCustomer(db, { ...sampleInput, status: "active" });
    createCustomer(db, {
      id: "def456",
      telegram_chat_id: "111222333",
      agent_id: "cust-def456",
      site_url: "another.com",
      status: "cancelled",
    });

    expect(countCustomers(db)).toBe(2);
    expect(countCustomers(db, { status: "active" })).toBe(1);
  });
});

// ─── Audit History ──────────────────────────────────────────────

describe("Audit History", () => {
  beforeEach(() => {
    createCustomer(db, {
      id: "abc123",
      telegram_chat_id: "999888777",
      agent_id: "cust-abc123",
      site_url: "example.com",
    });
  });

  test("createAuditRecord creates a record", () => {
    const id = createAuditRecord(db, {
      customer_id: "abc123",
      health_score: 85,
      issues_found: 12,
      critical_issues: 2,
      report_path: "data/2026-02-14-audit.md",
      tokens_used: 3500,
      duration_ms: 45000,
    });

    expect(id).toBeGreaterThan(0);
  });

  test("getAuditHistory returns records most recent first", () => {
    createAuditRecord(db, { customer_id: "abc123", health_score: 80, source: "cron" });
    createAuditRecord(db, { customer_id: "abc123", health_score: 85, source: "manual" });

    const history = getAuditHistory(db, "abc123");
    expect(history.length).toBe(2);
    expect(history[0]!.source).toBe("manual");
  });

  test("audit records cascade on customer delete", () => {
    createAuditRecord(db, { customer_id: "abc123", health_score: 85 });
    deleteCustomer(db, "abc123");
    expect(getAuditHistory(db, "abc123").length).toBe(0);
  });
});

// ─── Usage Log ──────────────────────────────────────────────────

describe("Usage Log", () => {
  beforeEach(() => {
    createCustomer(db, {
      id: "abc123",
      telegram_chat_id: "999888777",
      agent_id: "cust-abc123",
      site_url: "example.com",
    });
  });

  test("upsertUsage creates new record", () => {
    upsertUsage(db, {
      customer_id: "abc123",
      date: "2026-02-14",
      tokens_total: 1500,
      turns: 3,
    });

    const usage = getUsage(db, "abc123", "2026-02-14");
    expect(usage).not.toBeNull();
    expect(usage!.tokens_total).toBe(1500);
    expect(usage!.turns).toBe(3);
  });

  test("upsertUsage increments existing", () => {
    upsertUsage(db, { customer_id: "abc123", date: "2026-02-14", tokens_total: 1500, turns: 3 });
    upsertUsage(db, { customer_id: "abc123", date: "2026-02-14", tokens_total: 700, turns: 1 });

    const usage = getUsage(db, "abc123", "2026-02-14");
    expect(usage!.tokens_total).toBe(2200);
    expect(usage!.turns).toBe(4);
  });

  test("usage records cascade on customer delete", () => {
    upsertUsage(db, { customer_id: "abc123", date: "2026-02-14", tokens_total: 1500 });
    deleteCustomer(db, "abc123");
    expect(getUsage(db, "abc123", "2026-02-14")).toBeNull();
  });
});

// ─── Provisioning Log ───────────────────────────────────────────

describe("Provisioning Log", () => {
  test("logProvisioningEvent creates event", () => {
    logProvisioningEvent(db, "abc123", "provision", { site_url: "example.com" });

    const events = getProvisioningLog(db, "abc123");
    expect(events.length).toBe(1);
    expect(events[0]!.action).toBe("provision");
    expect(events[0]!.details).toContain("example.com");
  });

  test("multiple events ordered by most recent", () => {
    logProvisioningEvent(db, "abc123", "provision");
    logProvisioningEvent(db, "abc123", "upgrade");
    logProvisioningEvent(db, "abc123", "deprovision");

    const events = getProvisioningLog(db, "abc123");
    expect(events.length).toBe(3);
    expect(events[0]!.action).toBe("deprovision");
  });
});

// ─── Events ─────────────────────────────────────────────────────

describe("Events", () => {
  test("logEvent creates event", () => {
    logEvent(db, "abc123", "billing", { event: "subscription_created" });
    // No crash = success (no getter needed for MVP)
  });
});
