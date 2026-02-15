/**
 * Provisioning Routes
 * 
 * Simple black box - just provisions VPS with customer credentials
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { provisionCustomer, type ProvisionInput } from '../../provisioning/provision.js';

const provisionSchema = z.object({
  customerId: z.string().optional(),  // Optional - we generate
  plan: z.string(),                   // Pricing tier
  email: z.string().email().optional(),
  platform: z.string().default('seomcp'),
  anthropicApiKey: z.string().min(10),   // Customer's Anthropic key
  telegramBotToken: z.string().min(20),  // Customer's BotFather token
  model: z.string()
    .default('anthropic/claude-sonnet-4-20250514')
    .refine(
      (v) => v.startsWith('anthropic/') || v.startsWith('openai/'),
      'Must be anthropic/MODEL or openai/MODEL'
    ),
});

const app = new Hono();

app.post('/', zValidator('json', provisionSchema), async (c) => {
  const input = c.req.valid('json') as ProvisionInput;
  const db = c.env.DB;
  
  if (!c.env.HETZNER_SNAPSHOT_ID) {
    return c.json({ error: 'HETZNER_SNAPSHOT_ID not set' }, 500);
  }
  
  try {
    const result = await provisionCustomer(db, input, {
      hetznerApiToken: c.env.HETZNER_API_TOKEN,
      hetznerSnapshotId: c.env.HETZNER_SNAPSHOT_ID,
      sshKeyId: c.env.HETZNER_SSH_KEY_ID,
    });
    
    return c.json(result, result.status === 'active' ? 201 : 500);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

export default app;
