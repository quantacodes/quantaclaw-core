/**
 * Health Check Routes
 */

import { Hono } from 'hono';
import { queryOne } from '../../db/d1.js';

const app = new Hono();

app.get('/health', async (c) => {
  const db = c.env.DB;
  const checks: Record<string, 'ok' | 'error'> = {};

  // Check database
  try {
    await queryOne(db, 'SELECT 1');
    checks.database = 'ok';
  } catch {
    checks.database = 'error';
  }

  const status = Object.values(checks).some(v => v === 'error') ? 503 : 200;

  return c.json({
    status: status === 200 ? 'healthy' : 'unhealthy',
    version: '2.0.0',
    env: 'workers',
    checks,
  }, status);
});

export default app;
