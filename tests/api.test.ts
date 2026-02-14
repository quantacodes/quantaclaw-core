/**
 * API route tests.
 * Tests the Hono server routes with in-memory SQLite.
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Hono } from "hono";
import { Database } from "bun:sqlite";
import {
  createCustomer,
  getCustomerById,
  updateCustomer,
  listCustomers,
  countCustomers,
  getAuditHistory,
  getUsageHistory,
  logProvisioningEvent,
  logEvent,
  type Plan,
  type CustomerStatus,
} from "../src/db/queries.js";
import { initializeDb } from "../src/db/db.js";
import { apiKeyAuth } from "../src/api/middleware/auth.js";

// ─── Test App Setup ──────────────────────────────────────────────

const API_KEY = "test-api-key";
process.env["SEO_SAAS_API_KEY"] = API_KEY;

let db: Database;

function createApp() {
  db = new Database(":memory:");
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  initializeDb(db);

  const app = new Hono();

  // Health
  app.get("/health", (c) => {
    const count = countCustomers(db, { status: "active" });
    return c.json({ status: "ok", customers: count });
  });

  // Protected routes
  const api = new Hono();
  api.use("*", apiKeyAuth);

  api.get("/customers", (c) => {
    const status = c.req.query("status") as CustomerStatus | undefined;
    const plan = c.req.query("plan") as Plan | undefined;
    const customers = listCustomers(db, { status, plan });
    return c.json({ customers, total: customers.length });
  });

  api.get("/customers/:id", (c) => {
    const customer = getCustomerById(db, c.req.param("id"));
    if (!customer) return c.json({ error: "Not found" }, 404);
    return c.json({ customer });
  });

  api.get("/customers/:id/usage", (c) => {
    const id = c.req.param("id");
    const customer = getCustomerById(db, id);
    if (!customer) return c.json({ error: "Not found" }, 404);
    const usage = getUsageHistory(db, id, 30);
    const audits = getAuditHistory(db, id, 30);
    return c.json({ customer_id: id, usage, audits });
  });

  api.get("/lookup/chat/:chatId", (c) => {
    const chatId = c.req.param("chatId");
    const customers = listCustomers(db);
    const customer = customers.find((cu) => cu.telegram_chat_id === chatId);
    if (!customer) return c.json({ found: false });
    return c.json({ found: true, customer });
  });

  app.route("/api", api);
  return app;
}

function authHeaders() {
  return { Authorization: `Bearer ${API_KEY}` };
}

// ─── Health ──────────────────────────────────────────────────────

describe("Health", () => {
  test("GET /health returns ok", async () => {
    const app = createApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("ok");
    expect(body.customers).toBe(0);
  });

  test("GET /health counts active customers", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "a1",
      telegram_chat_id: "111",
      agent_id: "cust-a1",
      site_url: "a.com",
      status: "active",
    });
    createCustomer(db, {
      id: "a2",
      telegram_chat_id: "222",
      agent_id: "cust-a2",
      site_url: "b.com",
      status: "cancelled",
    });

    const res = await app.request("/health");
    const body = (await res.json()) as any;
    expect(body.customers).toBe(1);
  });
});

// ─── Auth ────────────────────────────────────────────────────────

describe("Auth", () => {
  test("rejects missing auth header", async () => {
    const app = createApp();
    const res = await app.request("/api/customers");
    expect(res.status).toBe(401);
  });

  test("rejects invalid API key", async () => {
    const app = createApp();
    const res = await app.request("/api/customers", {
      headers: { Authorization: "Bearer wrong-key" },
    });
    expect(res.status).toBe(403);
  });

  test("accepts valid API key", async () => {
    const app = createApp();
    const res = await app.request("/api/customers", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
  });
});

// ─── Customers ───────────────────────────────────────────────────

describe("Customers", () => {
  test("GET /api/customers returns empty list", async () => {
    const app = createApp();
    const res = await app.request("/api/customers", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.total).toBe(0);
    expect(body.customers).toEqual([]);
  });

  test("GET /api/customers returns customers", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "c1",
      telegram_chat_id: "111",
      agent_id: "cust-c1",
      site_url: "example.com",
    });

    const res = await app.request("/api/customers", {
      headers: authHeaders(),
    });
    const body = (await res.json()) as any;
    expect(body.total).toBe(1);
    expect(body.customers[0].site_url).toBe("example.com");
  });

  test("GET /api/customers filters by status", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "c1",
      telegram_chat_id: "111",
      agent_id: "cust-c1",
      site_url: "a.com",
      status: "active",
    });
    createCustomer(db, {
      id: "c2",
      telegram_chat_id: "222",
      agent_id: "cust-c2",
      site_url: "b.com",
      status: "cancelled",
    });

    const res = await app.request("/api/customers?status=active", {
      headers: authHeaders(),
    });
    const body = (await res.json()) as any;
    expect(body.total).toBe(1);
    expect(body.customers[0].id).toBe("c1");
  });

  test("GET /api/customers/:id returns customer", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "c1",
      telegram_chat_id: "111",
      agent_id: "cust-c1",
      site_url: "example.com",
    });

    const res = await app.request("/api/customers/c1", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.customer.id).toBe("c1");
  });

  test("GET /api/customers/:id returns 404 for missing", async () => {
    const app = createApp();
    const res = await app.request("/api/customers/nonexistent", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(404);
  });

  test("GET /api/customers/:id/usage returns empty usage", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "c1",
      telegram_chat_id: "111",
      agent_id: "cust-c1",
      site_url: "example.com",
    });

    const res = await app.request("/api/customers/c1/usage", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.customer_id).toBe("c1");
    expect(body.usage).toEqual([]);
    expect(body.audits).toEqual([]);
  });
});

// ─── Lookup ──────────────────────────────────────────────────────

describe("Lookup", () => {
  test("GET /api/lookup/chat/:chatId returns found=false for unknown", async () => {
    const app = createApp();
    const res = await app.request("/api/lookup/chat/unknown123", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.found).toBe(false);
  });

  test("GET /api/lookup/chat/:chatId returns customer", async () => {
    const app = createApp();
    createCustomer(db, {
      id: "c1",
      telegram_chat_id: "999888",
      agent_id: "cust-c1",
      site_url: "example.com",
    });

    const res = await app.request("/api/lookup/chat/999888", {
      headers: authHeaders(),
    });
    const body = (await res.json()) as any;
    expect(body.found).toBe(true);
    expect(body.customer.id).toBe("c1");
  });
});
