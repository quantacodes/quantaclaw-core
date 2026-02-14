/**
 * File locking for safe concurrent JSON5 file writes.
 *
 * Uses a simple .lock file approach with retries.
 * Good enough for MVP where provisioning is low-volume.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from "fs";
import { dirname } from "path";

const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 200;
const LOCK_STALE_MS = 10000;

/**
 * Read, transform, and write a file atomically with locking.
 */
export async function updateWithLock(
  filePath: string,
  transform: (content: string) => string,
): Promise<void> {
  ensureFileExists(filePath);
  const lockPath = filePath + ".lock";

  // Acquire lock with retries
  let acquired = false;
  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      // Check for stale lock
      if (existsSync(lockPath)) {
        const stat = Bun.file(lockPath);
        const age = Date.now() - (await stat.lastModified);
        if (age > LOCK_STALE_MS) {
          unlinkSync(lockPath);
        } else {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * (i + 1)));
          continue;
        }
      }

      // Create lock file
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      acquired = true;
      break;
    } catch {
      // Lock exists or race condition — retry
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * (i + 1)));
    }
  }

  if (!acquired) {
    throw new Error(`Failed to acquire lock for ${filePath} after ${MAX_RETRIES} retries`);
  }

  try {
    const content = readFileSync(filePath, "utf-8");
    const updated = transform(content);
    writeFileSync(filePath, updated, "utf-8");
  } finally {
    // Release lock
    try {
      unlinkSync(lockPath);
    } catch {
      // Lock file already removed — fine
    }
  }
}

/**
 * Ensure a file exists (creates an empty JSON array if not).
 */
function ensureFileExists(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(filePath)) {
    writeFileSync(filePath, "[\n]\n", "utf-8");
  }
}
