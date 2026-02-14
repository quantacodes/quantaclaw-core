/**
 * Deployment tracking tests.
 */

import { describe, test, expect, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { createTestDb } from "../src/db/db.js";
import {
  insertDeployment,
  updateDeploymentState,
  getDeploymentById,
  getDeploymentByServerId,
  listStaleDeployments,
  listDeploymentsByState,
  type Deployment,
} from "../src/db/queries.js";

let db: Database;

beforeEach(() => {
  db = createTestDb();
});

// ─── Deployment CRUD Tests ──────────────────────────────────────

describe("Deployment CRUD", () => {
  test("insertDeployment creates and returns deployment", () => {
    const timeoutAt = new Date(Date.now() + 300_000).toISOString();
    const input = {
      id: "test-123",
      serverId: 456,
      serverName: "test-server",
      state: "initializing",
      timeoutAt,
      botName: "Test Bot",
      siteUrl: "test.com",
    };

    const deployment = insertDeployment(db, input);

    expect(deployment.id).toBe("test-123");
    expect(deployment.server_id).toBe(456);
    expect(deployment.server_name).toBe("test-server");
    expect(deployment.state).toBe("initializing");
    expect(deployment.bot_name).toBe("Test Bot");
    expect(deployment.site_url).toBe("test.com");
    expect(deployment.timeout_at).toBe(timeoutAt);
    expect(deployment.created_at).toBeDefined();
    expect(deployment.updated_at).toBeDefined();
  });

  test("insertDeployment defaults to 'creating' state", () => {
    const deployment = insertDeployment(db, {
      id: "test-456",
      serverId: 789,
      serverName: "test-server-2",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    expect(deployment.state).toBe("creating");
    expect(deployment.bot_name).toBe(null);
    expect(deployment.site_url).toBe(null);
  });

  test("updateDeploymentState updates state", () => {
    const deployment = insertDeployment(db, {
      id: "test-789",
      serverId: 101112,
      serverName: "test-server-3",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    const originalState = deployment.state;
    
    const updated = updateDeploymentState(db, "test-789", "deploy_success");
    
    expect(updated.state).toBe("deploy_success");
    expect(updated.state).not.toBe(originalState);
    expect(updated.updated_at).toBeDefined();
  });

  test("updateDeploymentState throws on missing deployment", () => {
    expect(() => {
      updateDeploymentState(db, "missing", "destroyed");
    }).toThrow("Deployment missing not found");
  });

  test("getDeploymentByServerId finds deployment", () => {
    insertDeployment(db, {
      id: "test-server-lookup",
      serverId: 12345,
      serverName: "lookup-test",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    const found = getDeploymentByServerId(db, 12345);
    expect(found?.id).toBe("test-server-lookup");
    expect(found?.server_id).toBe(12345);

    const missing = getDeploymentByServerId(db, 99999);
    expect(missing).toBe(null);
  });

  test("listStaleDeployments finds timed out deployments", () => {
    // Use SQLite datetime format for compatibility
    const pastTime = (db.prepare('SELECT datetime("now", "-10 minutes") as t').get() as any).t as string;
    const futureTime = (db.prepare('SELECT datetime("now", "+5 minutes") as t').get() as any).t as string;

    // Stale deployment (timed out) 
    const staleId = "stale-1";
    insertDeployment(db, {
      id: staleId,
      serverId: 1001,
      serverName: "stale-server-1",
      state: "creating",
      timeoutAt: pastTime,
    });
    
    // Manually update the timestamps to be old enough (more than 30 seconds)
    db.prepare(`
      UPDATE deployments SET 
        created_at = datetime('now', '-10 minutes'),
        updated_at = datetime('now', '-5 minutes')
      WHERE id = ?
    `).run(staleId);

    // Fresh deployment (not timed out yet)
    insertDeployment(db, {
      id: "fresh-1",
      serverId: 1002,
      serverName: "fresh-server-1",
      state: "creating",
      timeoutAt: futureTime,
    });

    // Completed deployment (not stale even if old)
    insertDeployment(db, {
      id: "done-1",
      serverId: 1003,
      serverName: "done-server-1",
      state: "deploy_success",
      timeoutAt: pastTime,
    });

    const stale = listStaleDeployments(db);
    expect(stale).toHaveLength(1);
    expect(stale[0]?.id).toBe("stale-1");
  });

  test("listDeploymentsByState filters correctly", () => {
    insertDeployment(db, {
      id: "creating-1",
      serverId: 2001,
      serverName: "creating-server",
      state: "creating",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    insertDeployment(db, {
      id: "failed-1",
      serverId: 2002,
      serverName: "failed-server",
      state: "deploy_failed",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    insertDeployment(db, {
      id: "success-1",
      serverId: 2003,
      serverName: "success-server",
      state: "deploy_success",
      timeoutAt: new Date(Date.now() + 300_000).toISOString(),
    });

    const inProgress = listDeploymentsByState(db, "creating", "initializing");
    expect(inProgress).toHaveLength(1);
    expect(inProgress[0]?.id).toBe("creating-1");

    const failed = listDeploymentsByState(db, "deploy_failed", "deploy_timeout");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.id).toBe("failed-1");

    const empty = listDeploymentsByState(db);
    expect(empty).toHaveLength(0);
  });
});

// ─── Reaper Tests ───────────────────────────────────────────────

describe("Stale Server Reaper", () => {
  test("reaper identifies stale deployments correctly", () => {
    // Use SQLite datetime format
    const pastTime = (db.prepare('SELECT datetime("now", "-10 minutes") as t').get() as any).t as string;
    const staleId = "reaper-test";
    insertDeployment(db, {
      id: staleId,
      serverId: 3001,
      serverName: "reaper-server",
      state: "creating",
      timeoutAt: pastTime,
    });
    
    // Manually update timestamps to be old enough (more than 30 seconds)
    db.prepare(`
      UPDATE deployments SET 
        created_at = datetime('now', '-10 minutes'),
        updated_at = datetime('now', '-5 minutes')
      WHERE id = ?
    `).run(staleId);
    
    // Test that stale deployments are identified correctly
    const stale = listStaleDeployments(db);
    expect(stale).toHaveLength(1);
    expect(stale[0]?.id).toBe("reaper-test");
    
    // Manually update the state as the reaper would
    updateDeploymentState(db, "reaper-test", "destroyed");
    
    const updated = getDeploymentById(db, "reaper-test");
    expect(updated?.state).toBe("destroyed");
  });

  test("reaper handles already-gone servers gracefully", () => {
    const pastTime = (db.prepare('SELECT datetime("now", "-10 minutes") as t').get() as any).t as string;
    insertDeployment(db, {
      id: "gone-server",
      serverId: 3002,
      serverName: "already-gone",
      state: "initializing",
      timeoutAt: pastTime,
    });

    // Server already gone - just update DB state
    updateDeploymentState(db, "gone-server", "destroyed");
    
    const updated = getDeploymentById(db, "gone-server");
    expect(updated?.state).toBe("destroyed");
  });
});