/**
 * QuantaClaw Core - Customer Provisioning
 * 
 * Simple: Provision VPS with customer's credentials
 * Core is a black box - doesn't care what the agent does
 */

import type { D1Database } from '@cloudflare/workers-types';
import {
  createCustomer,
  getCustomerById,
  updateCustomer,
  deleteCustomer,
  logProvisioningEvent,
} from '../db/queries-d1.js';
import { deployToHetzner, type DeployContext } from './hetzner.js';
import { generateCustomerId } from './utils.js';

export interface ProvisionInput {
  customerId?: string;           // Optional - we generate if not provided
  plan: string;                  // Pricing tier (affects VPS hardware)
  email?: string;
  platform?: string;
  anthropicApiKey: string;       // Customer's Anthropic API key
  telegramBotToken: string;      // Customer's BotFather token
  model?: string;                // OpenClaw-compatible model
}

export interface ProvisionResult {
  customerId: string;
  agentId: string;
  serverId: number;
  ipv4: string;
  status: 'active' | 'failed';
  model: string;
}

const DEFAULT_MODEL = 'anthropic/claude-sonnet-4-20250514';
const VALID_MODEL_PREFIXES = ['anthropic/', 'openai/'];

function validateModel(model: string): boolean {
  return VALID_MODEL_PREFIXES.some(prefix => model.startsWith(prefix));
}

export async function provisionCustomer(
  db: D1Database,
  input: ProvisionInput,
  ctx: DeployContext
): Promise<ProvisionResult> {
  const { 
    customerId: providedCustomerId,
    plan, 
    email, 
    platform = 'seomcp', 
    anthropicApiKey, 
    telegramBotToken,
    model = DEFAULT_MODEL 
  } = input;

  if (!validateModel(model)) {
    throw new Error(`Invalid model: ${model}. Must be: anthropic/MODEL or openai/MODEL`);
  }

  const customerId = providedCustomerId || `cust-${generateCustomerId()}`;
  const agentId = `agent-${generateCustomerId(8)}`;

  console.log(`Provisioning: ${customerId} (${plan}, ${model})`);

  let customerCreated = false;

  try {
    await createCustomer(db, {
      id: customerId,
      telegram_chat_id: customerId,
      agent_id: agentId,
      site_url: '',  // Not core's concern - agent gets this from elsewhere
      email,
      plan,
      status: 'provisioning',
      platform,
    });
    customerCreated = true;

    await logProvisioningEvent(db, customerId, 'db_record_created', { agentId, plan, model }, platform);

    const deployResult = await deployToHetzner(
      db,
      {
        agentId,
        plan,
        platform,
        anthropicApiKey,
        telegramBotToken,
        model,
      },
      ctx
    );

    if (!deployResult.success) {
      throw new Error(`Deploy failed: ${deployResult.error}`);
    }

    await logProvisioningEvent(db, customerId, 'server_deployed', { 
      serverId: deployResult.serverId,
      ipv4: deployResult.ipv4,
    }, platform);

    await updateCustomer(db, customerId, { status: 'active' });

    console.log(`Provisioned ${customerId} at ${deployResult.ipv4}`);

    return {
      customerId,
      agentId,
      serverId: deployResult.serverId,
      ipv4: deployResult.ipv4 || '',
      status: 'active',
      model,
    };

  } catch (err: any) {
    console.error(`Failed:`, err.message);

    if (customerCreated) {
      try { await deleteCustomer(db, customerId); } catch {}
    }

    throw err;
  }
}
