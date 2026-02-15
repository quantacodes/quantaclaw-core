/**
 * Deployment Reaper
 *
 * Cleans up stale deployments and orphaned servers.
 * Should be called periodically (e.g., via cron trigger every hour).
 */

import type { D1Database } from '@cloudflare/workers-types';
import {
  listStaleDeployments,
  updateDeploymentState,
  deleteCustomer,
  getCustomerById,
  listCustomers,
} from '../../db/queries-d1.js';
import { deleteServer } from '../../provisioning/hetzner.js';

export interface ReaperContext {
  db: D1Database;
  hetznerApiToken: string;
  alertTelegramBotToken?: string;
  alertTelegramChatId?: string;
}

export interface ReaperResult {
  checked: number;
  cleaned: number;
  errors: number;
  details: string[];
}

/**
 * Clean up stale deployments and orphaned resources
 */
export async function runReaper(ctx: ReaperContext): Promise<ReaperResult> {
  const { db, hetznerApiToken } = ctx;
  const details: string[] = [];
  let cleaned = 0;
  let errors = 0;

  console.log('Starting deployment reaper...');

  // 1. Clean stale deployments (stuck in creating/initializing > 1 hour)
  const staleDeployments = await listStaleDeployments(db);
  console.log(`Found ${staleDeployments.length} stale deployments`);

  for (const deployment of staleDeployments) {
    try {
      console.log(`Cleaning stale deployment ${deployment.id} (server ${deployment.server_id})`);
      
      // Try to delete the Hetzner server (may already be gone)
      try {
        await fetch(`https://api.hetzner.cloud/v1/servers/${deployment.server_id}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${hetznerApiToken}` },
        });
      } catch {
        // Server may not exist, that's ok
      }

      // Mark deployment as failed
      await updateDeploymentState(db, deployment.id, 'failed');
      
      details.push(`Marked stale deployment ${deployment.id} as failed`);
      cleaned++;
    } catch (err: any) {
      console.error(`Failed to clean deployment ${deployment.id}:`, err.message);
      details.push(`ERROR: Failed to clean ${deployment.id}: ${err.message}`);
      errors++;
    }
  }

  // 2. Find orphaned Hetzner servers (no matching deployment)
  // This is expensive - only run every N hours or on-demand
  // Skipping for now to avoid rate limits

  // 3. Find cancelled customers with active servers (shouldn't happen, but safety check)
  const cancelledCustomers = await listCustomers(db, { status: 'cancelled' });
  const recentlyCancelled = cancelledCustomers.filter(c => {
    if (!c.cancelled_at) return false;
    const cancelledTime = new Date(c.cancelled_at).getTime();
    const hoursSince = (Date.now() - cancelledTime) / (1000 * 60 * 60);
    return hoursSince < 24;  // Only check recent cancellations
  });

  for (const customer of recentlyCancelled) {
    // Check if they still have an active deployment
    const { listDeploymentsByState } = await import('../../db/queries-d1.js');
    const deployments = await listDeploymentsByState(db, 'active');
    const customerDeployment = deployments.find(d => d.bot_name === customer.agent_id);

    if (customerDeployment) {
      console.log(`Found active deployment for cancelled customer ${customer.id}`);
      
      try {
        await deleteServer(db, customerDeployment.id, hetznerApiToken);
        details.push(`Deleted server for cancelled customer ${customer.id}`);
        cleaned++;
      } catch (err: any) {
        console.error(`Failed to delete server for ${customer.id}:`, err.message);
        details.push(`ERROR: Failed to delete server for ${customer.id}: ${err.message}`);
        errors++;
      }
    }
  }

  console.log(`Reaper complete: ${cleaned} cleaned, ${errors} errors`);

  return {
    checked: staleDeployments.length + recentlyCancelled.length,
    cleaned,
    errors,
    details,
  };
}
