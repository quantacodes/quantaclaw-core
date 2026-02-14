/**
 * Database connection manager for SEO Agent SaaS.
 *
 * Uses bun:sqlite (native Bun SQLite) with WAL mode.
 * Singleton pattern — one connection per process.
 */

import { Database } from "bun:sqlite";
import { readFileSync } from "fs";
import { join } from "path";

const DEFAULT_DB_PATH = join(
  import.meta.dir,
  "..",
  "..",
  "data",
  "seo-agent.db",
);

let _db: Database | null = null;

/**
 * Get or create the database connection.
 * Uses WAL mode, busy_timeout=5000, foreign keys enabled.
 */
export function getDb(dbPath?: string): Database {
  if (_db) return _db;

  const path = dbPath ?? process.env["SEO_SAAS_DB_PATH"] ?? DEFAULT_DB_PATH;

  _db = new Database(path);

  // Performance + safety pragmas
  _db.run("PRAGMA journal_mode = WAL");
  _db.run("PRAGMA busy_timeout = 5000");
  _db.run("PRAGMA synchronous = NORMAL");
  _db.run("PRAGMA cache_size = -65536"); // 64MB
  _db.run("PRAGMA foreign_keys = ON");

  return _db;
}

/**
 * Initialize the database schema from schema.sql.
 * Safe to call multiple times (uses IF NOT EXISTS).
 */
export function initializeDb(db: Database): void {
  const schemaPath = join(import.meta.dir, "schema.sql");
  const schema = readFileSync(schemaPath, "utf-8");

  // bun:sqlite's run() can handle multiple statements
  db.exec(schema);
}

/**
 * Create a fresh database connection for testing.
 * Uses in-memory or temp file. Does NOT use the singleton.
 */
export function createTestDb(): Database {
  const db = new Database(":memory:");

  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");

  initializeDb(db);
  return db;
}

/**
 * Close the database connection and reset the singleton.
 */
export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
