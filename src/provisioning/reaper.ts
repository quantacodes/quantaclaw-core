/**
 * Stale Server Reaper.
 * 
 * Automatically destroys servers that get stuck during deployment
 * (timeout after 5 minutes of being in 'creating' or 'initializing' state).
 */

import { getDb } from "../db/db.js";
import { listStaleDeployments, updateDeploymentState } from "../db/queries.js";
import { getServer, deleteServer } from "./hetzner.js";
import { safeLog } from "./security.js";

const REAPER_INTERVAL_MS = 60_000; // Every 60 seconds
let reaperTimer: ReturnType<typeof setInterval> | null = null;

export function startReaper(): void {
  if (reaperTimer) return; // Already running
  safeLog.info("Stale server reaper started (60s interval)");
  reaperTimer = setInterval(reapStaleServers, REAPER_INTERVAL_MS);
}

export function stopReaper(): void {
  if (reaperTimer) {
    clearInterval(reaperTimer);
    reaperTimer = null;
  }
}

async function reapStaleServers(): Promise<{ reaped: number }> {
  const db = getDb();
  let reaped = 0;
  
  try {
    const stale = listStaleDeployments(db);
    if (stale.length === 0) return { reaped: 0 };
    
    safeLog.warn(`Reaper found ${stale.length} stale deployment(s)`);
    
    for (const deploy of stale) {
      try {
        // Double-check with Hetzner before destroying
        const server = await getServer(deploy.server_id);
        if (!server) {
          // Already gone — just update our DB
          updateDeploymentState(db, deploy.id, 'destroyed');
          reaped++;
          continue;
        }
        
        safeLog.warn(`Reaping stale server: ${deploy.server_name} (${deploy.server_id}), state: ${deploy.state}, age: ${Math.round((Date.now() - new Date(deploy.created_at).getTime()) / 1000)}s`);
        await deleteServer(deploy.server_id);
        updateDeploymentState(db, deploy.id, 'destroyed');
        reaped++;
      } catch (err) {
        safeLog.error(`Reaper failed for server ${deploy.server_id}: ${err}`);
      }
    }
  } catch (err) {
    safeLog.error(`Reaper sweep failed: ${err}`);
  }
  
  return { reaped };
}

// Export for manual trigger endpoint
export { reapStaleServers };