/**
 * Agent Routes
 * 
 * Endpoints for agents running on customer VPS to communicate with control plane.
 * Customer's agent uses THEIR bot token and THEIR API key.
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { getCustomerByAgentId, createAuditRecord, upsertUsage } from '../../db/queries-d1.js';

// Audit report submission
const auditSchema = z.object({
  agentId: z.string(),
  healthScore: z.number().min(0).max(100),
  previousScore: z.number().optional(),
  issuesFound: z.number(),
  criticalIssues: z.number(),
  reportPath: z.string().optional(),
  tokensUsed: z.number(),
  durationMs: z.number(),
});

// Usage report submission
const usageSchema = z.object({
  agentId: z.string(),
  date: z.string(),  // YYYY-MM-DD
  tokensInput: z.number(),
  tokensOutput: z.number(),
  turns: z.number(),
});

const app = new Hono();

/**
 * Audit Report Submission
 * Agent submits SEO audit report after running analysis
 */
app.post('/audit', zValidator('json', auditSchema), async (c) => {
  const db = c.env.DB;
  const data = c.req.valid('json');
  
  const customer = await getCustomerByAgentId(db, data.agentId);
  if (!customer) {
    return c.json({ error: 'Agent not found' }, 404);
  }
  
  const auditId = await createAuditRecord(db, {
    customer_id: customer.id,
    health_score: data.healthScore,
    previous_score: data.previousScore,
    issues_found: data.issuesFound,
    critical_issues: data.criticalIssues,
    report_path: data.reportPath,
    tokens_used: data.tokensUsed,
    duration_ms: data.durationMs,
    source: 'agent',
    status: 'completed',
  });
  
  return c.json({ received: true, auditId });
});

/**
 * Usage Report Submission
 * Agent reports daily token usage for monitoring
 */
app.post('/usage', zValidator('json', usageSchema), async (c) => {
  const db = c.env.DB;
  const data = c.req.valid('json');
  
  const customer = await getCustomerByAgentId(db, data.agentId);
  if (!customer) {
    return c.json({ error: 'Agent not found' }, 404);
  }
  
  await upsertUsage(db, {
    customer_id: customer.id,
    date: data.date,
    tokens_input: data.tokensInput,
    tokens_output: data.tokensOutput,
    tokens_total: data.tokensInput + data.tokensOutput,
    turns: data.turns,
  });
  
  return c.json({ received: true });
});

/**
 * Get Customer Config
 * Agent fetches its configuration
 */
app.get('/config/:agentId', async (c) => {
  const db = c.env.DB;
  const agentId = c.req.param('agentId');
  
  const customer = await getCustomerByAgentId(db, agentId);
  if (!customer) {
    return c.json({ error: 'Agent not found' }, 404);
  }
  
  return c.json({
    agentId: customer.agent_id,
    siteUrl: customer.site_url,
    plan: customer.plan,
    status: customer.status,
  });
});

export default app;
