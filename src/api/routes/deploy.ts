/**
 * Deployment Routes
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { deployToHetzner, type DeployInput } from '../../provisioning/hetzner.js';

const deploySchema = z.object({
  agentId: z.string(),
  plan: z.string(),
  platform: z.string().default('seomcp'),
  anthropicApiKey: z.string().min(10),
  telegramBotToken: z.string().min(20),
  model: z.string()
    .default('anthropic/claude-sonnet-4-20250514')
    .refine(
      (v) => v.startsWith('anthropic/') || v.startsWith('openai/'),
      'Must be OpenClaw format'
    ),
});

const app = new Hono();

app.post('/', zValidator('json', deploySchema), async (c) => {
  const db = c.env.DB;
  const input = c.req.valid('json') as DeployInput;
  
  if (!c.env.HETZNER_SNAPSHOT_ID) {
    return c.json({ error: 'HETZNER_SNAPSHOT_ID not set' }, 500);
  }
  
  const result = await deployToHetzner(db, input, {
    hetznerApiToken: c.env.HETZNER_API_TOKEN,
    hetznerSnapshotId: c.env.HETZNER_SNAPSHOT_ID,
    sshKeyId: c.env.HETZNER_SSH_KEY_ID,
  });
  
  return c.json(result, result.success ? 201 : 500);
});

export default app;
