/**
 * D1 Database Client for Cloudflare Workers
 * 
 * Provides async query interface with proper error handling.
 * 
 * NOTE: D1 batch() provides atomic execution but has limitations:
 * - All statements succeed or all fail (atomic)
 * - No partial rollback within a batch
 * - For true transactions with SAVEPOINT/ROLLBACK, use multiple calls
 * 
 * @see https://developers.cloudflare.com/d1/build-with-d1/d1-client-api/
 */

import type { D1Database, D1Result } from '@cloudflare/workers-types';

/**
 * D1 Transaction Limitations:
 * 
 * 1. **batch() is atomic but not a true transaction**
 *    - All statements either succeed or fail together
 *    - No partial rollback capability
 *    - Cannot use ROLLBACK to undo previous statements in the batch
 * 
 * 2. **Workarounds for complex transactions:**
 *    - Use application-level compensating transactions
 *    - Store intent first, then execute, then confirm
 *    - Use state machines for multi-step operations
 * 
 * 3. **Best practices:**
 *    - Keep batches small and focused
 *    - Validate before executing
 *    - Use idempotent operations where possible
 *    - Implement rollback logic at application level
 */

/**
 * Execute a query and return all results
 */
export async function query<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  params?: unknown[]
): Promise<T[]> {
  const stmt = db.prepare(sql);
  const result = await (params ? stmt.bind(...params).all<T>() : stmt.all<T>());
  return result.results || [];
}

/**
 * Execute a query and return the first result (or null)
 */
export async function queryOne<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  params?: unknown[]
): Promise<T | null> {
  const stmt = db.prepare(sql);
  const result = await (params ? stmt.bind(...params).first<T>() : stmt.first<T>());
  return result || null;
}

/**
 * Execute a mutation query (INSERT, UPDATE, DELETE)
 * Returns number of rows affected
 */
export async function execute(
  db: D1Database,
  sql: string,
  params?: unknown[]
): Promise<number> {
  const stmt = db.prepare(sql);
  const result = await (params ? stmt.bind(...params).run() : stmt.run());
  return result.meta?.rows_written ?? 0;
}

/**
 * Execute multiple queries in a batch (atomic)
 * 
 * WARNING: This is atomic (all succeed or all fail) but does NOT support
 * partial rollback within the batch. Use with caution for complex transactions.
 */
export async function batch<T = unknown>(
  db: D1Database,
  queries: Array<{ sql: string; params?: unknown[] }>
): Promise<D1Result<T>[]> {
  const statements = queries.map(q => 
    db.prepare(q.sql).bind(...(q.params || []))
  );
  return db.batch<T>(statements);
}

/**
 * Execute queries in a transaction
 * 
 * NOTE: D1 batch() is used here. See limitations above.
 * For true transactions, consider using multiple calls with application-level
 * compensation logic.
 */
export async function transaction<T = unknown>(
  db: D1Database,
  queries: Array<{ sql: string; params?: unknown[] }>
): Promise<D1Result<T>[]> {
  return batch(db, queries);
}

/**
 * Helper for INSERT queries that returns the ID of the new row
 */
export async function insert(
  db: D1Database,
  sql: string,
  params?: unknown[]
): Promise<number> {
  const stmt = db.prepare(sql);
  await (params ? stmt.bind(...params).run() : stmt.run());
  
  // Get the last insert ID
  const idResult = await db.prepare('SELECT last_insert_rowid() as id').first<{ id: number }>();
  return idResult?.id ?? 0;
}

/**
 * Check if a table exists
 */
export async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const result = await queryOne<{ count: number }>(
    db,
    "SELECT COUNT(*) as count FROM sqlite_master WHERE type='table' AND name=?",
    [name]
  );
  return result?.count === 1;
}

/**
 * Get migration status
 */
export async function getMigrationStatus(
  db: D1Database
): Promise<{ name: string; applied_at: string }[]> {
  const hasMigrationsTable = await tableExists(db, '_migrations');
  if (!hasMigrationsTable) {
    return [];
  }
  
  return query<{ name: string; applied_at: string }>(
    db,
    'SELECT name, applied_at FROM _migrations ORDER BY applied_at'
  );
}

/**
 * Apply a migration
 */
export async function applyMigration(
  db: D1Database,
  name: string,
  sql: string
): Promise<void> {
  await batch(db, [
    { sql },
    {
      sql: 'INSERT INTO _migrations (name) VALUES (?)',
      params: [name],
    },
  ]);
}

/**
 * Create migrations table if it doesn't exist
 */
export async function ensureMigrationsTable(db: D1Database): Promise<void> {
  await execute(db, `
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
}
