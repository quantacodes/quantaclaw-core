/**
 * Paddle Webhook Handler
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { D1Database } from '@cloudflare/workers-types';
import {
  getCustomerByLsCustomerId,
  updateCustomer,
  isEventProcessed,
  recordEventProcessed,
  listCustomers,
} from '../../db/queries-d1.js';
import { provisionCustomer } from '../../provisioning/provision.js';
import { deleteServer } from '../../provisioning/hetzner.js';
import { sendAlert } from '../../services/alerts.js';

interface WebhookContext {
  db: D1Database;
  webhookSecret?: string;
  alertTelegramBotToken?: string;
  alertTelegramChatId?: string;
  hetznerApiToken: string;
  hetznerSnapshotId: string;
  sshKeyId?: string;
}

interface PaddleWebhookEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  data: {
    id: string;
    status?: string;
    customer_id: string;
    custom_data?: {
      platform?: string;
      anthropic_api_key?: string;
      telegram_bot_token?: string;
      model?: string;
    };
    items?: Array<{ price?: { name?: string } }>;
  };
}

function verifySignature(payload: string, signature: string, secret: string): boolean {
  try {
    const parts = signature.split(',');
    const ts = parts.find(p => p.startsWith('ts='))?.split('=')[1];
    const sig = parts.find(p => p.startsWith('h1='))?.split('=')[1];
    if (!ts || !sig) return false;
    
    const expected = createHmac('sha256', secret).update(`${ts}:${payload}`).digest('hex');
    const sigBuf = Buffer.from(sig, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    
    return sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
  } catch { return false; }
}

export async function handlePaddleWebhook(
  event: PaddleWebhookEvent,
  signature: string,
  rawBody: string,
  ctx: WebhookContext
): Promise<{ received: boolean; action?: string; error?: string }> {
  const { event_id, event_type } = event;
  console.log(`Paddle: ${event_type} (${event_id})`);

  if (ctx.webhookSecret) {
    if (!signature) return { received: false, error: 'Missing signature' };
    if (!verifySignature(rawBody, signature, ctx.webhookSecret)) {
      return { received: false, error: 'Invalid signature' };
    }
  }

  if (await isEventProcessed(ctx.db, event_id)) {
    return { received: true, action: 'already_processed' };
  }

  try {
    let result: { action: string; details?: Record<string, unknown> };

    switch (event_type) {
      case 'subscription.created':
        result = await handleCreated(event, ctx);
        break;
      case 'subscription.canceled':
        result = await handleCanceled(event, ctx);
        break;
      case 'subscription.past_due':
        result = await handlePastDue(event, ctx);
        break;
      default:
        result = { action: 'ignored', details: { event_type } };
    }

    await recordEventProcessed(ctx.db, event_id, event_type, JSON.stringify(result));
    return { received: true, action: result.action };

  } catch (err: any) {
    console.error(`Webhook error:`, err.message);
    throw err;
  }
}

async function handleCreated(event: PaddleWebhookEvent, ctx: WebhookContext) {
  const { data } = event;
  const custom = data.custom_data || {};
  
  const plan = sanitizePlan(data.items?.[0]?.price?.name || 'growth');
  
  if (!custom.anthropic_api_key || !custom.telegram_bot_token) {
    throw new Error('Missing anthropic_api_key or telegram_bot_token');
  }

  const existing = await getCustomerByLsCustomerId(ctx.db, data.customer_id);
  if (existing) return { action: 'already_exists', details: { customerId: existing.id } };

  const result = await provisionCustomer(
    ctx.db,
    {
      customerId: data.customer_id,
      plan,
      platform: custom.platform || 'seomcp',
      anthropicApiKey: custom.anthropic_api_key,
      telegramBotToken: custom.telegram_bot_token,
      model: custom.model,
    },
    {
      hetznerApiToken: ctx.hetznerApiToken,
      hetznerSnapshotId: ctx.hetznerSnapshotId,
      sshKeyId: ctx.sshKeyId,
    }
  );

  await updateCustomer(ctx.db, result.customerId, {
    ls_customer_id: data.customer_id,
    ls_subscription_id: data.id,
    status: 'active',
  });

  return {
    action: 'provisioned',
    details: {
      customerId: result.customerId,
      agentId: result.agentId,
      serverId: result.serverId,
      ipv4: result.ipv4,
    },
  };
}

async function handleCanceled(event: PaddleWebhookEvent, ctx: WebhookContext) {
  const { data } = event;
  
  const customer = await getCustomerByLsCustomerId(ctx.db, data.customer_id);
  if (!customer) return { action: 'not_found', details: {} };

  await updateCustomer(ctx.db, customer.id, {
    status: 'cancelled',
    cancelled_at: new Date().toISOString(),
  });

  // Delete server
  try {
    const { listDeploymentsByState } = await import('../../db/queries-d1.js');
    const deployments = await listDeploymentsByState(ctx.db, 'active');
    const deployment = deployments.find(d => d.bot_name === customer.agent_id);
    if (deployment) {
      await deleteServer(ctx.db, deployment.id, ctx.hetznerApiToken);
    }
  } catch (err: any) {
    console.error('Cleanup failed:', err.message);
  }

  return { action: 'cancelled', details: { customerId: customer.id } };
}

async function handlePastDue(event: PaddleWebhookEvent, ctx: WebhookContext) {
  const { data } = event;
  
  const customer = await getCustomerByLsCustomerId(ctx.db, data.customer_id);
  if (!customer) return { action: 'not_found', details: {} };

  await updateCustomer(ctx.db, customer.id, { status: 'suspended' });

  if (ctx.alertTelegramBotToken && ctx.alertTelegramChatId) {
    await sendAlert(`Payment past due: ${customer.id}`, {
      alertTelegramBotToken: ctx.alertTelegramBotToken,
      alertTelegramChatId: ctx.alertTelegramChatId,
    });
  }

  return { action: 'suspended', details: { customerId: customer.id } };
}

function sanitizePlan(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('enterprise')) return 'enterprise';
  if (lower.includes('agency')) return 'agency';
  if (lower.includes('business')) return 'business';
  if (lower.includes('pro')) return 'pro';
  return 'growth';
}
